package agentconfig_test

import (
	"context"
	"testing"

	"github.com/google/uuid"
)

// The start snapshot says whether the Agent is its project's current Manager (it then gets the Manager's Skill); a
// change of Manager shows in the next snapshot of both Agents.
func TestProjectManagerSnapshot(t *testing.T) {
	e := newEnv(t)
	ctx := context.Background()
	a, b := e.agent(t), e.agent(t)
	manager := func(id uuid.UUID) bool {
		t.Helper()
		snap, err := e.svc.ExecutionSnapshot(ctx, id)
		if err != nil {
			t.Fatal(err)
		}
		return snap.ProjectManager
	}
	if manager(a.ID) || manager(b.ID) {
		t.Fatal("no Agent is the Manager yet")
	}
	if _, err := e.svc.SetProjectManager(ctx, *a.ProjectID, a.ID); err != nil {
		t.Fatal(err)
	}
	if !manager(a.ID) || manager(b.ID) {
		t.Fatal("only the Manager's snapshot should say so")
	}
	if _, err := e.svc.SetProjectManager(ctx, *a.ProjectID, b.ID); err != nil {
		t.Fatal(err)
	}
	if manager(a.ID) || !manager(b.ID) {
		t.Fatal("after the Manager changed, the snapshots should follow")
	}
	if _, err := e.svc.ClearProjectManager(ctx, *a.ProjectID); err != nil {
		t.Fatal(err)
	}
	if manager(a.ID) || manager(b.ID) {
		t.Fatal("without a Manager, no snapshot says so")
	}
}
