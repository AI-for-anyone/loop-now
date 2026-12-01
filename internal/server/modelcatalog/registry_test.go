package modelcatalog

import (
	"errors"
	"slices"
	"strings"
	"testing"
	"time"

	"loop-now/internal/server/agentruntime"
)

func modelIDs(r *Registry, provider string) []string {
	p, ok := r.Provider(provider)
	if !ok {
		return nil
	}
	var ids []string
	for _, m := range p.Models {
		ids = append(ids, m.ID)
	}
	return ids
}

// clockRegistry is a registry whose clock the test moves.
func clockRegistry() (*Registry, *time.Time) {
	r := NewRegistry(New("1.4.0", nil, nil))
	now := time.Date(2026, 12, 1, 3, 43, 0, 0, time.UTC)
	r.now = func() time.Time { return now }
	return r, &now
}

func codexList(models ...CodexModel) []Provider { return []Provider{CodexProvider(models)} }

// A list that leaves out a model the CLI listed before keeps the model, in its place and with its thinking levels, so
// an Agent set to it resolves its saved level and runs; the change names the model that went. Listing it again brings
// the CLI's own entry back and names it as back.
func TestRegistryKeepsModelsAListLeavesOut(t *testing.T) {
	r, now := clockRegistry()
	astra := CodexModel{ID: "gpt-6.2-astra", Name: "GPT 6.2 Astra", Efforts: []string{"low", "medium", "high", "xhigh"}, DefaultEffort: "medium", Images: true}
	change := r.SetLocalProviders(agentruntime.Codex, codexList(
		CodexModel{ID: "gpt-6.1", Efforts: []string{"low"}}, astra, CodexModel{ID: "gpt-6.1-mini", Efforts: []string{"low"}}))
	if len(change.Gone)+len(change.Back)+len(change.Forgotten) != 0 {
		t.Fatalf("the first list changes nothing: %+v", change)
	}

	*now = now.Add(3 * time.Minute)
	change = r.SetLocalProviders(agentruntime.Codex, codexList(CodexModel{ID: "gpt-6.1", Efforts: []string{"low"}}, CodexModel{ID: "gpt-6.1-mini", Efforts: []string{"low"}}))
	if !slices.Equal(change.Gone, []string{"gpt-6.2-astra"}) || len(change.Back)+len(change.Forgotten) != 0 {
		t.Fatalf("change: %+v", change)
	}
	if got := modelIDs(r, agentruntime.CodexProvider); !slices.Equal(got, []string{"gpt-6.1", "gpt-6.2-astra", "gpt-6.1-mini"}) {
		t.Fatalf("the kept model stays in its place: %v", got)
	}
	high := "xhigh"
	if level, err := r.ResolveThinking(agentruntime.CodexProvider, "gpt-6.2-astra", &high); err != nil || level != "xhigh" {
		t.Fatalf("the saved level of a kept model: %q %v", level, err)
	}
	if level, err := r.ResolveThinking(agentruntime.CodexProvider, "gpt-6.2-astra", nil); err != nil || level != "medium" {
		t.Fatalf("the default level of a kept model: %q %v", level, err)
	}
	if !r.SupportsImages(agentruntime.CodexProvider, "gpt-6.2-astra") || !r.HasModel(agentruntime.CodexProvider, "gpt-6.2-astra") {
		t.Fatal("a kept model is the one listed before")
	}

	*now = now.Add(time.Minute)
	if change = r.SetLocalProviders(agentruntime.Codex, codexList(CodexModel{ID: "gpt-6.1", Efforts: []string{"low"}})); !slices.Equal(change.Gone, []string{"gpt-6.1-mini"}) {
		t.Fatalf("a model already kept is not named again: %+v", change)
	}
	if got := modelIDs(r, agentruntime.CodexProvider); !slices.Equal(got, []string{"gpt-6.1", "gpt-6.2-astra", "gpt-6.1-mini"}) {
		t.Fatalf("kept models keep their order: %v", got)
	}

	astra.Efforts = []string{"low", "medium"}
	change = r.SetLocalProviders(agentruntime.Codex, codexList(astra, CodexModel{ID: "gpt-6.1", Efforts: []string{"low"}}, CodexModel{ID: "gpt-6.1-mini", Efforts: []string{"low"}}))
	if !slices.Equal(change.Back, []string{"gpt-6.1-mini", "gpt-6.2-astra"}) || len(change.Gone)+len(change.Forgotten) != 0 {
		t.Fatalf("change: %+v", change)
	}
	if got := modelIDs(r, agentruntime.CodexProvider); !slices.Equal(got, []string{"gpt-6.2-astra", "gpt-6.1", "gpt-6.1-mini"}) {
		t.Fatalf("listed again, the CLI's order: %v", got)
	}
	var notListed *NotListedError
	if _, err := r.ResolveThinking(agentruntime.CodexProvider, "gpt-6.2-astra", &high); !errors.As(err, &notListed) || notListed.Level != "xhigh" {
		t.Fatalf("listed again, the CLI's own levels count: %v", err)
	}
	*now = now.Add(48 * time.Hour)
	if change = r.SetLocalProviders(agentruntime.Codex, codexList(CodexModel{ID: "gpt-6.1", Efforts: []string{"low"}})); len(change.Forgotten) != 0 {
		t.Fatalf("a model back in the list starts over when it goes again: %+v", change)
	}
}

