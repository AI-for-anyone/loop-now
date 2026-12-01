package tasks

import (
	"context"
	"testing"

	"github.com/google/uuid"

	"loop-now/internal/server/auth"
	"loop-now/internal/server/executor"
	"loop-now/internal/server/taskmodel"
)

// wantReason checks that the task and its first current node carry the reason code (none for ""), with a reason.
func wantReason(t *testing.T, r taskmodel.Record, code string) {
	t.Helper()
	same := func(got *string) bool { return code == "" && got == nil || got != nil && *got == code }
	if r.View.Task.Reason == nil || !same(r.View.Task.ReasonCode) {
		t.Fatalf("task reason %v code %v, want code %q", r.View.Task.Reason, r.View.Task.ReasonCode, code)
	}
	n := r.Active()[0]
	if n.Reason == nil || !same(n.ReasonCode) {
		t.Fatalf("node reason %v code %v, want code %q", n.Reason, n.ReasonCode, code)
	}
}

// A turn that ends without a result or an open question blocks with the platform's code; a retry clears the task's
// reason and code, and the blocked node keeps its own.
func TestTurnEndedWithoutResultHasACode(t *testing.T) {
	s, id, _ := fixture(t, false)
	ctx := context.Background()
	v := turn(t, s, id)
	if e := s.settle(ctx, v, executor.Result{Outcome: executor.OutcomeCompleted}); e != nil {
		t.Fatal(e)
	}
	r := current(t, s, id)
	wantReason(t, r, taskmodel.ReasonTurnEndedWithoutResult)
	old := r.Current().ID
	if _, e := s.Retry(ctx, auth.Console(), id, taskmodel.RetryInput{ActionID: uuid.New(), ExpectedNodeRunID: old}); e != nil {
		t.Fatal(e)
	}
	r = current(t, s, id)
	if r.View.Task.Reason != nil || r.View.Task.ReasonCode != nil {
		t.Fatalf("a retry clears the task's reason: %v %v", r.View.Task.Reason, r.View.Task.ReasonCode)
	}
	if n := r.Node(old); n.ReasonCode == nil || *n.ReasonCode != taskmodel.ReasonTurnEndedWithoutResult {
		t.Fatalf("the blocked node keeps its code: %v", n.ReasonCode)
	}
	if n := r.Current(); n.Reason != nil || n.ReasonCode != nil {
		t.Fatalf("the new attempt starts without a reason: %v %v", n.Reason, n.ReasonCode)
	}
}

// A run that ends abnormally blocks with run_failed.
func TestFailedRunHasACode(t *testing.T) {
	s, id, _ := fixture(t, false)
	v := turn(t, s, id)
	if e := s.settle(context.Background(), v, executor.Result{Outcome: executor.OutcomeFailed}); e != nil {
		t.Fatal(e)
	}
	wantReason(t, current(t, s, id), taskmodel.ReasonRunFailed)
}

// An Agent that gives up with its own words (loopctl task fail) blocks the task with them as written and no code.
func TestAgentFailureKeepsItsWordsWithoutACode(t *testing.T) {
	s, id, p := fixture(t, false)
	_ = turn(t, s, id)
	r := current(t, s, id)
	words := "The deploy key is missing; a person has to add it."
	if _, e := s.Fail(context.Background(), p, id, r.Current().ID, taskmodel.FailInput{ActionID: uuid.New(), Reason: words}); e != nil {
		t.Fatal(e)
	}
	r = current(t, s, id)
	wantReason(t, r, "")
	if *r.View.Task.Reason != words || *r.Current().Reason != words {
		t.Fatalf("the Agent's words change: %q %q", *r.View.Task.Reason, *r.Current().Reason)
	}
}

// A task that would go past its limit of node visits blocks with visit_limit_reached.
func TestVisitLimitHasACode(t *testing.T) {
	s, id, p := fixture(t, true)
	s.Options.MaxVisits = 1
	edge := "again"
	v := turn(t, s, id)
	submit(t, s, id, p, &edge)
	if e := s.settle(context.Background(), v, executor.Result{Outcome: executor.OutcomeCompleted}); e != nil {
		t.Fatal(e)
	}
	wantReason(t, current(t, s, id), taskmodel.ReasonVisitLimitReached)
}

// A run a person stopped, with nothing queued after it, blocks with stopped_by_person.
func TestStoppedRunHasACode(t *testing.T) {
	s, id, p := fixture(t, false)
	ctx := context.Background()
	v := turn(t, s, id)
	// What stopping the run records (store.StopTaskNodeRunTx): an abort request marked as a person's stop.
	if _, e := s.Store.Pool.Exec(ctx, `INSERT INTO lifecycle_events(id,agent_id,type,data,task_turn_id) VALUES($1,$2,'run.abort_requested','{"stop":true}',$3)`, uuid.New(), p.ID, v.ID); e != nil {
		t.Fatal(e)
	}
	if e := s.settle(ctx, v, executor.Result{Outcome: executor.OutcomeInterrupted}); e != nil {
		t.Fatal(e)
	}
	wantReason(t, current(t, s, id), taskmodel.ReasonStoppedByPerson)
}
