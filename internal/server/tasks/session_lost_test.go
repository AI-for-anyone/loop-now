package tasks

import (
	"context"
	"strings"
	"testing"

	"github.com/google/uuid"

	"loop-now/internal/server/auth"
	"loop-now/internal/server/executor"
	"loop-now/internal/server/store"
	"loop-now/internal/server/taskmodel"
)

// failTurn runs one turn of the current node and ends it the way the executor ends a turn whose session it cannot find
// (lost=true: the instance is marked missing and the turn fails session_missing) or with an ordinary failure.
func failTurn(t *testing.T, s *Service, id, runtime uuid.UUID, lost bool) taskmodel.NodeRun {
	t.Helper()
	ctx := context.Background()
	if err := s.Store.RecordTaskSession(ctx, runtime, "/sessions/first.jsonl"); err != nil {
		t.Fatal(err)
	}
	v := turn(t, s, id)
	result := executor.Result{Outcome: executor.OutcomeFailed, ErrorCode: executor.ErrRuntimeError, ErrorMessage: "The CLI failed."}
	if lost {
		if err := s.Store.MarkTaskSessionMissing(ctx, runtime); err != nil {
			t.Fatal(err)
		}
		result.ErrorCode, result.ErrorMessage = executor.ErrSessionMissing, "The recorded session file /sessions/first.jsonl no longer exists."
	}
	// As runTurn ends a turn: the turn's record, then the node.
	if _, err := s.Store.MutateTask(ctx, id, nil, func(m *store.TaskMutation) (any, error) {
		if _, err := s.Store.UpdateTaskTurnTx(ctx, m, v.ID, result.Outcome, "", &result.ErrorCode, &result.ErrorMessage); err != nil {
			return nil, err
		}
		return s.settleTx(ctx, m, v, result)
	}); err != nil {
		t.Fatal(err)
	}
	r := current(t, s, id)
	if r.View.Task.Status != "blocked" || r.Current().Status != "blocked" {
		t.Fatalf("the failed turn blocks the node: task=%s node=%s", r.View.Task.Status, r.Current().Status)
	}
	return *r.Current()
}

// queuedText is the text of the next queued turn of the current node.
func queuedText(t *testing.T, s *Service, id uuid.UUID) string {
	t.Helper()
	r := current(t, s, id)
	var text string
	if err := s.Store.Pool.QueryRow(context.Background(), `SELECT text FROM task_turns WHERE node_run_id=$1 AND status='queued' ORDER BY queue_seq LIMIT 1`, r.Current().ID).Scan(&text); err != nil {
		t.Fatal("the retry queues the node message:", err)
	}
	return text
}

// A step whose CLI session was lost blocks with that reason, and retrying it starts the step in a new session: the
// instance's missing session is cleared (no session file, so the runtime starts a new one), and the node message is
// sent again with a note that the earlier session was lost, besides the retry note.
func TestRetryAfterLostSessionStartsANewSession(t *testing.T) {
	s, id, p := fixture(t, false)
	ctx := context.Background()
	blocked := failTurn(t, s, id, p.RuntimeID, true)
	if !blocked.SessionLost || blocked.NewSession || blocked.Reason == nil ||
		!strings.Contains(*blocked.Reason, "session was lost") || !strings.Contains(*blocked.Reason, "new session") {
		t.Fatalf("the blocked node says its session was lost and that a retry starts a new one: lost=%v reason=%v", blocked.SessionLost, blocked.Reason)
	}
	wantReason(t, current(t, s, id), taskmodel.ReasonSessionLost)
	if r := current(t, s, id); r.View.Task.Reason == nil || *r.View.Task.Reason != *blocked.Reason {
		t.Fatalf("the task carries the node's reason: %v", r.View.Task.Reason)
	}
	var notice string
	if err := s.Store.Pool.QueryRow(ctx, `SELECT text FROM task_notifications WHERE task_id=$1 AND kind='blocked' ORDER BY id DESC LIMIT 1`, id).Scan(&notice); err != nil || !strings.Contains(notice, "new session") {
		t.Fatalf("the Manager's notice says a retry starts a new session: %q %v", notice, err)
	}

	if _, err := s.Retry(ctx, auth.Console(), id, taskmodel.RetryInput{ActionID: uuid.New(), ExpectedNodeRunID: blocked.ID, Note: "try again"}); err != nil {
		t.Fatal(err)
	}
	inst, err := s.Store.TaskInstance(ctx, p.RuntimeID)
	if err != nil || inst.SessionState != "none" || inst.SessionFile != nil {
		t.Fatalf("the retry clears the lost session: state=%q file=%v err=%v", inst.SessionState, inst.SessionFile, err)
	}
	r := current(t, s, id)
	node := r.Current()
	if node.ID == blocked.ID || node.RuntimeID != p.RuntimeID || node.Attempt != 2 || !node.NewSession || node.SessionLost || node.Status != "queued" {
		t.Fatalf("the retry starts the same instance in a new session: %+v", node)
	}
	if old := r.Node(blocked.ID); old == nil || !old.SessionLost || old.EndedAt == nil {
		t.Fatal("the blocked attempt keeps its reason")
	}
	text := queuedText(t, s, id)
	if !strings.Contains(text, "You are executing task "+id.String()) || !strings.Contains(text, "Retry note: try again") ||
		!strings.Contains(text, "earlier session of this step was lost") || !strings.Contains(text, "new session") {
		t.Fatalf("the node message is sent again with the session note and the retry note:\n%s", text)
	}
	if strings.Index(text, "earlier session of this step was lost") > strings.Index(text, "Retry note: try again") {
		t.Fatalf("the session note comes before the person's retry note:\n%s", text)
	}

	// The new session works like a first start: the turn runs, the runtime records its session, the step completes.
	v, ok, err := s.Store.ClaimTaskTurn(ctx, id, p.RuntimeID)
	if err != nil || !ok || v.NodeRunID != node.ID {
		t.Fatal("the node's turn can run again", err, ok)
	}
	if err = s.Store.RecordTaskSession(ctx, p.RuntimeID, "/sessions/second.jsonl"); err != nil {
		t.Fatal(err)
	}
	submit(t, s, id, p, nil)
	if err = s.settle(ctx, v, executor.Result{Outcome: executor.OutcomeCompleted}); err != nil {
		t.Fatal(err)
	}
	if r = current(t, s, id); r.View.Task.Status != "completed" {
		t.Fatalf("the step completes in its new session: %s", r.View.Task.Status)
	}
}

