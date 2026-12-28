package httpapi_test

import (
	"context"
	"testing"

	"github.com/google/uuid"

	"loop-now/internal/server/apitypes"
	"loop-now/internal/server/store"
)

// An Agent that has never replied has no activity, in its project's list and in the platform's (every answer is also
// checked against the contract).
func TestAgentActivityOfANewAgent(t *testing.T) {
	e := newEnv(t)
	model := map[string]string{"provider": "anthropic", "modelId": "claude-x"}
	for _, path := range []string{"/projects/" + e.dc.Project.ID.String() + "/agents", "/platform/agents"} {
		e.expect(201, "POST", path, map[string]any{"name": "new", "model": model})
		list := decode[apitypes.AgentList](t, e.expect(200, "GET", path, nil))
		if len(list.Agents) != 1 || list.Agents[0].Activity != (apitypes.AgentActivity{State: apitypes.ActivityNone}) {
			t.Fatalf("%s: %+v", path, list.Agents)
		}
	}
}

// markAgentSeen takes a reply of the Agent's own conversation, any number of times, and is for the console only.
func TestMarkAgentSeen(t *testing.T) {
	e := newEnv(t)
	model := map[string]string{"provider": "anthropic", "modelId": "claude-x"}
	agents := "/projects/" + e.dc.Project.ID.String() + "/agents"
	mine := decode[apitypes.Agent](t, e.expect(201, "POST", agents, map[string]any{"name": "mine", "model": model}))
	other := decode[apitypes.Agent](t, e.expect(201, "POST", agents, map[string]any{"name": "other", "model": model}))
	reply := func(agent uuid.UUID) uuid.UUID {
		t.Helper()
		_, run, err := e.st.InsertMessageAndRun(context.Background(), store.NewRun{AgentID: agent, RunID: uuid.Must(uuid.NewV7()), Text: "Hello", Start: true, InstanceID: uuid.Must(uuid.NewV7())})
		if err != nil {
			t.Fatal(err)
		}
		return run.ID
	}
	run, foreign := reply(mine.ID), reply(other.ID)
	path := "/agents/" + mine.ID.String() + "/seen"
	for range 2 {
		e.expect(204, "POST", path, map[string]any{"runId": run})
	}
	e.expectError(404, "not_found", "POST", path, map[string]any{"runId": foreign})
	e.expectError(404, "not_found", "POST", path, map[string]any{"runId": uuid.Must(uuid.NewV7())})
	e.expectError(404, "not_found", "POST", "/agents/"+uuid.Must(uuid.NewV7()).String()+"/seen", map[string]any{"runId": run})
	if missing := decode[apitypes.ErrorBody](t, e.expect(422, "POST", path, map[string]any{}, "X-Contract-Invalid-Request", "1")); len(missing.Error.Fields) != 1 || missing.Error.Fields[0].Field != "runId" {
		t.Fatalf("a missing run points at runId: %+v", missing)
	}
	_, tok := e.identity("seen-bot")
	e.external(tok).expectError(403, "forbidden", "POST", path, map[string]any{"runId": run})
}
