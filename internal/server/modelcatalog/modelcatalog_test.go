package modelcatalog_test

import (
	"errors"
	"slices"
	"testing"
	"time"

	"loop-now/internal/server/agentruntime"
	"loop-now/internal/server/modelcatalog"
	"loop-now/internal/server/picli"
)

func piModels() []picli.Model {
	return []picli.Model{
		{Provider: "anthropic", ID: "claude-x", Name: "Claude X", Reasoning: true, ThinkingLevels: []string{"off", "low", "medium", "high"}, DefaultThinkingLevel: "medium", ContextWindow: 200000, MaxTokens: 64000, Input: []string{"text", "image"}},
		{Provider: "custom", ID: "local-1", Name: "Local 1", ThinkingLevels: []string{"off"}, DefaultThinkingLevel: "off", Input: []string{"text"}},
		{Provider: "anthropic", ID: "claude-y", Name: "Claude Y", ThinkingLevels: []string{"off"}, DefaultThinkingLevel: "off", Input: []string{"text"}},
	}
}

// Pi has no models until the Pi on this computer was asked; then its models are grouped by Pi's own providers, in
// Pi's order, with the thinking levels, context window and image input Pi gives.
func TestPiProviders(t *testing.T) {
	r := modelcatalog.NewRegistry(nil)
	for _, p := range r.Snapshot().Providers {
		if agentruntime.ForProvider(p.ID).ID == agentruntime.Pi {
			t.Fatalf("Pi has a provider before it was asked: %s", p.ID)
		}
	}
	r.SetLocalProviders(agentruntime.Pi, modelcatalog.PiProviders(piModels()))
	p, ok := r.Provider("anthropic")
	if !ok || p.Name != "" || len(p.Models) != 2 || p.Models[0].ID != "claude-x" || p.Models[1].ID != "claude-y" {
		t.Fatalf("anthropic: %+v %v", p, ok)
	}
	if level, err := r.ResolveThinking("anthropic", "claude-x", nil); err != nil || level != "medium" {
		t.Fatalf("default level: %q %v", level, err)
	}
	if !r.SupportsImages("anthropic", "claude-x") || r.SupportsImages("anthropic", "claude-y") {
		t.Fatal("image input comes from Pi")
	}
	if !r.HasModel("custom", "local-1") || agentruntime.ForProvider("custom").ID != agentruntime.Pi {
		t.Fatal("a custom provider of Pi is Pi's")
	}
	var notListed *modelcatalog.NotListedError
	if _, err := r.ResolveThinking("openai", "gpt-x", nil); err == nil || !errors.As(err, &notListed) {
		t.Fatalf("a provider Pi does not list is not listed: %v", err)
	} else if err.Error() != "Pi does not list openai/gpt-x right now; try again shortly or choose another model." {
		t.Fatalf("message: %s", err)
	}
}

// Pi's providers cannot take the id of another runtime's provider (a custom provider in Pi's models.json named so).
func TestPiProvidersCannotTakeReservedIDs(t *testing.T) {
	r := modelcatalog.NewRegistry(nil)
	r.SetLocalProviders(agentruntime.Pi, []modelcatalog.Provider{
		{ID: agentruntime.ClaudeCodeProvider, Models: []modelcatalog.Model{{ID: "custom", Name: "Custom"}}},
		{ID: agentruntime.CodexProvider, Models: []modelcatalog.Model{{ID: "custom", Name: "Custom"}}},
		{ID: "anthropic", Models: []modelcatalog.Model{{ID: "claude-x", Name: "Claude X"}}},
	})
	if r.HasModel(agentruntime.ClaudeCodeProvider, "custom") || r.HasModel(agentruntime.CodexProvider, "custom") {
		t.Fatal("Pi's provider took another runtime's id")
	}
	if !r.HasModel("anthropic", "claude-x") || !r.HasModel(agentruntime.ClaudeCodeProvider, "opus") {
		t.Fatal("the rest is published")
	}
}

// A provider Pi listed before and leaves out whole (logged out of it) is kept with its models, as a model a CLI leaves
// out is (see KeepUnlisted); once forgotten, the provider goes.
func TestPiProviderLeftOutIsKept(t *testing.T) {
	r := modelcatalog.NewRegistry(nil)
	r.SetLocalProviders(agentruntime.Pi, modelcatalog.PiProviders(piModels()))
	change := r.SetLocalProviders(agentruntime.Pi, modelcatalog.PiProviders(piModels()[:1]))
	if !slices.Equal(change.Gone, []string{"claude-y", "local-1"}) || !r.HasModel("custom", "local-1") || !r.HasModel("anthropic", "claude-y") {
		t.Fatalf("left out: %+v", change)
	}
	if _, err := r.ResolveThinking("custom", "local-1", nil); err != nil {
		t.Fatalf("a kept model still resolves: %v", err)
	}
	clock := time.Now().Add(modelcatalog.KeepUnlisted + time.Minute)
	r.SetClock(func() time.Time { return clock })
	change = r.SetLocalProviders(agentruntime.Pi, modelcatalog.PiProviders(piModels()[:1]))
	if !slices.Equal(change.Forgotten, []string{"claude-y", "local-1"}) {
		t.Fatalf("forgotten: %+v", change)
	}
	if _, ok := r.Provider("custom"); ok || r.HasModel("anthropic", "claude-y") {
		t.Fatal("a provider with no model left goes")
	}
}
