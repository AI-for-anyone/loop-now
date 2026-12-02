package local

import (
	"context"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"

	"loop-now/internal/server/agentconfig"
	"loop-now/internal/server/executor"
	"loop-now/internal/server/store"
)

// Codex's list is its Skills (skills/list), taken as $<name>: where each comes from, the first of a name, no disabled
// ones, and the Agent's own Skills as Loop Now's. A Skill sent as a command goes with Codex's skill input beside the
// text.
func TestCodexSkillsListed(t *testing.T) {
	h := newCodexHarness(t, nil)
	skill := h.src.blob("---\nname: review\ndescription: d\n---\nreview body\n")
	id := h.codexAgent(func(s *agentconfig.Snapshot) {
		s.Skills = []agentconfig.SkillSnapshot{{Name: "review", Files: []store.SkillFile{{Path: "SKILL.md", SHA256: skill}}}}
	})
	if res, _ := h.exec(id, "hi"); res.Outcome != executor.OutcomeCompleted {
		t.Fatalf("reply: %+v", res)
	}
	c := waitCommands(t, h.e, id, nil)
	if got := commandNames(c); got != "/review /goal /init skill:$imagegen skill:$notes skill:$pdf:pdf skill:$loopctl skill:$review" || c.Runtime != "codex" {
		t.Fatalf("listed %q (%s)", got, c.Runtime)
	}
	byName := map[string]executor.RuntimeCommand{}
	for _, cmd := range c.Commands {
		byName[cmd.Name] = cmd
	}
	for name, origin := range map[string]string{"imagegen": originBuiltin, "notes": originUser, "pdf:pdf": originPlugin, "review": originLoopNow, "loopctl": originLoopNow} {
		if byName[name].Origin != origin {
			t.Errorf("%s: origin %q, want %q", name, byName[name].Origin, origin)
		}
	}
	if d := byName["imagegen"].Description; d == nil || *d != "Make images" {
		t.Fatalf("short description: %+v", byName["imagegen"])
	}
	if d := byName["notes"].Description; d == nil || *d != "Take notes" {
		t.Fatalf("the first of a name: %+v", byName["notes"])
	}
	cmd := byName["imagegen"]
	res, err := h.e.Execute(context.Background(), executor.Request{AgentID: id, RunID: uuid.Must(uuid.NewV7()), Message: "$imagegen a cat", Command: &cmd}, newSink())
	if err != nil || res.Text != "echo: $imagegen a cat [skills imagegen@"+cmd.Path+"]" {
		t.Fatalf("Skill: %+v %v", res, err)
	}
}

// codexCommand is the command or Skill of the Agent's Codex list named by its invocation, once Codex has listed it.
func (h *codexHarness) codexCommand(id uuid.UUID, invocation string) executor.RuntimeCommand {
	h.t.Helper()
	c := waitCommands(h.t, h.e, id, nil)
	for _, cmd := range c.Commands {
		if cmd.Invocation() == invocation {
			return cmd
		}
	}
	h.t.Fatalf("%s is not listed: %s", invocation, commandNames(c))
	return executor.RuntimeCommand{}
}

// command sends a message as the command it starts with, as the conversation page does.
func (h *codexHarness) command(id uuid.UUID, cmd executor.RuntimeCommand, text string) (executor.Result, *recSink) {
	h.t.Helper()
	sink := newSink()
	res, err := h.e.Execute(context.Background(), executor.Request{AgentID: id, RunID: uuid.Must(uuid.NewV7()), Message: text, Command: &cmd}, sink)
	if err != nil {
		h.t.Fatalf("Execute: %v", err)
	}
	return res, sink
}

