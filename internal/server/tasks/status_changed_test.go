package tasks

import (
	"context"
	"errors"
	"sync"
	"testing"

	"loop-now/internal/server/executor"
	"loop-now/internal/server/store"
	"loop-now/internal/server/taskmodel"
)

// statusLog records what the store reports through TaskStatusChanged.
type statusLog struct {
	mu  sync.Mutex
	got []string
}

func (l *statusLog) changed(before, after taskmodel.Record) {
	l.mu.Lock()
	defer l.mu.Unlock()
	l.got = append(l.got, before.View.Task.Status+" > "+after.View.Task.Status+" "+after.View.Task.Title)
}

func (l *statusLog) list() []string {
	l.mu.Lock()
	defer l.mu.Unlock()
	return append([]string(nil), l.got...)
}

func TestATaskThatCompletesIsReportedOnceAfterCommit(t *testing.T) {
	s, id, p := fixture(t, false)
	log := &statusLog{}
	s.Store.TaskStatusChanged = log.changed
	ctx := context.Background()
	// A change that keeps the status, and one that fails, report nothing.
	if _, err := s.Store.MutateTask(ctx, id, nil, func(m *store.TaskMutation) (any, error) {
		m.Record.View.Task.Title = "Renamed"
		return nil, nil
	}); err != nil {
		t.Fatal(err)
	}
	if _, err := s.Store.MutateTask(ctx, id, nil, func(m *store.TaskMutation) (any, error) {
		m.Record.View.Task.Status = "blocked"
		return nil, errors.New("rolled back")
	}); err == nil {
		t.Fatal("the failing change was saved")
	}
	v := turn(t, s, id)
	submit(t, s, id, p, nil)
	if err := s.settle(ctx, v, executor.Result{Outcome: "completed"}); err != nil {
		t.Fatal(err)
	}
	if r := current(t, s, id); r.View.Task.Status != "completed" {
		t.Fatalf("status %s", r.View.Task.Status)
	}
	if got := log.list(); len(got) != 1 || got[0] != "running > completed Renamed" {
		t.Fatalf("reported %q", got)
	}
}

func TestATaskThatBlocksIsReported(t *testing.T) {
	s, id, _ := fixture(t, false)
	log := &statusLog{}
	s.Store.TaskStatusChanged = log.changed
	v := turn(t, s, id)
	// The step ends without submitting: the task blocks.
	if err := s.settle(context.Background(), v, executor.Result{Outcome: "completed"}); err != nil {
		t.Fatal(err)
	}
	if r := current(t, s, id); r.View.Task.Status != "blocked" {
		t.Fatalf("status %s", r.View.Task.Status)
	}
	if got := log.list(); len(got) != 1 || got[0] != "running > blocked Task" {
		t.Fatalf("reported %q", got)
	}
}
