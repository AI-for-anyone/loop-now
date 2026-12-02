package local

import (
	"context"
	"errors"
	"strings"
	"unicode"

	"loop-now/internal/server/executor"
	"loop-now/internal/server/executor/local/codexapp"
	"loop-now/internal/server/executor/local/runturn"
	"loop-now/internal/server/messageimage"
)

// Codex's own commands Loop Now offers: those of its terminal screen that work through the app-server and make sense
// in a conversation. /compact is Loop Now's; the rest change settings Loop Now owns (model, permissions), manage
// sessions or plugins, only show something in the terminal, or (/feedback) send the thread and logs to OpenAI.
const (
	codexReview = "review"
	codexGoal   = "goal"
	codexInit   = "init"
)

const codexReviewUsage = "/review [--base <branch> | --commit <sha> | instructions]"

// codexBuiltins are Codex's own commands for the "/" menu, with Codex's own descriptions; /goal only when Codex has
// goals turned on.
func codexBuiltins(goals bool) []executor.RuntimeCommand {
	out := []executor.RuntimeCommand{
		codexBuiltin(codexReview, strings.TrimPrefix(codexReviewUsage, "/review "), "Review my current changes and find issues"),
		codexBuiltin(codexGoal, "[objective | pause | resume | clear]", "Set or view the goal for a long-running task"),
		codexBuiltin(codexInit, "", "Create an AGENTS.md file with instructions for Codex"),
	}
	if !goals {
		out = append(out[:1], out[2:]...)
	}
	return out
}

func codexBuiltin(name, hint, description string) executor.RuntimeCommand {
	return executor.RuntimeCommand{Name: name, Hint: hint, Description: &description, Origin: originBuiltin}
}

// codexGoalsOff reports whether Codex refused to read the thread's goal because goals are turned off (features.goals).
func codexGoalsOff(ctx context.Context, cp *codexProcess) bool {
	_, err := cp.GetGoal(ctx, cp.threadID)
	var rpc *codexapp.RPCError
	return errors.As(err, &rpc) && strings.Contains(rpc.Message, "goals feature is disabled")
}

// builtin runs one of Codex's own commands; ok is false for any other command.
func (cp *codexProcess) builtin(ctx context.Context, cmd executor.RuntimeCommand, text string, sink runturn.Sink, images []messageimage.Content) (res runturn.Result, ok bool, err error) {
	if cmd.Skill || cmd.Dollar {
		return runturn.Result{}, false, nil
	}
	args := ""
	if i := strings.IndexFunc(text, unicode.IsSpace); i >= 0 {
		args = strings.TrimSpace(text[i:])
	}
	switch cmd.Name {
	case codexReview:
		res, err = cp.review(ctx, args, sink)
	case codexGoal:
		res, err = cp.goal(ctx, args, sink)
	case codexInit:
		prompt := codexInitPrompt
		if args != "" {
			prompt += "\n\n" + args
		}
		res, err = cp.Turn(ctx, prompt, codexapp.TurnOptions{ThreadID: cp.threadID, Model: cp.model, Effort: cp.effort, Images: images}, sink)
	default:
		return runturn.Result{}, false, nil
	}
	return res, true, err
}

// codexReviewTarget reads what /review is given, as `codex review` takes it: nothing or --uncommitted for the
// uncommitted changes, --base <branch>, --commit <sha>, or instructions.
func codexReviewTarget(args string) (codexapp.ReviewTarget, bool) {
	f := strings.Fields(args)
	switch {
	case len(f) == 0, len(f) == 1 && f[0] == "--uncommitted":
		return codexapp.ReviewTarget{Type: "uncommittedChanges"}, true
	case f[0] == "--base" && len(f) == 2:
		return codexapp.ReviewTarget{Type: "baseBranch", Branch: f[1]}, true
	case f[0] == "--commit" && len(f) == 2:
		return codexapp.ReviewTarget{Type: "commit", SHA: f[1]}, true
	case f[0] == "--base", f[0] == "--commit", f[0] == "--uncommitted":
		return codexapp.ReviewTarget{}, false
	}
	return codexapp.ReviewTarget{Type: "custom", Instructions: args}, true
}

// review runs Codex's review on the Agent's model and thinking level.
func (cp *codexProcess) review(ctx context.Context, args string, sink runturn.Sink) (runturn.Result, error) {
	target, ok := codexReviewTarget(args)
	if !ok {
		return runturn.Result{Outcome: runturn.OutcomeFailed, ErrorCode: executor.ErrRuntimeError,
			ErrorMessage: "Write it as " + codexReviewUsage + ": nothing reviews the uncommitted changes."}, nil
	}
	if err := cp.settings(ctx); err != nil {
		return runturn.Result{}, err
	}
	return cp.Review(ctx, cp.threadID, target, sink)
}

