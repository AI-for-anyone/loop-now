package codexapp_test

import (
	"context"
	"os"
	"os/exec"
	"strings"
	"testing"
	"time"

	"loop-now/internal/server/executor/local/codexapp"
	"loop-now/internal/server/executor/local/runturn"
)

// When Codex leaves a goal active without starting its next turn, the goal's turn ends with what Codex said and a note,
// and the goal is paused so Codex does not go on with it unseen later.
func TestGoalCodexDoesNotGoOn(t *testing.T) {
	h := newHarness(t)
	cmd := exec.Command(h.bin, "app-server")
	cmd.Env = append(os.Environ(), "CODEX_HOME="+h.home)
	c, err := codexapp.Start(cmd, codexapp.Options{GoalGrace: 300 * time.Millisecond})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { c.CloseStdin(); <-c.Done() })
	if _, err := c.Initialize(ctx(t), "loop-now-test", "0.0.0"); err != nil {
		t.Fatal(err)
	}
	thread, _ := c.StartThread(ctx(t), codexapp.ThreadOptions{Cwd: h.home})
	s := &sink{}
	r, err := c.RunGoal(ctx(t), thread, "fake:idle", s)
	if err != nil || r.Outcome != runturn.OutcomeCompleted || !strings.HasPrefix(r.Text, "goal turn 1 of fake:idle") ||
		!strings.HasSuffix(r.Text, "\n\nCodex stopped working on the goal before it was complete, so it was paused. Send /goal resume to go on with it.") {
		t.Fatalf("goal: %+v %v", r, err)
	}
	if !c.ThreadSaved() {
		t.Fatal("the goal's turn saved the thread")
	}
	deadline := time.Now().Add(5 * time.Second)
	for {
		g, err := c.GetGoal(context.Background(), thread)
		if err == nil && g != nil && g.Status == "paused" {
			break
		}
		if time.Now().After(deadline) {
			t.Fatalf("goal after: %+v %v", g, err)
		}
		time.Sleep(10 * time.Millisecond)
	}
}

// A message waits for a turn of Codex's own the client stopped to end; stopped while it waits, it is not sent at all,
// and the next one goes through.
func TestStopWhileCodexOwnTurnEnds(t *testing.T) {
	h := newHarness(t)
	c := h.start()
	thread, _ := c.StartThread(ctx(t), codexapp.ThreadOptions{Cwd: h.home})
	if r := turn(t, c, thread, "fake:ownturn", nil); r.Text != "ownturn next" {
		t.Fatalf("reply: %+v", r)
	}
	for deadline := time.Now().Add(5 * time.Second); ; time.Sleep(5 * time.Millisecond) {
		if g, _ := c.GetGoal(ctx(t), thread); g != nil && g.Status == "paused" {
			break
		}
		if time.Now().After(deadline) {
			t.Fatal("Codex's own turn was not stopped")
		}
	}
	results := make(chan runturn.Result, 1)
	go func() { results <- turn(t, c, thread, "fake:history", nil) }()
	for !c.InTurn() {
		time.Sleep(time.Millisecond)
	}
	if err := c.Interrupt(); err != nil {
		t.Fatal(err)
	}
	select {
	case r := <-results:
		if r.Outcome != runturn.OutcomeAborted || r.Text != "" {
			t.Fatalf("stopped while waiting: %+v", r)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("the waiting message did not stop")
	}
	// The thread has the first message and Codex's own turn, not the stopped one.
	if r := turn(t, c, thread, "fake:history", nil); r.Outcome != runturn.OutcomeCompleted || r.Text != "history=2" {
		t.Fatalf("next message: %+v", r)
	}
}

// A turn of Codex's own the client stopped that is still ending after the wait: the message is not sent (Codex would
// take it into that turn) and fails saying so; once that turn has ended, the next message goes through.
func TestCodexOwnTurnSlowToEnd(t *testing.T) {
	h := newHarness(t)
	cmd := exec.Command(h.bin, "app-server")
	cmd.Env = append(os.Environ(), "CODEX_HOME="+h.home)
	c, err := codexapp.Start(cmd, codexapp.Options{OwnTurnWait: 300 * time.Millisecond})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { c.CloseStdin(); <-c.Done() })
	if _, err := c.Initialize(ctx(t), "loop-now-test", "0.0.0"); err != nil {
		t.Fatal(err)
	}
	thread, _ := c.StartThread(ctx(t), codexapp.ThreadOptions{Cwd: h.home})
	if r := turn(t, c, thread, "fake:ownturn 2s", nil); r.Text != "ownturn next" {
		t.Fatalf("reply: %+v", r)
	}
	for deadline := time.Now().Add(5 * time.Second); ; time.Sleep(5 * time.Millisecond) {
		if g, _ := c.GetGoal(ctx(t), thread); g != nil && g.Status == "paused" {
			break
		}
		if time.Now().After(deadline) {
			t.Fatal("Codex's own turn was not stopped")
		}
	}
	start := time.Now()
	r := turn(t, c, thread, "fake:history", nil)
	if r.Outcome != runturn.OutcomeFailed || !strings.Contains(r.ErrorMessage, "still ending a turn it started by itself") ||
		time.Since(start) > 1500*time.Millisecond {
		t.Fatalf("while Codex's own turn ends: %+v after %s", r, time.Since(start))
	}
	for deadline := time.Now().Add(10 * time.Second); ; time.Sleep(100 * time.Millisecond) {
		r = turn(t, c, thread, "fake:history", nil)
		if r.Outcome == runturn.OutcomeCompleted {
			break
		}
		if time.Now().After(deadline) {
			t.Fatalf("after Codex's own turn ended: %+v", r)
		}
	}
	// The thread has the first message and Codex's own turn: the messages that failed were not sent.
	if r.Text != "history=2" {
		t.Fatalf("next message: %+v", r)
	}
}