// A model left out for KeepUnlisted is dropped at the next list, unless an Agent is set to it; the change names it.
func TestRegistryForgetsModelsLeftOutLong(t *testing.T) {
	r, now := clockRegistry()
	inUse := map[string]bool{"gpt-used": true}
	var asked []string
	r.KeepModelsInUse(func(provider, model string) bool {
		asked = append(asked, provider+"/"+model)
		return inUse[model]
	})
	r.SetLocalProviders(agentruntime.Codex, codexList(CodexModel{ID: "gpt-a"}, CodexModel{ID: "gpt-used"}, CodexModel{ID: "gpt-old"}))
	r.SetLocalProviders(agentruntime.Codex, codexList(CodexModel{ID: "gpt-a"}))
	*now = now.Add(KeepUnlisted - time.Minute)
	if change := r.SetLocalProviders(agentruntime.Codex, codexList(CodexModel{ID: "gpt-a"})); len(change.Forgotten) != 0 || len(asked) != 0 {
		t.Fatalf("kept before the time is up: %+v %v", change, asked)
	}
	*now = now.Add(time.Minute)
	change := r.SetLocalProviders(agentruntime.Codex, codexList(CodexModel{ID: "gpt-a"}))
	if !slices.Equal(change.Forgotten, []string{"gpt-old"}) || len(change.Gone) != 0 {
		t.Fatalf("change: %+v", change)
	}
	if !slices.Equal(asked, []string{"codex-cli/gpt-used", "codex-cli/gpt-old"}) {
		t.Fatalf("asked whether an Agent is set to: %v", asked)
	}
	if got := modelIDs(r, agentruntime.CodexProvider); !slices.Equal(got, []string{"gpt-a", "gpt-used"}) {
		t.Fatalf("a model an Agent is set to stays: %v", got)
	}
	inUse["gpt-used"] = false
	if change = r.SetLocalProviders(agentruntime.Codex, codexList(CodexModel{ID: "gpt-a"})); !slices.Equal(change.Forgotten, []string{"gpt-used"}) {
		t.Fatalf("no Agent set to it any more: %+v", change)
	}
	var notListed *NotListedError
	if _, err := r.ResolveThinking(agentruntime.CodexProvider, "gpt-used", nil); !errors.As(err, &notListed) {
		t.Fatalf("a forgotten model: %v", err)
	}
}

