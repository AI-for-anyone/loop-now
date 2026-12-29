package httpapi_test

import (
	"loop-now/internal/server/apitypes"
	"loop-now/internal/server/modelcatalog"
	"strings"
	"testing"
)

func TestCodexServiceTierHTTPPersistenceAndProviderValidation(t *testing.T) {
	e := newEnv(t)
	e.api.Config.Models = modelcatalog.New([]modelcatalog.Provider{
		{ID: "openai-codex", Models: []modelcatalog.Model{{ID: "fixture", Input: []string{"text"}}}},
		{ID: "anthropic", Models: []modelcatalog.Model{{ID: "claude-x", Input: []string{"text"}}}},
	})
	model := map[string]string{"provider": "openai-codex", "modelId": "fixture"}
	a := decode[apitypes.Agent](t, e.expect(201, "POST", e.agents(), map[string]any{"name": "speed", "model": model, "serviceTier": "priority"}))
	if a.ServiceTier == nil || *a.ServiceTier != "priority" {
		t.Fatal("create lost tier")
	}
	path := "/agents/" + a.ID.String()
	version := a.ConfigVersion
	a = decode[apitypes.Agent](t, e.expect(200, "PATCH", path, map[string]any{"name": "renamed"}))
	if a.ServiceTier == nil || *a.ServiceTier != "priority" || a.ConfigVersion != version {
		t.Fatal("omission must retain tier")
	}
	a = decode[apitypes.Agent](t, e.expect(200, "PATCH", path, map[string]any{"serviceTier": "ultrafast"}))
	if a.ServiceTier == nil || *a.ServiceTier != "ultrafast" || a.ConfigVersion != version+1 {
		t.Fatal("change must bump config version")
	}
	for _, bad := range []any{"auto", "fast", "", 2, true, []string{"priority"}} {
		e.expect(422, "PATCH", path, map[string]any{"serviceTier": bad}, "X-Contract-Invalid-Request", "1")
	}
	e.expect(422, "PATCH", path, map[string]any{"model": map[string]string{"provider": "anthropic", "modelId": "claude-x"}})
	a = decode[apitypes.Agent](t, e.expect(200, "GET", path, nil))
	if a.Model.Provider != "openai-codex" || *a.ServiceTier != "ultrafast" || a.ConfigVersion != version+1 {
		t.Fatal("invalid combined update partially wrote")
	}
	a = decode[apitypes.Agent](t, e.expect(200, "PATCH", path, map[string]any{"serviceTier": nil}))
	if a.ServiceTier != nil || a.ConfigVersion != version+2 {
		t.Fatal("null must reset standard")
	}
	a = decode[apitypes.Agent](t, e.expect(200, "PATCH", path, map[string]any{"serviceTier": "default"}))
	if a.ServiceTier == nil || *a.ServiceTier != "default" {
		t.Fatal("explicit standard lost")
	}
	a = decode[apitypes.Agent](t, e.expect(200, "PATCH", path, map[string]any{"model": map[string]string{"provider": "anthropic", "modelId": "claude-x"}, "serviceTier": nil}))
	if a.ServiceTier != nil || a.Model.Provider != "anthropic" {
		t.Fatal("atomic provider+null rejected")
	}
	for _, tier := range []string{"default", "priority", "ultrafast"} {
		e.expect(422, "PATCH", path, map[string]any{"serviceTier": tier})
		e.expect(422, "POST", e.agents(), map[string]any{"name": "invalid-" + tier, "model": map[string]string{"provider": "anthropic", "modelId": "claude-x"}, "serviceTier": tier})
	}
	for _, input := range []map[string]any{{"name": "legacy", "model": model}, {"name": "null", "model": model, "serviceTier": nil}} {
		old := decode[apitypes.Agent](t, e.expect(201, "POST", e.agents(), input))
		if old.ServiceTier != nil {
			t.Fatal("default raw choice not null")
		}
	}
	list := decode[apitypes.AgentList](t, e.expect(200, "GET", e.agents(), nil))
	if len(list.Agents) != 3 {
		t.Fatal("list changed")
	}
}

