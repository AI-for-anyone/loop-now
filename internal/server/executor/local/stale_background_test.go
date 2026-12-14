package local

import (
	"context"
	"os"
	"testing"
	"time"

	"github.com/google/uuid"

	"loop-now/internal/server/executor"
)

// The stops below are of tasks the CLI no longer has running, though it never said so: it forgot them, or they ended
// without a notice. The stop is settled at once, without waiting for an end that never comes.

// wantSettled checks a stop's answer: the task ended as want (stopped ones by the person), right away.
func wantSettled(t *testing.T, got executor.BackgroundTask, err error, begin time.Time, want string) {
	t.Helper()
	if err != nil || got.Status != want || got.EndedAt == nil || got.StopRequestedAt == nil {
		t.Fatalf("settled as %s: %+v %v", want, got, err)
	}
	if want == executor.BackgroundStopped && got.StopReason != executor.StopByPerson {
		t.Fatalf("stopped by the person: %+v", got)
	}
	if took := time.Since(begin); took > 3*time.Second {
		t.Fatalf("the stop waited for an end that never comes: %v", took)
	}
}

// Claude Code answers a stop of a task it does not know with an error (No task found with ID): the task ends as
// stopped by the person.
func TestClaudeStopOfAForgottenTaskEndsIt(t *testing.T) {
	h, obs, _ := newClaudeBg(t)
	id := h.claudeAgent(nil)
	h.execRunWith(id, "fake:background 30s sleep 60")
	if _, res, _ := h.execRunWith(id, "fake:lose b1"); res.Text != "lost" {
		t.Fatalf("lose: %+v", res)
	}
	begin := time.Now()
	got, err := h.e.StopBackground(context.Background(), id, "b1", executor.StopByPerson)
	wantSettled(t, got, err, begin, executor.BackgroundStopped)
	if last := lastReport(t, obs, "b1"); last.Status != executor.BackgroundStopped {
		t.Fatalf("its record: %+v", last)
	}
}

// Claude Code answers a stop of a task that ended without a notice with how it ended (Task … is not running (status:
// completed)): the task ends that way.
func TestClaudeStopOfATaskThatEndedUnheardTakesItsEnd(t *testing.T) {
	for status, want := range map[string]string{"completed": executor.BackgroundCompleted, "failed": executor.BackgroundFailed, "killed": executor.BackgroundStopped} {
		t.Run(status, func(t *testing.T) {
			h, _, _ := newClaudeBg(t)
			id := h.claudeAgent(nil)
			h.execRunWith(id, "fake:background 30s sleep 60")
			h.execRunWith(id, "fake:lose b1 "+status)
			begin := time.Now()
			got, err := h.e.StopBackground(context.Background(), id, "b1", executor.StopByPerson)
			wantSettled(t, got, err, begin, want)
		})
	}
}

// Codex answers terminated false for a command its app-server no longer runs: it ends as stopped by the person.
func TestCodexStopOfAForgottenCommandEndsIt(t *testing.T) {
	h, obs, _ := newCodexBg(t)
	id := h.codexAgent(nil)
	h.exec(id, "fake:background 30s sleep 60")
	task := lastItem(t, obs)
	if res, _ := h.exec(id, "fake:lose"); res.Text != "lost" {
		t.Fatalf("lose: %+v", res)
	}
	begin := time.Now()
	got, err := h.e.StopBackground(context.Background(), id, task, executor.StopByPerson)
	wantSettled(t, got, err, begin, executor.BackgroundStopped)
}

// Grok answers outcome not_found for a task it does not have: it ends as stopped by the person.
func TestGrokStopOfAForgottenTaskEndsIt(t *testing.T) {
	h, obs, _ := newGrokBg(t)
	id := h.acpAgent(nil)
	h.exec(id, "fake:bgtask 30s sleep 60")
	task := lastItem(t, obs)
	if res, _ := h.exec(id, "fake:losetasks"); res.Text != "lost" {
		t.Fatalf("lose: %+v", res)
	}
	begin := time.Now()
	got, err := h.e.StopBackground(context.Background(), id, task, executor.StopByPerson)
	wantSettled(t, got, err, begin, executor.BackgroundStopped)
}

// When the CLI's process goes away without a word, its background tasks end with it: they become unknown.
func TestProcessGoneEndsItsTasks(t *testing.T) {
	for _, c := range []struct {
		name  string
		start func(t *testing.T) (*harness, *bgObs, uuid.UUID)
	}{
		{"claude", func(t *testing.T) (*harness, *bgObs, uuid.UUID) {
			h, obs, _ := newClaudeBg(t)
			id := h.claudeAgent(nil)
			h.execRunWith(id, "fake:background 30s sleep 60")
			return h.harness, obs, id
		}},
		{"codex", func(t *testing.T) (*harness, *bgObs, uuid.UUID) {
			h, obs, _ := newCodexBg(t)
			id := h.codexAgent(nil)
			h.exec(id, "fake:background 30s sleep 60")
			return h.harness, obs, id
		}},
		{"grok", func(t *testing.T) (*harness, *bgObs, uuid.UUID) {
			h, obs, _ := newGrokBg(t)
			id := h.acpAgent(nil)
			h.exec(id, "fake:bgtask 30s sleep 60")
			return h.harness, obs, id
		}},
	} {
		t.Run(c.name, func(t *testing.T) {
			h, obs, id := c.start(t)
			task := lastItem(t, obs)
			proc, err := os.FindProcess(h.pid(id))
			if err != nil {
				t.Fatal(err)
			}
			_ = proc.Kill()
			if end := waitEnded(t, obs, task); end.Status != executor.BackgroundUnknown || end.EndedAt == nil {
				t.Fatalf("ended with the process: %+v", end)
			}
			if got, err := h.e.StopBackground(context.Background(), id, task, executor.StopByPerson); err == nil {
				t.Fatalf("nothing left to stop: %+v", got)
			}
		})
	}
}
