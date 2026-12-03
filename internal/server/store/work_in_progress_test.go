package store_test

import (
	"testing"
	"time"

	"github.com/google/uuid"

	"loop-now/internal/server/store"
)

func (e *recEnv) workInProgress() store.WorkInProgress {
	e.t.Helper()
	w, err := e.s.WorkInProgress(e.ctx)
	if err != nil {
		e.t.Fatal(err)
	}
	return w
}

// What a restart would cut off: Agents replying or running background tasks from their replies, and task steps
// replying or running background tasks from their turns. Queued work, finished work, deleted Agents and ended tasks
// are left out.
func TestWorkInProgressCountsWhatARestartInterrupts(t *testing.T) {
	e := newRecEnv(t)
	if w := e.workInProgress(); w != (store.WorkInProgress{}) {
		t.Fatalf("nothing runs yet: %+v", w)
	}

	e.turn("done", "completed", "ok")
	e.send(true, "")
	e.send(false, "queue")
	if w := e.workInProgress(); w.Agents != 1 || w.TaskSteps != 0 {
		t.Fatalf("one Agent replying, its queued message not counted again: %+v", w)
	}

	other, err := e.s.CreateAgent(e.ctx, store.ProjectScope(e.dc.Project.ID), "B", "anthropic", "claude-x", "")
	if err != nil {
		t.Fatal(err)
	}
	_, run, err := e.s.InsertMessageAndRun(e.ctx, store.NewRun{AgentID: other.ID, RunID: uuid.Must(uuid.NewV7()), Text: "go", Start: true, InstanceID: uuid.Must(uuid.NewV7())})
	if err != nil {
		t.Fatal(err)
	}
	if _, _, ok, err := e.s.FinishRun(e.ctx, run.ID, store.RunEnd{Status: "completed", Text: "started it"}); err != nil || !ok {
		t.Fatal(ok, err)
	}
	now := time.Now().UTC().Truncate(time.Millisecond)
	bg := store.BackgroundTask{Key: uuid.Must(uuid.NewV7()), AgentID: other.ID, RunID: &run.ID, NativeID: "b1", Runtime: "claude-code", Kind: "command", Label: "sleep 60", StartedAt: now, Status: "running"}
	if err := e.s.SaveBackgroundTask(e.ctx, bg); err != nil {
		t.Fatal(err)
	}
	if w := e.workInProgress(); w.Agents != 2 {
		t.Fatalf("a background task from a finished reply still runs: %+v", w)
	}
	if _, err := e.s.Pool.Exec(e.ctx, `UPDATE agents SET deleted_at = $2 WHERE id = $1`, other.ID, now); err != nil {
		t.Fatal(err)
	}
	if w := e.workInProgress(); w.Agents != 1 {
		t.Fatalf("a deleted Agent is not counted: %+v", w)
	}

	taskID, _, _, turn := taskConsoleRecord(t, e.s)
	if w := e.workInProgress(); w.TaskSteps != 0 {
		t.Fatalf("a queued step turn is not counted: %+v", w)
	}
	claimed, ok, err := e.s.ClaimTaskTurn(e.ctx, taskID, turn.RuntimeID)
	if err != nil || !ok {
		t.Fatal("claim", ok, err)
	}
	if err := e.s.MarkTaskRunning(e.ctx, claimed, 1); err != nil {
		t.Fatal(err)
	}
	if w := e.workInProgress(); w.Agents != 1 || w.TaskSteps != 1 {
		t.Fatalf("one step replying; its Agent's own conversation is idle: %+v", w)
	}
	if _, err := e.s.Pool.Exec(e.ctx, `UPDATE task_turns SET status = 'completed', ended_at = $2 WHERE id = $1`, turn.ID, now); err != nil {
		t.Fatal(err)
	}
	if w := e.workInProgress(); w.TaskSteps != 0 {
		t.Fatalf("an idle step is not counted: %+v", w)
	}
	stepBg := store.BackgroundTask{Key: uuid.Must(uuid.NewV7()), AgentID: turn.RuntimeID, TaskTurnID: &turn.ID, NativeID: "t1", Runtime: "claude-code", Kind: "command", Label: "make test", StartedAt: now, Status: "running"}
	if err := e.s.SaveBackgroundTask(e.ctx, stepBg); err != nil {
		t.Fatal(err)
	}
	if w := e.workInProgress(); w.TaskSteps != 1 {
		t.Fatalf("a background task from a step's turn still runs: %+v", w)
	}
	if _, err := e.s.Pool.Exec(e.ctx, `UPDATE task_records SET status = 'completed', ended_at = $2, document = json_set(document, '$.view.task.status', 'completed') WHERE id = $1`, taskID, now); err != nil {
		t.Fatal(err)
	}
	if w := e.workInProgress(); w.TaskSteps != 0 {
		t.Fatalf("an ended task is not counted: %+v", w)
	}
}
