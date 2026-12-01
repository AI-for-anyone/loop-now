package api_test

import (
	"testing"

	"github.com/getkin/kin-openapi/openapi3"
	"github.com/google/uuid"

	"loop-now/internal/server/contracttest"
)

// A task node says whether it blocked because its step's CLI session was lost (sessionLost) and whether a retry
// started it in a new session for that reason (newSession), in the console and in the Agent contract alike.
func TestTaskNodeSessionLostContract(t *testing.T) {
	for _, file := range []string{"openapi.yaml", "agent-openapi.yaml"} {
		doc := contracttest.LoadFile(t, file)
		schema := doc.Components.Schemas["TaskNodeRun"].Value
		check := func(v map[string]any, valid bool) {
			t.Helper()
			err := schema.VisitJSON(v, openapi3.EnableJSONSchema2020())
			if (err == nil) != valid {
				t.Fatalf("%s valid=%v for %v: %v", file, valid, v, err)
			}
		}
		reason := "This step's CLI session was lost."
		node := func(extra map[string]any) map[string]any {
			n := map[string]any{"id": uuid.NewString(), "taskId": uuid.NewString(), "stepId": "work", "visit": 1, "attempt": 1,
				"agentId": uuid.NewString(), "agentName": "Worker", "runtimeId": uuid.NewString(), "status": "blocked", "inputs": map[string]any{},
				"inputVersions": []any{}, "output": nil, "edgeId": nil, "reason": reason, "reasonCode": "session_lost", "question": nil, "runIds": []any{},
				"startedAt": nil, "endedAt": nil, "branch": nil, "sleep": nil, "sleepRevision": 0, "sessionLost": true, "newSession": false}
			for k, v := range extra {
				if v == nil && (k == "sessionLost" || k == "newSession") {
					delete(n, k)
					continue
				}
				n[k] = v
			}
			return n
		}
		check(node(nil), true)
		check(node(map[string]any{"sessionLost": false, "newSession": true, "status": "running", "reason": nil, "reasonCode": nil}), true)
		check(node(map[string]any{"sessionLost": nil}), false)
		check(node(map[string]any{"newSession": nil}), false)
		check(node(map[string]any{"sessionLost": "yes"}), false)
		for _, name := range []string{"sessionLost", "newSession"} {
			if p := schema.Properties[name]; p == nil || p.Value.Description == "" {
				t.Fatalf("%s: TaskNodeRun.%s needs a description", file, name)
			}
		}
	}
}
