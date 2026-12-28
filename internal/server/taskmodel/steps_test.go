package taskmodel

import (
	"encoding/json"
	"testing"

	"github.com/google/uuid"
	"loop-now/internal/server/workflow"
)

// stepsRecord is a task of the steps plan, server, web, join.
func stepsRecord() *Record {
	steps := []workflow.Step{{ID: "plan", Title: "Plan"}, {ID: "server", Title: "Server"}, {ID: "web", Title: "Web"}, {ID: "join", Title: "Join"}}
	return &Record{View: Detail{Workflow: workflow.Definition{StartStepID: "plan", Steps: steps}}}
}

func visit(r *Record, step, status string) NodeRun {
	n := NodeRun{ID: uuid.New(), StepID: step, AgentID: uuid.New(), RuntimeID: uuid.New(), Status: status}
	r.View.Nodes = append(r.View.Nodes, n)
	return n
}

func wantSteps(t *testing.T, r *Record, when string, states ...string) {
	t.Helper()
	r.View.SettleSteps()
	got := r.View.Task.Steps
	if len(got) != len(states) {
		t.Fatalf("%s: steps = %+v, want %v", when, got, states)
	}
	for i, state := range states {
		if got[i].ID != r.View.Workflow.Steps[i].ID || got[i].State != state {
			t.Fatalf("%s: steps = %+v, want %v in the workflow's order", when, got, states)
		}
	}
}

func TestStepsFollowTheTask(t *testing.T) {
	r := stepsRecord()
	wantSteps(t, r, "before the first node", StepTodo, StepTodo, StepTodo, StepTodo)
	plan := visit(r, "plan", "queued")
	r.SetCurrent(plan)
	wantSteps(t, r, "the first step queued", StepCurrent, StepTodo, StepTodo, StepTodo)
	r.Node(plan.ID).Status = "blocked"
	wantSteps(t, r, "the first step blocked", StepCurrent, StepTodo, StepTodo, StepTodo)
	retry := visit(r, "plan", "running")
	r.ReplaceCurrent(plan.ID, retry)
	wantSteps(t, r, "the first step retried", StepCurrent, StepTodo, StepTodo, StepTodo)

	// The fork: both branches at once, then one after the other arrives.
	r.Node(retry.ID).Status = "completed"
	r.RemoveCurrent(retry.ID)
	server := visit(r, "server", "running")
	r.AddCurrent(server)
	wantSteps(t, r, "one branch started, the other waits its turn", StepDone, StepCurrent, StepTodo, StepTodo)
	web := visit(r, "web", "running")
	r.AddCurrent(web)
	wantSteps(t, r, "two branches at work", StepDone, StepCurrent, StepCurrent, StepTodo)
	r.Node(server.ID).Status = "completed"
	r.RemoveCurrent(server.ID)
	wantSteps(t, r, "one branch arrived", StepDone, StepDone, StepCurrent, StepTodo)
	r.Node(web.ID).Status = "completed"
	r.RemoveCurrent(web.ID)
	join := visit(r, "join", "running")
	r.SetCurrent(join)
	wantSteps(t, r, "joined", StepDone, StepDone, StepDone, StepCurrent)

	// The way back: a step done before is current again, the ones after it stay done.
	r.Node(join.ID).Status = "completed"
	again := visit(r, "server", "queued")
	r.ReplaceCurrent(join.ID, again)
	wantSteps(t, r, "back to a step done before", StepDone, StepCurrent, StepDone, StepDone)
	r.Node(again.ID).Status = "completed"
	last := visit(r, "join", "running")
	r.ReplaceCurrent(again.ID, last)
	wantSteps(t, r, "the last step again", StepDone, StepDone, StepDone, StepCurrent)
	// The node that ends the task stays its current node.
	r.Node(last.ID).Status, r.View.Task.Status = "completed", "completed"
	wantSteps(t, r, "completed", StepDone, StepDone, StepDone, StepDone)
}

// What is stored never counts: views saved before steps existed, and steps that no longer fit the nodes.
func TestStepsOfAStoredViewAreWorkedOutAgain(t *testing.T) {
	r := stepsRecord()
	visit(r, "plan", "completed")
	server := visit(r, "server", "running")
	r.SetCurrent(server)
	r.View.Task.Steps = []SummaryStep{{ID: "plan", State: StepTodo}, {ID: "gone", State: StepCurrent}}
	stale, err := json.Marshal(r)
	if err != nil {
		t.Fatal(err)
	}
	var doc struct {
		View map[string]any `json:"view"`
	}
	if err := json.Unmarshal(stale, &doc); err != nil {
		t.Fatal(err)
	}
	task := doc.View["task"].(map[string]any)
	delete(task, "steps")
	delete(task, "currentNodes") // stored before forks: only the single fields
	old, err := json.Marshal(doc)
	if err != nil {
		t.Fatal(err)
	}
	for name, stored := range map[string][]byte{"stale steps": stale, "no steps": old} {
		var got Record
		if err := json.Unmarshal(stored, &got); err != nil {
			t.Fatal(name, err)
		}
		want := []SummaryStep{{"plan", StepDone}, {"server", StepCurrent}, {"web", StepTodo}, {"join", StepTodo}}
		if len(got.View.Task.Steps) != len(want) {
			t.Fatalf("%s: steps = %+v, want %+v", name, got.View.Task.Steps, want)
		}
		for i := range want {
			if got.View.Task.Steps[i] != want[i] {
				t.Fatalf("%s: steps = %+v, want %+v", name, got.View.Task.Steps, want)
			}
		}
	}
}