// An Agent on the Codex CLI takes the speeds its model lists: null stays null (as in the person's own Codex settings),
// Standard is a real choice, and a speed the model does not have is refused with the ones it has, also when only the
// model changes. The model list gives the speeds with Codex's words.
func TestCodexCLIServiceTier(t *testing.T) {
	e := newEnv(t)
	models := modelcatalog.New([]modelcatalog.Provider{
		modelcatalog.CodexProvider([]modelcatalog.CodexModel{
			{ID: "sol", DefaultServiceTier: "priority", ServiceTiers: []modelcatalog.ServiceTier{{ID: "priority", Description: "2x speed, increased usage"}, {ID: "ultrafast"}}},
			{ID: "astra", DefaultServiceTier: "priority", ServiceTiers: []modelcatalog.ServiceTier{{ID: "priority", Description: "2x speed, increased usage"}}},
			{ID: "old", DefaultServiceTier: "priority"},
		}),
		{ID: "claude-code", Models: []modelcatalog.Model{{ID: "opus", Input: []string{"text"}}}},
	})
	e.api.Config.Models, e.api.Models = models, models

	list := decode[apitypes.ModelList](t, e.expect(200, "GET", "/model-providers/codex-cli/models", nil))
	if len(list.Models) != 3 {
		t.Fatalf("models: %+v", list.Models)
	}
	sol, old := list.Models[0], list.Models[2]
	if len(sol.ServiceTiers) != 2 || sol.ServiceTiers[0].ID != "priority" || sol.ServiceTiers[0].Description == nil || *sol.ServiceTiers[0].Description != "2x speed, increased usage" ||
		sol.ServiceTiers[1].ID != "ultrafast" || sol.ServiceTiers[1].Description != nil || sol.DefaultServiceTier != "priority" {
		t.Fatalf("speeds of sol: %+v", sol)
	}
	if old.ServiceTiers != nil || old.DefaultServiceTier != "" {
		t.Fatalf("a model without speeds: %+v", old)
	}

	model := func(id string) map[string]string { return map[string]string{"provider": "codex-cli", "modelId": id} }
	a := decode[apitypes.Agent](t, e.expect(201, "POST", e.agents(), map[string]any{"name": "codex", "model": model("sol")}))
	if a.ServiceTier != nil {
		t.Fatalf("nothing chosen is null: %v", *a.ServiceTier)
	}
	path := "/agents/" + a.ID.String()
	tier := func(want string) {
		t.Helper()
		a = decode[apitypes.Agent](t, e.expect(200, "GET", path, nil))
		if got := a.ServiceTier; (got == nil) != (want == "") || got != nil && *got != want {
			t.Fatalf("service tier %v, want %q", got, want)
		}
	}
	for _, v := range []string{"default", "priority", "ultrafast"} {
		e.expect(200, "PATCH", path, map[string]any{"serviceTier": v})
		tier(v)
	}
	for _, body := range []map[string]any{{"model": model("astra")}, {"model": model("astra"), "serviceTier": "ultrafast"}} {
		if res := e.expect(422, "PATCH", path, body); !strings.Contains(string(res), "Codex lists no speed ultrafast for astra; it has: default, priority.") {
			t.Fatalf("refusal: %s", res)
		}
	}
	tier("ultrafast")
	e.expect(200, "PATCH", path, map[string]any{"model": model("astra"), "serviceTier": nil})
	tier("")
	e.expect(200, "PATCH", path, map[string]any{"serviceTier": "priority"})
	e.expect(200, "PATCH", path, map[string]any{"model": model("sol")})
	tier("priority")
	e.expect(422, "PATCH", path, map[string]any{"model": map[string]string{"provider": "claude-code", "modelId": "opus"}})
	e.expect(200, "PATCH", path, map[string]any{"model": map[string]string{"provider": "claude-code", "modelId": "opus"}, "serviceTier": nil})
	if res := e.expect(422, "PATCH", path, map[string]any{"serviceTier": "priority"}); !strings.Contains(string(res), "Only Codex") {
		t.Fatalf("a runtime without speeds: %s", res)
	}

	// A model whose list has no speeds (an older Codex) still takes Standard.
	e.expect(422, "POST", e.agents(), map[string]any{"name": "old", "model": model("old"), "serviceTier": "priority"})
	b := decode[apitypes.Agent](t, e.expect(201, "POST", e.agents(), map[string]any{"name": "old", "model": model("old"), "serviceTier": "default"}))
	// A speed the list lost since it was chosen does not stand in the way of another change.
	e.expect(200, "PATCH", "/agents/"+b.ID.String(), map[string]any{"model": model("sol"), "serviceTier": "ultrafast"})
	e.api.Config.Models = modelcatalog.New([]modelcatalog.Provider{modelcatalog.CodexProvider([]modelcatalog.CodexModel{{ID: "sol"}})})
	e.expect(200, "PATCH", "/agents/"+b.ID.String(), map[string]any{"permissionMode": "supervised"})
}
