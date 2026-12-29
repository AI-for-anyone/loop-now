package modelcatalog

import (
	"slices"
	"testing"

	"loop-now/internal/server/agentruntime"
)

// The codex-cli provider has no models until the local Codex was asked; then it has the models Codex lists, without
// hidden ones, with the reasoning efforts the platform knows as thinking levels.
func TestCodexModels(t *testing.T) {
	r := NewRegistry(New(nil))
	p, ok := r.Provider(agentruntime.CodexProvider)
	if !ok || len(p.Models) != 0 || p.Name != "Codex" {
		t.Fatalf("before Codex was asked: %+v", p)
	}
	r.SetLocalProviders(agentruntime.Codex, []Provider{CodexProvider([]CodexModel{
		{ID: "gpt-test", Name: "GPT Test", Efforts: []string{"low", "medium", "high", "xhigh", "ultra"}, DefaultEffort: "medium", Images: true},
		{ID: "gpt-mini", Name: "GPT Mini", Efforts: []string{"low"}, DefaultEffort: "ultra"},
		{ID: "gpt-hidden", Name: "Hidden", Hidden: true},
	})})
	p, _ = r.Provider(agentruntime.CodexProvider)
	if len(p.Models) != 2 {
		t.Fatalf("models: %+v", p.Models)
	}
	m := p.Models[0]
	if m.ID != "gpt-test" || m.Name != "GPT Test" || !m.Reasoning || !slices.Equal(m.ThinkingLevels, []string{"low", "medium", "high", "xhigh"}) ||
		m.DefaultThinkingLevel != "medium" || !slices.Equal(m.Input, []string{"text", "image"}) {
		t.Fatalf("model: %+v", m)
	}
	if mini := p.Models[1]; mini.DefaultThinkingLevel != "low" || !slices.Equal(mini.Input, []string{"text"}) {
		t.Fatalf("a default the platform does not know falls back to a known level: %+v", mini)
	}
	if !r.HasModel(agentruntime.CodexProvider, "gpt-test") || r.SupportsImages(agentruntime.CodexProvider, "gpt-mini") {
		t.Fatal("catalog lookups")
	}
	if level, err := r.ResolveThinking(agentruntime.CodexProvider, "gpt-test", nil); err != nil || level != "medium" {
		t.Fatalf("default level: %q %v", level, err)
	}
	r.RuntimesChanged()
	if p, _ := r.Provider(agentruntime.CodexProvider); len(p.Models) != 2 {
		t.Fatal("a change of runtimes keeps the models Codex listed")
	}
}

// A model's speeds are the faster ones Codex lists that the platform knows, with Codex's words; the one it runs at with
// none chosen is the person's own setting when the model has it, else Standard. A model without any (every model of an
// older Codex) has neither.
func TestCodexServiceTiers(t *testing.T) {
	fast, ultra := ServiceTier{ID: "priority", Description: "2x speed"}, ServiceTier{ID: "ultrafast"}
	models := func(setting string) []Model {
		return CodexProvider([]CodexModel{
			{ID: "all", ServiceTiers: []ServiceTier{fast, ultra, {ID: "warp"}}, DefaultServiceTier: setting},
			{ID: "fast", ServiceTiers: []ServiceTier{fast}, DefaultServiceTier: setting},
			{ID: "none", ServiceTiers: []ServiceTier{{ID: "warp"}}, DefaultServiceTier: setting},
			{ID: "old", DefaultServiceTier: setting},
		}).Models
	}
	for setting, want := range map[string][]string{
		"": {"default", "default"}, "default": {"default", "default"}, "priority": {"priority", "priority"},
		"ultrafast": {"ultrafast", "default"}, "flex": {"default", "default"},
	} {
		m := models(setting)
		if m[0].DefaultServiceTier != want[0] || m[1].DefaultServiceTier != want[1] || m[2].DefaultServiceTier != "" || m[3].DefaultServiceTier != "" {
			t.Errorf("settings %q: %+v", setting, m)
		}
		if !slices.Equal(m[0].ServiceTiers, []ServiceTier{fast, ultra}) || !slices.Equal(m[1].ServiceTiers, []ServiceTier{fast}) || m[2].ServiceTiers != nil || m[3].ServiceTiers != nil {
			t.Errorf("speeds: %+v", m)
		}
	}

	c := New([]Provider{CodexProvider([]CodexModel{{ID: "all", ServiceTiers: []ServiceTier{fast, ultra}}, {ID: "fast", ServiceTiers: []ServiceTier{fast}}, {ID: "old"}})})
	for _, ok := range [][2]string{{"all", "default"}, {"all", "priority"}, {"all", "ultrafast"}, {"fast", "priority"}, {"old", "default"}} {
		if err := c.CheckServiceTier(agentruntime.CodexProvider, ok[0], ok[1]); err != nil {
			t.Errorf("%v: %v", ok, err)
		}
	}
	for model, want := range map[string]string{
		"fast": "Codex lists no speed ultrafast for fast; it has: default, priority.",
		"old":  "Codex lists no speed ultrafast for old; it has: default.",
		"gone": "Codex does not list gone right now; try again shortly or choose another model.",
	} {
		if err := c.CheckServiceTier(agentruntime.CodexProvider, model, "ultrafast"); err == nil || err.Error() != want {
			t.Errorf("%s: %v, want %s", model, err, want)
		}
	}
}
