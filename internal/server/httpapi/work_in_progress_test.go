package httpapi_test

import (
	"context"
	"testing"

	"github.com/google/uuid"

	"loop-now/internal/server/store"
)

// The desktop app's count before "Restart and update": an Agent replying counts, a queued message does not.
func TestWorkInProgressEndpoint(t *testing.T) {
	e := newEnv(t)
	if got := decode[store.WorkInProgress](t, e.expect(200, "GET", "/work-in-progress", nil)); got != (store.WorkInProgress{}) {
		t.Fatalf("idle: %+v", got)
	}
	a, err := e.st.CreateAgent(context.Background(), store.ProjectScope(e.dc.Project.ID), "busy", "anthropic", "claude-x", "")
	if err != nil {
		t.Fatal(err)
	}
	for _, start := range []bool{true, false} {
		if _, _, err := e.st.InsertMessageAndRun(context.Background(), store.NewRun{AgentID: a.ID, RunID: uuid.Must(uuid.NewV7()), Text: "go", Start: start,
			WhenBusy: "queue", InstanceID: uuid.Must(uuid.NewV7())}); err != nil {
			t.Fatal(err)
		}
	}
	if got := decode[store.WorkInProgress](t, e.expect(200, "GET", "/work-in-progress", nil)); got.Agents != 1 || got.TaskSteps != 0 {
		t.Fatalf("one Agent replying: %+v", got)
	}
}
