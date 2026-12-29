package httpapi_test

import (
	"encoding/json"
	"runtime"
	"strings"
	"testing"

	"github.com/google/uuid"

	"loop-now/internal/server/apitypes"
	"loop-now/internal/server/modelcatalog"
)

// GET /model-providers lists the providers the runtimes' CLIs list, each with the runtime that runs it (a provider no
// runtime lists belongs to Pi) and how many models it has: nothing about accounts or keys, since every runtime uses its
// own CLI's login. The scope parameters of the old account check are gone; like any unknown parameter they are ignored.
func TestModelProvidersList(t *testing.T) {
	e := newEnv(t)
	catalog := modelcatalog.New([]modelcatalog.Provider{
		{ID: "anthropic", Models: []modelcatalog.Model{{ID: "claude-x", Name: "Claude X", Input: []string{"text"}}}},
		{ID: "openai", Name: "OpenAI", Models: []modelcatalog.Model{{ID: "gpt-x", Name: "GPT X", Input: []string{"text"}}, {ID: "gpt-y", Name: "GPT Y", Input: []string{"text"}}}},
		modelcatalog.ClaudeCodeProvider(nil),
	})
	e.api.Models, e.api.Config.Models = catalog, catalog
	plain := e.expect(200, "GET", "/model-providers", nil)
	var raw struct {
		Providers []map[string]any `json:"providers"`
	}
	if err := json.Unmarshal(plain, &raw); err != nil || len(raw.Providers) != 3 {
		t.Fatalf("providers: %s", plain)
	}
	for _, p := range raw.Providers {
		if len(p) != 4 || p["id"] == nil || p["runtime"] == nil || p["modelCount"] == nil {
			t.Fatalf("a provider has only id, name, runtime and modelCount: %v", p)
		}
	}
	var top map[string]any
	if err := json.Unmarshal(plain, &top); err != nil || len(top) != 1 {
		t.Fatalf("the list has only providers: %s", plain)
	}
	list := decode[apitypes.ModelProviderList](t, plain)
	byID := map[string]apitypes.ModelProvider{}
	for _, p := range list.Providers {
		byID[p.ID] = p
	}
	if p := byID["anthropic"]; p.Runtime != "pi" || p.ModelCount != 1 || p.Name != nil {
		t.Fatalf("a provider no runtime lists belongs to Pi: %+v", p)
	}
	if p := byID["openai"]; p.Runtime != "pi" || p.ModelCount != 2 || p.Name == nil || *p.Name != "OpenAI" {
		t.Fatalf("openai: %+v", p)
	}
	if p := byID["claude-code"]; p.Runtime != "claude-code" || p.ModelCount == 0 {
		t.Fatalf("claude-code: %+v", p)
	}
	for _, query := range []string{"?scope=platform", "?projectId=" + e.dc.Project.ID.String(), "?agentId=" + uuid.NewString()} {
		if got := e.expect(200, "GET", "/model-providers"+query, nil); string(got) != string(plain) {
			t.Fatalf("%s changed the list: %s", query, got)
		}
	}
}

// include=models lists every provider's models, so a picker can search across providers.
func TestModelProvidersIncludeModels(t *testing.T) {
	e := newEnv(t)
	list := decode[apitypes.ModelProviderList](t, e.expect(200, "GET", "/model-providers?include=models", nil))
	for _, p := range list.Providers {
		if len(p.Models) != p.ModelCount {
			t.Fatalf("%s: %d models listed, %d counted", p.ID, len(p.Models), p.ModelCount)
		}
	}
	if list.Providers[0].ID != "anthropic" || list.Providers[0].Models[0].ID != "claude-x" || list.Providers[0].Models[0].Name != "Claude X" {
		t.Fatalf("wrong models: %+v", list.Providers[0].Models)
	}
	plain := decode[apitypes.ModelProviderList](t, e.expect(200, "GET", "/model-providers", nil))
	if plain.Providers[0].Models != nil {
		t.Fatal("models are listed only with include=models")
	}
	e.expect(422, "GET", "/model-providers?include=everything", nil, "X-Contract-Invalid-Request", "1")
}

// Each runtime definition says how a person sets it up on this computer's operating system; Pi is installed with its
// own installer and logs in per model provider.
func TestRuntimeDefinitionsSetup(t *testing.T) {
	e := newEnv(t)
	type setup struct {
		Install *string `json:"install"`
		Login   *string `json:"login"`
		DocsURL *string `json:"docsUrl"`
	}
	list := decode[struct {
		Runtimes []struct {
			ID    string `json:"id"`
			Setup *setup `json:"setup"`
		} `json:"runtimes"`
	}](t, e.expect(200, "GET", "/runtime-definitions", nil))
	for _, rt := range list.Runtimes {
		switch rt.ID {
		case "pi":
			s := rt.Setup
			if s == nil || s.Install == nil || s.Login == nil || *s.Login != "pi auth login <provider>" || s.DocsURL == nil || *s.DocsURL != "https://pi.dev" {
				t.Fatalf("pi setup: %+v", s)
			}
			if runtime.GOOS == "windows" && *s.Install != `powershell -c "irm https://pi.dev/install.ps1 | iex"` || runtime.GOOS != "windows" && *s.Install != "curl -fsSL https://pi.dev/install.sh | sh" {
				t.Fatalf("pi install command for %s: %s", runtime.GOOS, *s.Install)
			}
		case "codex":
			if s := rt.Setup; s == nil || *s.Install != "npm install -g @openai/codex" || *s.Login != "codex login" || s.DocsURL == nil {
				t.Fatalf("codex setup: %+v", s)
			}
		case "grok", "antigravity":
			// Only how to log in: the platform names no installer for them.
			want := map[string]string{"grok": "grok login", "antigravity": "agy acp --login"}[rt.ID]
			if s := rt.Setup; s == nil || s.Install != nil || s.DocsURL != nil || s.Login == nil || *s.Login != want {
				t.Fatalf("%s setup: %+v", rt.ID, s)
			}
		default:
			s := rt.Setup
			if s == nil || s.Install == nil || s.Login == nil || s.DocsURL == nil || !strings.Contains(*s.Login, "claude") {
				t.Fatalf("%s setup: %+v", rt.ID, s)
			}
			if runtime.GOOS == "windows" && !strings.Contains(*s.Install, "install.ps1") || runtime.GOOS != "windows" && !strings.Contains(*s.Install, "install.sh") {
				t.Fatalf("install command for %s: %s", runtime.GOOS, *s.Install)
			}
		}
	}
}
