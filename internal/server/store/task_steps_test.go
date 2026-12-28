package store_test

import (
	"context"
	"encoding/json"
	"fmt"
	"slices"
	"testing"

	"github.com/google/uuid"
	"loop-now/internal/server/db"
	"loop-now/internal/server/store"
	"loop-now/internal/server/taskmodel"
	"loop-now/internal/server/workflow"
)

func stepStates(t taskmodel.Summary) string {
	out := ""
	for _, s := range t.Steps {
		out += s.ID + "=" + s.State + " "
	}
	return out
}

// Every way a task leaves the server carries its steps as they are now: the answer and the event of a creation and of a
// change, and the task read back, also when the stored document says something else.
func TestTaskStepsAreRightWhereverTheTaskIsGiven(t *testing.T) {
	s, p, m, a, r, instances := taskFixture(t)
	ctx := context.Background()
	r.View.Workflow.Steps = append(slices.Clone(r.View.Workflow.Steps), workflow.Step{ID: "b", Title: "next", AgentID: a.ID})
	node := func(step, status string) taskmodel.NodeRun {
		return taskmodel.NodeRun{ID: uuid.New(), TaskID: r.View.Task.ID, StepID: step, AgentID: a.ID, AgentName: a.Name, RuntimeID: instances[0].ID, Status: status, Inputs: map[string]any{}, RunIDs: []uuid.UUID{}}
	}
	first := node("a", "queued")
	r.View.Nodes = []taskmodel.NodeRun{first}
	r.SetCurrent(first)
	r.View.Task.Steps = []taskmodel.SummaryStep{{ID: "a", State: taskmodel.StepTodo}}

	latestEvent := func() taskmodel.Summary {
		t.Helper()
		var raw []byte
		if err := s.Pool.QueryRow(ctx, `SELECT data FROM task_events WHERE task_id=$1 AND type='task.updated' ORDER BY id DESC LIMIT 1`, r.View.Task.ID).Scan(&raw); err != nil {
			t.Fatal(err)
		}
		var data struct {
			Task taskmodel.Summary `json:"task"`
		}
		if err := json.Unmarshal(raw, &data); err != nil {
			t.Fatal(err)
		}
		return data.Task
	}
	answer := func(raw json.RawMessage) taskmodel.Summary {
		t.Helper()
		// Read plainly: a Detail works the steps out again by itself.
		var data struct {
			Task taskmodel.Summary `json:"task"`
		}
		if err := json.Unmarshal(raw, &data); err != nil {
			t.Fatal(err)
		}
		return data.Task
	}
	check := func(when, want string, tasks map[string]taskmodel.Summary) {
		t.Helper()
		for name, task := range tasks {
			if got := stepStates(task); got != want {
				t.Errorf("%s, %s: steps %q, want %q", when, name, got, want)
			}
		}
	}
	read := func() map[string]taskmodel.Summary {
		t.Helper()
		rec, err := s.GetTask(ctx, r.View.Task.ID)
		if err != nil {
			t.Fatal(err)
		}
		list, err := s.ListTasks(ctx, p.ID, "", 10)
		if err != nil || len(list.Tasks) != 1 {
			t.Fatal(fmt.Sprintf("%+v", list), err)
		}
		page, err := s.ListTaskPage(ctx, p.OrganizationID, taskmodel.ListQuery{Page: 1, PageSize: 10})
		if err != nil || len(page.Tasks) != 1 {
			t.Fatal(fmt.Sprintf("%+v", page), err)
		}
		return map[string]taskmodel.Summary{"GetTask": rec.View.Task, "ListTasks": list.Tasks[0], "ListTaskPage": page.Tasks[0]}
	}

	raw, err := s.CreateTask(ctx, p.ID, m.ID, newCreateAction(), func(*db.Tx) (taskmodel.Record, []store.TaskInstance, error) { return r, instances, nil })
	if err != nil {
		t.Fatal(err)
	}
	check("created", "a=current b=todo ", map[string]taskmodel.Summary{"answer": answer(raw), "event": latestEvent()})
	check("created", "a=current b=todo ", read())

	raw, err = s.MutateTask(ctx, r.View.Task.ID, nil, func(m *store.TaskMutation) (any, error) {
		m.Record.View.Nodes[0].Status = "completed"
		next := node("b", "queued")
		m.Record.View.Nodes = append(m.Record.View.Nodes, next)
		m.Record.ReplaceCurrent(first.ID, next)
		m.Record.View.Task.Status = "running"
		return m.Record.View, nil
	})
	if err != nil {
		t.Fatal(err)
	}
	check("moved on", "a=done b=current ", map[string]taskmodel.Summary{"answer": answer(raw), "event": latestEvent()})
	check("moved on", "a=done b=current ", read())

	if _, err = s.Pool.Exec(ctx, `UPDATE task_records SET document=json_remove(document,'$.view.task.steps') WHERE id=$1`, r.View.Task.ID); err != nil {
		t.Fatal(err)
	}
	check("stored before steps existed", "a=done b=current ", read())
}
