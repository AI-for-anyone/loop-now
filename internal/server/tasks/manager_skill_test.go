package tasks

import (
	"context"
	"testing"

	"loop-now/internal/server/store"
)

// A task step of the project's Manager gets the Manager's Skill like its regular conversation does: whether its Agent
// is the Manager is read on every dispatch from the project as it is now, not frozen when the task started.
func TestTaskInstanceFollowsCurrentManager(t *testing.T) {
	svc, taskID, p := fixture(t, false) // the fixture's Agent is its project's Manager
	ctx := context.Background()
	agent, err := svc.Store.GetAgent(ctx, p.ID)
	if err != nil {
		t.Fatal(err)
	}
	project := *agent.ProjectID
	captureInstance(t, svc, taskID, p, project)
	other, err := svc.Store.CreateAgent(ctx, store.ProjectScope(project), "Other", "example", "model", "")
	if err != nil {
		t.Fatal(err)
	}
	src := &Source{Store: svc.Store}
	manager := func(step string) bool {
		t.Helper()
		got, err := src.ExecutionSnapshot(ctx, p.RuntimeID)
		if err != nil {
			t.Fatalf("%s: %v", step, err)
		}
		return got.ProjectManager
	}
	if !manager("the Agent is the Manager") {
		t.Fatal("the Manager's task step should get the Manager's Skill")
	}
	if _, err := svc.Store.SetProjectManager(ctx, project, other.ID); err != nil {
		t.Fatal(err)
	}
	if manager("another Agent became the Manager") {
		t.Fatal("after the Manager changed, the former Manager's step should not get the Manager's Skill")
	}
	if _, err := svc.Store.SetProjectManager(ctx, project, p.ID); err != nil {
		t.Fatal(err)
	}
	if !manager("the Agent is the Manager again") {
		t.Fatal("the step of the Agent made Manager during the task should get the Manager's Skill")
	}
	if _, err := svc.Store.ClearProjectManager(ctx, project); err != nil {
		t.Fatal(err)
	}
	if manager("the project has no Manager") {
		t.Fatal("without a Manager, no step gets the Manager's Skill")
	}
}