// Kept models survive a new Pi catalog and a change of runtimes, and are kept per runtime.
func TestRegistryKeepsModelsAcrossCatalogChanges(t *testing.T) {
	r, _ := clockRegistry()
	agy := func(ids ...string) []Provider {
		var models []LocalModel
		for _, id := range ids {
			models = append(models, LocalModel{ID: id, Efforts: []string{"low", "high"}, LevelIDs: true})
		}
		return []Provider{AntigravityProvider(models)}
	}
	r.SetLocalProviders(agentruntime.Antigravity, agy("gemini-4-hydrogen", "gemini-4-neon"))
	r.SetLocalProviders(agentruntime.Codex, codexList(CodexModel{ID: "gpt-a"}))
	r.SetLocalProviders(agentruntime.Antigravity, agy("gemini-4-hydrogen"))
	r.SetLocalProviders(agentruntime.Codex, codexList(CodexModel{ID: "gpt-b"}))
	r.Replace(New("1.4.0", nil, nil))
	r.RuntimesChanged()
	if got := modelIDs(r, agentruntime.AntigravityProvider); !slices.Equal(got, []string{"gemini-4-hydrogen", "gemini-4-neon"}) {
		t.Fatalf("Antigravity: %v", got)
	}
	if got := modelIDs(r, agentruntime.CodexProvider); !slices.Equal(got, []string{"gpt-a", "gpt-b"}) {
		t.Fatalf("Codex: %v", got)
	}
	high := "high"
	if level, err := r.ResolveThinking(agentruntime.AntigravityProvider, "gemini-4-neon", &high); err != nil || level != "high" {
		t.Fatalf("a kept Antigravity model runs at its saved level: %q %v", level, err)
	}
	if got := modelIDs(r, agentruntime.ClaudeCodeProvider); len(got) == 0 {
		t.Fatal("Claude Code's fixed list is untouched")
	}
}

// A model the catalog does not have, or a thinking level it lacks, is a NotListedError that names the runtime and the
// model: the local CLI's own model id, or the provider and the model for Pi.
func TestResolveThinkingNotListed(t *testing.T) {
	r, _ := clockRegistry()
	r.SetLocalProviders(agentruntime.Antigravity, []Provider{AntigravityProvider([]LocalModel{{ID: "gemini-4-hydrogen", Efforts: []string{"high"}}})})
	cases := []struct {
		provider, model string
		level           *string
		want            NotListedError
		text            string
	}{
		{agentruntime.AntigravityProvider, "gemini-4-neon", nil, NotListedError{Provider: agentruntime.AntigravityProvider, ModelID: "gemini-4-neon"},
			"Antigravity does not list gemini-4-neon right now; try again shortly or choose another model."},
		{agentruntime.AntigravityProvider, "gemini-4-hydrogen", new("low"), NotListedError{Provider: agentruntime.AntigravityProvider, ModelID: "gemini-4-hydrogen", Level: "low"},
			"Antigravity does not list thinking level low for gemini-4-hydrogen right now; try again shortly or choose another level."},
		{agentruntime.CodexProvider, "gpt-6.2-astra", nil, NotListedError{Provider: agentruntime.CodexProvider, ModelID: "gpt-6.2-astra"},
			"Codex does not list gpt-6.2-astra right now; try again shortly or choose another model."},
		{"anthropic", "claude-gone", nil, NotListedError{Provider: "anthropic", ModelID: "claude-gone"},
			"Pi does not list anthropic/claude-gone right now; try again shortly or choose another model."},
	}
	for _, c := range cases {
		_, err := r.ResolveThinking(c.provider, c.model, c.level)
		var got *NotListedError
		if !errors.As(err, &got) || *got != c.want || err.Error() != c.text {
			t.Errorf("%s/%s: %#v %v", c.provider, c.model, got, err)
		}
	}
	if _, err := (*Catalog)(nil).ResolveThinking("anthropic", "x", nil); err == nil || strings.Contains(err.Error(), "does not list") {
		t.Fatalf("no catalog is not a model left out: %v", err)
	}
}