// settings gives the thread the Agent's model and thinking level for the turns Codex runs by itself (a review, a
// goal's). A Codex that refuses keeps the settings of the thread's latest turn.
func (cp *codexProcess) settings(ctx context.Context) error {
	err := cp.UpdateSettings(ctx, cp.threadID, cp.model, cp.effort)
	if errors.Is(err, runturn.ErrExited) || ctx.Err() != nil {
		return err
	}
	return nil
}

// goal runs /goal: bare shows the goal; pause, resume and clear change it; anything else becomes the new goal (the old
// one cleared first, so its counts start afresh, once Codex has taken the new objective: one it refuses leaves the old
// goal as it was). Setting or resuming it follows Codex's turns for it. Changing a goal saves the thread in Codex even
// when there is none to change, so the goal is read first.
func (cp *codexProcess) goal(ctx context.Context, args string, sink runturn.Sink) (runturn.Result, error) {
	g, err := cp.GetGoal(ctx, cp.threadID)
	if err != nil {
		return codexGoalFailed(err)
	}
	action := strings.ToLower(args)
	switch {
	case action != "" && action != "pause" && action != "resume" && action != "clear":
		if err := cp.settings(ctx); err != nil {
			return runturn.Result{}, err
		}
		if g != nil {
			if _, err := cp.PauseGoal(ctx, cp.threadID, args); err != nil {
				return codexGoalFailed(err)
			}
			if _, err := cp.ClearGoal(ctx, cp.threadID); err != nil {
				return codexGoalFailed(err)
			}
		}
		return cp.RunGoal(ctx, cp.threadID, args, sink)
	case g == nil:
		return codexReply("No goal is set."), nil
	case action == "":
		return codexReply(describeGoal(*g)), nil
	case action == "pause":
		paused, err := cp.PauseGoal(ctx, cp.threadID, "")
		if err != nil {
			return codexGoalFailed(err)
		}
		return codexReply(describeGoal(paused)), nil
	case action == "clear":
		if _, err := cp.ClearGoal(ctx, cp.threadID); err != nil {
			return codexGoalFailed(err)
		}
		return codexReply("Goal cleared."), nil
	}
	if err := cp.settings(ctx); err != nil {
		return runturn.Result{}, err
	}
	return cp.RunGoal(ctx, cp.threadID, "", sink)
}

// describeGoal says what the goal is and where it stands, as Codex's own screen does.
func describeGoal(g codexapp.Goal) string {
	status := map[string]string{"usageLimited": "usage limited", "budgetLimited": "budget limited"}[g.Status]
	if status == "" {
		status = g.Status
	}
	return "Goal " + status + ": " + g.Objective
}

func codexReply(text string) runturn.Result {
	return runturn.Result{Outcome: runturn.OutcomeCompleted, Text: text}
}

// codexGoalFailed is the result when Codex refuses a goal request; an exit or a stop is passed on as is.
func codexGoalFailed(err error) (runturn.Result, error) {
	var rpc *codexapp.RPCError
	if !errors.As(err, &rpc) {
		return runturn.Result{}, err
	}
	return runturn.Result{Outcome: runturn.OutcomeFailed, ErrorCode: executor.ErrRuntimeError, ErrorMessage: "Codex refused the goal: " + rpc.Message}, nil
}

// codexInitPrompt is what /init asks of Codex, as Codex's own /init does: an AGENTS.md for this repository.
const codexInitPrompt = `Create an AGENTS.md file in the current working directory: a short contributor guide to this repository for the coding agents and people who work in it.

If AGENTS.md already exists, do not overwrite or change it; say so and stop.

Look at the repository first (its layout, build and test setup, formatting and lint tools, and Git history), then write what is specific to it, in Markdown with a title and clear headings, in about 200 to 400 words:
- Project structure: where the source code, tests and assets are.
- Build, test and development commands, each with what it does.
- Coding style and naming: indentation, formatting and lint tools, naming patterns.
- Testing: the frameworks, how to run the tests, how tests are named.
- Commits and pull requests: the conventions the Git history shows, and what a pull request needs.
Leave out sections that do not apply, and add others this repository needs (such as security or configuration notes). Keep each point short and concrete, with real commands and paths from this repository.`