// Codex's own commands that work through its app-server come first in its list: /review, /goal and /init, each
// with what it takes and Codex's own description. /goal is left out when Codex has goals turned off.
func TestCodexBuiltinCommandsListed(t *testing.T) {
	h := newCodexHarness(t, nil)
	id := h.codexAgent(nil)
	h.exec(id, "hi")
	want := map[string][2]string{
		"review": {"[--base <branch> | --commit <sha> | instructions]", "Review my current changes and find issues"},
		"goal":   {"[objective | pause | resume | clear]", "Set or view the goal for a long-running task"},
		"init":   {"", "Create an AGENTS.md file with instructions for Codex"},
	}
	for name, w := range want {
		cmd := h.codexCommand(id, "/"+name)
		if cmd.Skill || cmd.Dollar || cmd.Origin != originBuiltin || cmd.Hint != w[0] || cmd.Description == nil || *cmd.Description != w[1] {
			t.Errorf("/%s: %+v", name, cmd)
		}
	}

	off := newCodexHarness(t, nil)
	if err := os.MkdirAll(filepath.Join(off.realHome, ".codex"), 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(off.realHome, ".codex", ".fakecodex-goals-off"), nil, 0o600); err != nil {
		t.Fatal(err)
	}
	offID := off.codexAgent(nil)
	off.exec(offID, "hi")
	if got := commandNames(waitCommands(t, off.e, offID, nil)); !strings.HasPrefix(got, "/review /init skill:") {
		t.Fatalf("goals off: %s", got)
	}
}

// /review runs Codex's review (review/start) of the working folder: the uncommitted changes with nothing after it (or
// --uncommitted), a base branch with --base, a commit with --commit, and anything else as the review's instructions.
// The review's text is the reply and its commands show as tools; it runs on the Agent's model and thinking level. A
// target given wrong says how to write it, without asking Codex.
func TestCodexReview(t *testing.T) {
	h := newCodexHarness(t, nil)
	id := h.codexAgent(nil)
	h.exec(id, "hi")
	review := h.codexCommand(id, "/review")
	for text, want := range map[string]string{
		"/review":                         `review {"type":"uncommittedChanges"} model=gpt-test effort=high`,
		"/review  --uncommitted ":         `review {"type":"uncommittedChanges"} model=gpt-test effort=high`,
		"/review --base main":             `review {"branch":"main","type":"baseBranch"} model=gpt-test effort=high`,
		"/review --commit abc123":         `review {"sha":"abc123","type":"commit"} model=gpt-test effort=high`,
		"/review only the parser\nplease": `review {"instructions":"only the parser\nplease","type":"custom"} model=gpt-test effort=high`,
	} {
		res, sink := h.command(id, review, text)
		if res.Outcome != executor.OutcomeCompleted || res.Text != want {
			t.Errorf("%q: %+v", text, res)
		}
		if got := strings.Join(sink.tools, ","); got != "shell:started,shell:succeeded" {
			t.Errorf("%q tools: %s", text, got)
		}
	}
	for _, text := range []string{"/review --base", "/review --commit", "/review --commit a b", "/review --base a b"} {
		res, _ := h.command(id, review, text)
		if res.Outcome != executor.OutcomeFailed || !strings.Contains(res.ErrorMessage, "/review [--base <branch> | --commit <sha> | instructions]") {
			t.Errorf("%q: %+v", text, res)
		}
	}
	if res, _ := h.exec(id, "fake:history"); res.Text != "history=6" {
		t.Fatalf("the reviews are turns of the thread: %+v", res)
	}
}

// Stopping a review interrupts Codex's review turn (the inner one, as Codex asks) and the process stays.
func TestCodexReviewStop(t *testing.T) {
	h := newCodexHarness(t, nil)
	id := h.codexAgent(nil)
	h.exec(id, "hi")
	pid := h.pid(id)
	review := h.codexCommand(id, "/review")
	res := h.stopWhileRunning(id, func(s *recSink) bool { return len(s.tools) > 0 }, func(runID uuid.UUID, sink *recSink) executor.Result {
		res, _ := h.e.Execute(context.Background(), executor.Request{AgentID: id, RunID: runID, Message: "/review fake:slow", Command: &review}, sink)
		return res
	})
	if res.Outcome != executor.OutcomeInterrupted {
		t.Fatalf("stopped review: %+v", res)
	}
	if res, _ := h.exec(id, "after"); res.Outcome != executor.OutcomeCompleted || h.pid(id) != pid {
		t.Fatalf("the same process takes the next message: %+v", res)
	}
}

