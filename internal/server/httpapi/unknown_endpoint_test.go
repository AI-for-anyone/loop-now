package httpapi_test

import (
	"net/http"
	"testing"

	"github.com/google/uuid"

	"loop-now/internal/server/apitypes"
)

// A request that matches no endpoint returns 404 not_found with details.reason unknown_endpoint on every surface
// (console, Agent API, external port), so clients can tell "this server has no such endpoint" from a missing
// resource without reading the message; a missing resource still returns not_found without details.
func TestUnknownEndpointDetails(t *testing.T) {
	e := newEnv(t)
	a := e.platformAgent("Unknown endpoint")
	_, secret := e.identity("unknown-endpoint")
	console, agent, external := e.console(), e.agentCaller(a.ID), e.external(secret)
	for name, c := range map[string]caller{"console": console, "agent": agent, "external": external} {
		// Unknown paths are not in the contract, so they are requested with a client that does not validate.
		c.client = http.DefaultClient
		for _, path := range []string{"/no-such-endpoint", "/agents/" + uuid.NewString() + "/no-such-endpoint"} {
			body := decode[apitypes.ErrorBody](t, c.expect(404, "GET", path, nil))
			details, _ := body.Error.Details.(map[string]any)
			if body.Error.Code != "not_found" || details["reason"] != apitypes.NotFoundUnknownEndpoint || len(details) != 1 {
				t.Fatalf("%s %s: %+v", name, path, body.Error)
			}
		}
	}
	missing := decode[apitypes.ErrorBody](t, e.expect(404, "GET", "/agents/"+uuid.NewString(), nil))
	if missing.Error.Code != "not_found" || missing.Error.Details != nil {
		t.Fatalf("a missing resource carries no details: %+v", missing.Error)
	}
}

// Loop Now keeps no model accounts, keys or models.json settings: their endpoints are gone and answer like any other
// path the server does not have, even for an Agent and a project that exist.
func TestRemovedModelEndpoints(t *testing.T) {
	e := newEnv(t)
	agent := e.platformAgent("No model keys")
	console := e.console()
	// The paths are not in the contract any more, so they are requested with a client that does not validate.
	console.client = http.DefaultClient
	a, p, op := "/agents/"+agent.ID.String(), "/projects/"+e.dc.Project.ID.String(), uuid.NewString()
	for _, c := range []struct{ method, path string }{
		{"GET", "/model-settings"}, {"PUT", "/model-settings"},
		{"PUT", a + "/model-credential"}, {"DELETE", a + "/model-credential"},
		{"GET", a + "/model-auth"}, {"POST", a + "/model-auth/operations"},
		{"GET", a + "/model-auth/operations/" + op}, {"POST", a + "/model-auth/operations/" + op + "/cancel"},
		{"GET", p + "/model-auth/operations"}, {"POST", p + "/model-auth/operations"},
		{"GET", p + "/model-auth/operations/" + op}, {"POST", p + "/model-auth/operations/" + op + "/cancel"},
	} {
		var input any
		if c.method != "GET" && c.method != "DELETE" {
			input = map[string]any{"provider": "anthropic", "key": "synthetic-key"}
		}
		body := decode[apitypes.ErrorBody](t, console.expect(404, c.method, c.path, input))
		details, _ := body.Error.Details.(map[string]any)
		if body.Error.Code != "not_found" || details["reason"] != apitypes.NotFoundUnknownEndpoint {
			t.Fatalf("%s %s: %+v", c.method, c.path, body.Error)
		}
	}
}