// A node blocked for any other reason retries as before: the instance keeps its session, and the node message has no
// session note.
func TestRetryKeepsAWorkingSession(t *testing.T) {
	s, id, p := fixture(t, false)
	ctx := context.Background()
	blocked := failTurn(t, s, id, p.RuntimeID, false)
	if blocked.SessionLost || blocked.NewSession || blocked.Reason == nil || strings.Contains(*blocked.Reason, "session") {
		t.Fatalf("an ordinary failure says nothing about the session: lost=%v reason=%v", blocked.SessionLost, blocked.Reason)
	}
	wantReason(t, current(t, s, id), taskmodel.ReasonRunFailed)
	if _, err := s.Retry(ctx, auth.Console(), id, taskmodel.RetryInput{ActionID: uuid.New(), ExpectedNodeRunID: blocked.ID}); err != nil {
		t.Fatal(err)
	}
	inst, err := s.Store.TaskInstance(ctx, p.RuntimeID)
	if err != nil || inst.SessionState != "active" || inst.SessionFile == nil || *inst.SessionFile != "/sessions/first.jsonl" {
		t.Fatalf("the retry keeps the session: state=%q file=%v err=%v", inst.SessionState, inst.SessionFile, err)
	}
	r := current(t, s, id)
	if node := r.Current(); node.NewSession || node.SessionLost {
		t.Fatalf("the retried node continues its session: %+v", node)
	}
	if text := queuedText(t, s, id); strings.Contains(text, "session") {
		t.Fatalf("no session note on an ordinary retry:\n%s", text)
	}
}

// The instance's session can be found missing on a turn that leaves the node blocked for another reason (for example
// a server restart while it ran): the retry still sees the missing session and starts a new one.
func TestRetryStartsANewSessionWhenTheInstanceLostItEarlier(t *testing.T) {
	s, id, p := fixture(t, false)
	ctx := context.Background()
	blocked := failTurn(t, s, id, p.RuntimeID, false)
	if err := s.Store.MarkTaskSessionMissing(ctx, p.RuntimeID); err != nil {
		t.Fatal(err)
	}
	if _, err := s.Retry(ctx, auth.Console(), id, taskmodel.RetryInput{ActionID: uuid.New(), ExpectedNodeRunID: blocked.ID}); err != nil {
		t.Fatal(err)
	}
	inst, err := s.Store.TaskInstance(ctx, p.RuntimeID)
	if err != nil || inst.SessionState != "none" || inst.SessionFile != nil {
		t.Fatalf("the retry clears the lost session: state=%q file=%v err=%v", inst.SessionState, inst.SessionFile, err)
	}
	r := current(t, s, id)
	if node := r.Current(); !node.NewSession {
		t.Fatal("the retried node is marked as started in a new session")
	}
	if text := queuedText(t, s, id); !strings.Contains(text, "earlier session of this step was lost") {
		t.Fatalf("the node message has the session note:\n%s", text)
	}
}