// stopWhileRunning starts a run with run and stops it once ready says its sink shows it running.
func (h *codexHarness) stopWhileRunning(id uuid.UUID, ready func(*recSink) bool, run func(uuid.UUID, *recSink) executor.Result) executor.Result {
	h.t.Helper()
	runID := uuid.Must(uuid.NewV7())
	sink := newSink()
	results := make(chan executor.Result, 1)
	go func() { results <- run(runID, sink) }()
	for deadline := time.Now().Add(10 * time.Second); ; time.Sleep(10 * time.Millisecond) {
		sink.mu.Lock()
		ok := ready(sink)
		sink.mu.Unlock()
		if ok {
			break
		}
		select {
		case res := <-results:
			h.t.Fatalf("ended before it could be stopped: %+v", res)
		default:
		}
		if time.Now().After(deadline) {
			h.t.Fatal("the run did not get going")
		}
	}
	if err := h.e.Interrupt(context.Background(), id, runID); err != nil {
		h.t.Fatal(err)
	}
	select {
	case res := <-results:
		return res
	case <-time.After(10 * time.Second):
		h.t.Fatal("the run did not stop")
	}
	return executor.Result{}
}

// /goal <objective> sets Codex's goal; the reply follows the turns Codex then runs for it by itself, on the Agent's
// model and thinking level, until the goal is complete. A new objective replaces the goal. Bare /goal shows it; pause,
// resume and clear change it, and say so when there is none.
func TestCodexGoal(t *testing.T) {
	h := newCodexHarness(t, nil)
	id := h.codexAgent(nil)
	h.exec(id, "hi")
	goal := h.codexCommand(id, "/goal")
	send := func(text string) executor.Result {
		t.Helper()
		res, _ := h.command(id, goal, text)
		return res
	}
	for _, text := range []string{"/goal", "/goal pause", "/goal resume", "/goal clear"} {
		if res := send(text); res.Outcome != executor.OutcomeCompleted || res.Text != "No goal is set." {
			t.Fatalf("%s with no goal: %+v", text, res)
		}
	}
	res, sink := h.command(id, goal, "/goal fake:steps 2 tidy up")
	if res.Outcome != executor.OutcomeCompleted ||
		res.Text != "goal turn 1 of fake:steps 2 tidy up (model=gpt-test effort=high)\n\ngoal turn 2 of fake:steps 2 tidy up (model=gpt-test effort=high)" {
		t.Fatalf("goal run: %+v", res)
	}
	if got := strings.Join(sink.tools, ","); got != "shell:started,shell:succeeded,shell:started,shell:succeeded" {
		t.Fatalf("the goal's tools: %s", got)
	}
	if res := send("/goal"); res.Text != "Goal complete: fake:steps 2 tidy up" {
		t.Fatalf("show: %+v", res)
	}
	if res := send("/goal pause"); res.Text != "Goal paused: fake:steps 2 tidy up" {
		t.Fatalf("pause: %+v", res)
	}
	if res := send("/goal resume"); res.Outcome != executor.OutcomeCompleted || res.Text != "goal turn 3 of fake:steps 2 tidy up (model=gpt-test effort=high)" {
		t.Fatalf("resume: %+v", res)
	}
	// A new objective Codex refuses leaves the goal there was as it was, complete or paused.
	tooLong := "/goal " + strings.Repeat("x", 4001)
	for _, want := range []string{"Goal complete: fake:steps 2 tidy up", "Goal paused: fake:steps 2 tidy up"} {
		if strings.HasPrefix(want, "Goal paused") {
			send("/goal pause")
		}
		if res := send(tooLong); res.Outcome != executor.OutcomeFailed || !strings.Contains(res.ErrorMessage, "at most 4000 characters") {
			t.Fatalf("an objective Codex refuses: %+v", res)
		}
		if res := send("/goal"); res.Text != want {
			t.Fatalf("after a refused objective: %+v, want %q", res, want)
		}
	}
	if res := send("/goal write the docs"); res.Outcome != executor.OutcomeCompleted || res.Text != "goal turn 1 of write the docs (model=gpt-test effort=high)" {
		t.Fatalf("a new objective starts afresh: %+v", res)
	}
	if res := send("/goal  clear "); res.Text != "Goal cleared." {
		t.Fatalf("clear: %+v", res)
	}
	if res := send("/goal"); res.Text != "No goal is set." {
		t.Fatalf("after clear: %+v", res)
	}
	if res := send("/goal " + strings.Repeat("x", 4001)); res.Outcome != executor.OutcomeFailed || !strings.Contains(res.ErrorMessage, "at most 4000 characters") {
		t.Fatalf("an objective Codex refuses: %+v", res)
	}
}

