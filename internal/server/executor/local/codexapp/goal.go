package codexapp

import (
	"context"
	"encoding/json"
	"strings"
	"time"

	"loop-now/internal/server/executor"
	"loop-now/internal/server/executor/local/runturn"
)

// defaultGoalGrace is how long a goal waits for Codex to start its next turn: Codex starts it right after the last one
// completes (or right after the goal is set).
const defaultGoalGrace = 20 * time.Second

// Goal is a thread's goal (thread/goal/*): Codex keeps working on an active goal in turns of its own until it marks it
// complete, or it is paused, blocked or out of budget or usage.
type Goal struct {
	Objective string `json:"objective"`
	// Status is active, paused, blocked, usageLimited, budgetLimited or complete.
	Status          string `json:"status"`
	TokensUsed      int64  `json:"tokensUsed"`
	TimeUsedSeconds int64  `json:"timeUsedSeconds"`
}

// GetGoal returns the thread's goal; nil when it has none.
func (c *Client) GetGoal(ctx context.Context, threadID string) (*Goal, error) {
	var out struct {
		Goal *Goal `json:"goal"`
	}
	if err := c.Call(ctx, "thread/goal/get", map[string]any{"threadId": threadID}, &out); err != nil {
		return nil, err
	}
	return out.Goal, nil
}

// PauseGoal pauses the thread's goal and returns it, giving it a new objective when objective is not empty; Codex
// refuses when there is no goal and no objective, or an objective it does not take (the goal then stays as it was).
func (c *Client) PauseGoal(ctx context.Context, threadID, objective string) (Goal, error) {
	var out struct {
		Goal Goal `json:"goal"`
	}
	params := map[string]any{"threadId": threadID, "status": "paused", "origin": "user"}
	if objective != "" {
		params["objective"] = objective
	}
	err := c.Call(ctx, "thread/goal/set", params, &out)
	return out.Goal, err
}

// ClearGoal removes the thread's goal and reports whether there was one.
func (c *Client) ClearGoal(ctx context.Context, threadID string) (bool, error) {
	var out struct {
		Cleared bool `json:"cleared"`
	}
	err := c.Call(ctx, "thread/goal/clear", map[string]any{"threadId": threadID, "origin": "user"}, &out)
	return out.Cleared, err
}

// UpdateSettings sets the model, effort and service tier of the thread's later turns, the ones Codex starts by itself (a
// goal's), reviews and compactions included (thread/settings/update, of the experimental API); empty leaves one as it is.
func (c *Client) UpdateSettings(ctx context.Context, threadID, model, effort, serviceTier string) error {
	params := map[string]any{"threadId": threadID}
	if model != "" {
		params["model"] = model
	}
	if effort != "" {
		params["effort"] = effort
	}
	if serviceTier != "" {
		params["serviceTier"] = serviceTier
	}
	return c.Call(ctx, "thread/settings/update", params, nil)
}

// RunGoal sets the thread's goal to objective (an empty objective makes the goal there is active again) and follows
// the turns Codex then runs for it by itself, as one turn: their text, tools and usage, until the goal is no longer
// active (complete, paused, blocked, out of budget or usage, cleared). Interrupt stops Codex's turn and pauses the goal.
// When Codex does not start its next turn in time, the goal is paused so it does not go on unseen later, and the reply
// says so.
func (c *Client) RunGoal(ctx context.Context, threadID, objective string, sink runturn.Sink) (runturn.Result, error) {
	params := map[string]any{"threadId": threadID, "origin": "user"}
	if objective != "" {
		params["objective"] = objective
	} else {
		params["status"] = "active"
	}
	t := c.newTurn(threadID, sink)
	t.goal = true
	return c.runTurn(ctx, t, "thread/goal/set", params)
}

func (c *Client) goalGrace() time.Duration {
	if c.o.GoalGrace > 0 {
		return c.o.GoalGrace
	}
	return defaultGoalGrace
}

// goalAnswered takes Codex's answer to setting the goal: from now on, the goal's changes are this goal's (those of an
// earlier request arrive before the answer).
func (t *turn) goalAnswered(result json.RawMessage) {
	var resp struct {
		Goal struct {
			Status string `json:"status"`
		} `json:"goal"`
	}
	_ = json.Unmarshal(result, &resp)
	t.mu.Lock()
	t.goalSet = true
	if !t.ran {
		t.waitForGoalTurn()
	}
	t.mu.Unlock()
	t.goalChanged(resp.Goal.Status)
}

// goalChanged takes the goal's new status ("" when it was cleared): a goal that is no longer active while no turn of
// Codex runs ends this one; as stopped after a stop, whose pause Codex reports this way too.
func (t *turn) goalChanged(status string) {
	t.mu.Lock()
	if !t.goal || !t.goalSet || t.finished {
		t.mu.Unlock()
		return
	}
	t.goalStatus = status
	end := status != "active" && t.id == ""
	outcome := runturn.OutcomeCompleted
	if t.interruptWanted {
		outcome = runturn.OutcomeAborted
	}
	text := t.text.String()
	t.mu.Unlock()
	if end {
		t.finish(runturn.Result{Outcome: outcome, Text: text})
	}
}

// waitForGoalTurn waits for Codex's next turn of the goal; t.mu is held.
func (t *turn) waitForGoalTurn() {
	if t.grace != nil {
		t.grace.Stop()
	}
	t.grace = time.AfterFunc(t.c.goalGrace(), t.noGoalTurn)
}

// noGoalTurn ends a goal whose next turn Codex did not start in time, pausing the goal.
func (t *turn) noGoalTurn() {
	t.mu.Lock()
	if t.finished || t.id != "" || t.interruptWanted {
		t.mu.Unlock()
		return
	}
	ran, text := t.ran, t.text.String()
	t.pausing = true
	t.mu.Unlock()
	_, _ = t.c.request("thread/goal/set", map[string]any{"threadId": t.threadID, "status": "paused", "origin": "user"})
	if !ran {
		t.finish(runturn.Result{Outcome: runturn.OutcomeFailed, Text: text, ErrorCode: executor.ErrRuntimeError,
			ErrorMessage: "Codex did not start working on the goal, so it was paused. Send /goal resume to try again."})
		return
	}
	note := "Codex stopped working on the goal before it was complete, so it was paused. Send /goal resume to go on with it."
	t.finish(runturn.Result{Outcome: runturn.OutcomeCompleted, Text: strings.TrimSpace(text + "\n\n" + note)})
}

// pauseGoal asks Codex to pause the goal after a stop (which set t.pausing), so it starts no turn for it.
func (t *turn) pauseGoal() {
	params := map[string]any{"threadId": t.threadID, "status": "paused", "origin": "user"}
	if err := t.c.requestThen("thread/goal/set", params, func(reply) { t.goalPaused() }); err != nil {
		t.goalPaused()
	}
}

// goalPaused takes Codex's answer to the pause after a stop: the reply ends now when Codex's turn has ended, and as
// stopped when no turn of Codex runs (a running one ends with its turn).
func (t *turn) goalPaused() {
	t.mu.Lock()
	defer t.mu.Unlock()
	t.unpaused = false
	switch {
	case t.held != nil:
		t.finishLocked(*t.held)
	case t.id == "":
		t.finishLocked(runturn.Result{Outcome: runturn.OutcomeAborted, Text: t.text.String()})
	}
}
