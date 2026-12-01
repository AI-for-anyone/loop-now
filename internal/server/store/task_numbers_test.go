package store_test

import (
	"context"
	"encoding/json"
	"errors"
	"slices"
	"strings"
	"sync"
	"testing"

	"github.com/google/uuid"

	"loop-now/internal/server/db"
	"loop-now/internal/server/store"
	"loop-now/internal/server/taskmodel"
)

// numberWorld is two projects that can both create tasks.
type numberWorld struct {
	t        *testing.T
	s        *store.Store
	p, other uuid.UUID
	managers map[uuid.UUID]store.Agent
	agents   map[uuid.UUID]store.Agent
	template taskmodel.Record
}

func newNumberWorld(t *testing.T) numberWorld {
	t.Helper()
	s, p, m, a, template, _ := taskFixture(t)
	ctx := context.Background()
	other, err := s.CreateProject(ctx, p.OrganizationID, "Another project")
	if err != nil {
		t.Fatal(err)
	}
	om, err := s.CreateAgent(ctx, store.ProjectScope(other.ID), "Manager", "example", "model", "")
	if err != nil {
		t.Fatal(err)
	}
	oa, err := s.CreateAgent(ctx, store.ProjectScope(other.ID), "executor", "example", "model", "")
	if err != nil {
		t.Fatal(err)
	}
	if _, err = s.SetProjectManager(ctx, other.ID, om.ID); err != nil {
		t.Fatal(err)
	}
	return numberWorld{t: t, s: s, p: p.ID, other: other.ID, template: template,
		managers: map[uuid.UUID]store.Agent{p.ID: m, other.ID: om}, agents: map[uuid.UUID]store.Agent{p.ID: a, other.ID: oa}}
}

func newCreateAction() store.TaskAction {
	return store.TaskAction{ActorKey: "manager", ID: uuid.New(), Operation: "createTask", Body: []byte(`{}`)}
}

// create creates a task in project; adjust, when not nil, changes the built record inside the creating transaction, as
// the task service does when it names a workspace branch after the number.
func (w numberWorld) create(project uuid.UUID, action store.TaskAction, adjust func(*db.Tx, *taskmodel.Record) error) (taskmodel.Detail, error) {
	agent := w.agents[project]
	r := w.template
	r.View.Task.ID, r.View.Task.ProjectID = uuid.New(), project
	r.View.Workflow.Steps = slices.Clone(r.View.Workflow.Steps)
	r.View.Workflow.Steps[0].AgentID = agent.ID
	instances := []store.TaskInstance{{ID: uuid.New(), TaskID: r.View.Task.ID, AgentID: agent.ID, AgentName: agent.Name, Snapshot: []byte("fixture"), Sources: []store.TaskFrozenSource{}}}
	out, err := w.s.CreateTask(context.Background(), project, w.managers[project].ID, action, func(tx *db.Tx) (taskmodel.Record, []store.TaskInstance, error) {
		if adjust != nil {
			if err := adjust(tx, &r); err != nil {
				return taskmodel.Record{}, nil, err
			}
		}
		return r, instances, nil
	})
	if err != nil {
		return taskmodel.Detail{}, err
	}
	var d taskmodel.Detail
	err = json.Unmarshal(out, &d)
	return d, err
}

func (w numberWorld) mustCreate(project uuid.UUID) taskmodel.Detail {
	w.t.Helper()
	d, err := w.create(project, newCreateAction(), nil)
	if err != nil {
		w.t.Fatal(err)
	}
	return d
}

