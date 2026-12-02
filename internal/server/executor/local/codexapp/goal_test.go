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