// Stopping a goal's reply interrupts Codex's turn and pauses the goal, so Codex does not go on with it unseen; the next
// message is a plain turn.
func TestCodexGoalStop(t *testing.T) {
	h := newCodexHarness(t, nil)
	id := h.codexAgent(nil)
	h.exec(id, "hi")
	goal := h.codexCommand(id, "/goal")
	res := h.stopWhileRunning(id, func(s *recSink) bool { return s.text.Len() > 0 }, func(runID uuid.UUID, sink *recSink) executor.Result {
		res, _ := h.e.Execute(context.Background(), executor.Request{AgentID: id, RunID: runID, Message: "/goal fake:slow", Command: &goal}, sink)
		return res
	})
	if res.Outcome != executor.OutcomeInterrupted {
		t.Fatalf("stopped goal: %+v", res)
	}
	if res, _ := h.command(id, goal, "/goal"); res.Text != "Goal paused: fake:slow" {
		t.Fatalf("after the stop: %+v", res)
	}
	if res, _ := h.exec(id, "after"); res.Text != "echo: after" {
		t.Fatalf("next message: %+v", res)
	}
}

// Stopping a goal's reply while Codex has left the goal active between its turns (fake:idle starts no next one) also
// ends the reply as stopped and pauses the goal.
func TestCodexGoalStopBetweenTurns(t *testing.T) {
	h := newCodexHarness(t, nil)
	id := h.codexAgent(nil)
	h.exec(id, "hi")
	goal := h.codexCommand(id, "/goal")
	res := h.stopWhileRunning(id, func(s *recSink) bool { return strings.Contains(s.text.String(), "goal turn 1") }, func(runID uuid.UUID, sink *recSink) executor.Result {
		res, _ := h.e.Execute(context.Background(), executor.Request{AgentID: id, RunID: runID, Message: "/goal fake:idle", Command: &goal}, sink)
		return res
	})
	if res.Outcome != executor.OutcomeInterrupted {
		t.Fatalf("stopped goal: %+v", res)
	}
	if res, _ := h.command(id, goal, "/goal"); res.Text != "Goal paused: fake:idle" {
		t.Fatalf("after the stop: %+v", res)
	}
	if res, _ := h.exec(id, "after"); res.Text != "echo: after" {
		t.Fatalf("next message: %+v", res)
	}
}

// A turn Codex starts by itself while no reply runs (a goal it went on with) is stopped, and its goal paused. The next
// message waits for that turn to end (Codex would take it into that turn), and gets a reply of its own, with nothing of
// that turn in it.
func TestCodexTurnOfItsOwnStopped(t *testing.T) {
	h := newCodexHarness(t, nil)
	id := h.codexAgent(nil)
	if res, _ := h.exec(id, "fake:ownturn"); res.Text != "ownturn next" {
		t.Fatalf("reply: %+v", res)
	}
	goal := h.codexCommand(id, "/goal")
	deadline := time.Now().Add(10 * time.Second)
	for {
		res, _ := h.command(id, goal, "/goal")
		if res.Text == "Goal paused: own" {
			break
		}
		if time.Now().After(deadline) {
			t.Fatalf("the goal was not paused: %+v", res)
		}
		time.Sleep(50 * time.Millisecond)
	}
	if res, _ := h.exec(id, "fake:ownturns"); res.Text != "interrupted=1" {
		t.Fatalf("Codex's own turn: %+v", res)
	}
}

// /init asks Codex for an AGENTS.md in a turn of its own, as Codex's /init does; anything after it goes along.
func TestCodexInit(t *testing.T) {
	h := newCodexHarness(t, nil)
	id := h.codexAgent(nil)
	h.exec(id, "hi")
	init := h.codexCommand(id, "/init")
	res, _ := h.command(id, init, "/init")
	if res.Outcome != executor.OutcomeCompleted || !strings.HasPrefix(res.Text, "echo: Create an AGENTS.md file") ||
		!strings.Contains(res.Text, "If AGENTS.md already exists") || strings.Contains(res.Text, "/init") {
		t.Fatalf("init: %+v", res)
	}
	res, _ = h.command(id, init, "/init focus on the tests")
	if !strings.HasSuffix(res.Text, "\n\nfocus on the tests") {
		t.Fatalf("init with more: %+v", res)
	}
}