// Task numbers come from one counter shared by every project of the instance and are assigned at creation: projects
// that create tasks in turn get consecutive numbers, concurrent creations never get the same number, a failed creation
// takes no number, replaying the same action gets the original number back, and a number is not reused after its task
// is deleted, in any project; later changes keep the number and cannot change it.
func TestTaskNumbersAcrossProjects(t *testing.T) {
	w := newNumberWorld(t)
	s, p, other := w.s, w.p, w.other
	ctx := context.Background()

	first := w.mustCreate(p)
	replayAction := newCreateAction()
	second, err := w.create(p, replayAction, nil)
	if err != nil {
		t.Fatal(err)
	}
	if first.Task.Number != 1 || second.Task.Number != 2 {
		t.Fatalf("numbers should be assigned in order from 1: %d %d", first.Task.Number, second.Task.Number)
	}
	if got := w.mustCreate(other); got.Task.Number != 3 {
		t.Fatalf("another project should continue the same numbers: %d", got.Task.Number)
	}
	if replay, err := w.create(p, replayAction, nil); err != nil || replay.Task.ID != second.Task.ID || replay.Task.Number != 2 {
		t.Fatalf("replaying the same action should return the original task and number: %+v %v", replay.Task, err)
	}
	if _, err := s.CreateTask(ctx, p, w.managers[p].ID, newCreateAction(), func(*db.Tx) (taskmodel.Record, []store.TaskInstance, error) {
		return taskmodel.Record{}, nil, errors.New("build failed")
	}); err == nil {
		t.Fatal("a creation whose build fails should return an error")
	}
	if got := w.mustCreate(p); got.Task.Number != 4 {
		t.Fatalf("replays and failed creations should not take a number: %d", got.Task.Number)
	}
	var turns []int64
	for _, project := range []uuid.UUID{other, p, other, p} {
		turns = append(turns, w.mustCreate(project).Task.Number)
	}
	if !slices.Equal(turns, []int64{5, 6, 7, 8}) {
		t.Fatalf("projects creating tasks in turn should get consecutive numbers: %v", turns)
	}

	var wg sync.WaitGroup
	numbers := make(chan int64, 8)
	for i := range 8 {
		wg.Go(func() {
			project := p
			if i%2 == 1 {
				project = other
			}
			d, err := w.create(project, newCreateAction(), nil)
			if err != nil {
				t.Error(err)
				return
			}
			numbers <- d.Task.Number
		})
	}
	wg.Wait()
	close(numbers)
	var concurrent []int64
	for n := range numbers {
		concurrent = append(concurrent, n)
	}
	slices.Sort(concurrent)
	if !slices.Equal(concurrent, []int64{9, 10, 11, 12, 13, 14, 15, 16}) {
		t.Fatalf("concurrent creations in both projects should get distinct consecutive numbers: %v", concurrent)
	}

	// Delete the task with the largest number (there is currently no way to delete a task, so the row is deleted
	// directly); the next number, in either project, still does not reuse it.
	var last, lastProject uuid.UUID
	if err := s.Pool.QueryRow(ctx, `SELECT id, project_id FROM task_records WHERE number=16`).Scan(&last, &lastProject); err != nil {
		t.Fatal(err)
	}
	for _, q := range []string{`DELETE FROM task_events WHERE task_id=$1`, `DELETE FROM task_actions WHERE task_id=$1`, `DELETE FROM task_instances WHERE task_id=$1`, `DELETE FROM task_records WHERE id=$1`} {
		mustExec(t, s, q, last)
	}
	elsewhere := map[uuid.UUID]uuid.UUID{p: other, other: p}[lastProject]
	if got := w.mustCreate(elsewhere); got.Task.Number != 17 {
		t.Fatalf("the number of a deleted task should not be reused in another project: %d", got.Task.Number)
	}
	if got := w.mustCreate(lastProject); got.Task.Number != 18 {
		t.Fatalf("the number of a deleted task should not be reused in its own project: %d", got.Task.Number)
	}

	if _, err := s.MutateTask(ctx, first.Task.ID, nil, func(tx *store.TaskMutation) (any, error) {
		tx.Record.EdgeCounts["visits"]++
		return tx.Record.View, nil
	}); err != nil {
		t.Fatal(err)
	}
	if got, err := s.GetTask(ctx, first.Task.ID); err != nil || got.View.Task.Number != 1 || got.View.Task.Version != 2 {
		t.Fatalf("the number should be kept after a change: %+v %v", got.View.Task, err)
	}
	if _, err := s.MutateTask(ctx, first.Task.ID, nil, func(tx *store.TaskMutation) (any, error) {
		tx.Record.View.Task.Number = 99
		return nil, nil
	}); !db.IsRaise(err, "task_number_is_immutable") {
		t.Fatalf("changing the number should be rejected: %v", err)
	}
	var listed []int64
	for _, project := range []uuid.UUID{p, other} {
		page, err := s.ListTasks(ctx, project, "", 100)
		if err != nil {
			t.Fatal(err)
		}
		for _, task := range page.Tasks {
			listed = append(listed, task.Number)
		}
	}
	slices.Sort(listed) // tasks in the test have the same creation time, so the list order is undefined
	if !slices.Equal(listed, []int64{1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15, 17, 18}) {
		t.Fatalf("the lists should carry numbers, each once: %v", listed)
	}
}

// NextTaskNumber, read inside the creating transaction, is the number the task gets, whichever project took the last
// one; a task with a workspace whose expected number differs is refused (its branch would carry the wrong number).
func TestNextTaskNumberPredictsTheAssignedNumber(t *testing.T) {
	w := newNumberWorld(t)
	workspace := &taskmodel.Workspace{Mode: taskmodel.WorkspaceModeCopy, Folder: "/code/app", Path: "/data/worktrees/t/app", State: taskmodel.WorkspaceStatePending}
	predict := func(offset int64) func(*db.Tx, *taskmodel.Record) error {
		return func(tx *db.Tx, r *taskmodel.Record) error {
			n, err := store.NextTaskNumber(context.Background(), tx)
			r.View.Task.Number, r.View.Workspace = n+offset, workspace
			return err
		}
	}
	w.mustCreate(w.other)
	w.mustCreate(w.p)
	for _, project := range []uuid.UUID{w.other, w.p, w.p} {
		before := w.mustCreate(w.other).Task.Number
		d, err := w.create(project, newCreateAction(), predict(0))
		if err != nil || d.Task.Number != before+1 {
			t.Fatalf("predicted creation = %d %v, want %d", d.Task.Number, err, before+1)
		}
	}
	if _, err := w.create(w.p, newCreateAction(), predict(1)); err == nil || !strings.Contains(err.Error(), "expected") {
		t.Fatalf("a wrong prediction should be refused: %v", err)
	}
	if got := w.mustCreate(w.p); got.Task.Number != 9 {
		t.Fatalf("a refused creation should not take a number: %d", got.Task.Number)
	}
}
