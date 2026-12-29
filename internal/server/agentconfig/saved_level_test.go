package agentconfig_test

import (
	"context"
	"testing"

	"loop-now/internal/server/agentconfig"
	"loop-now/internal/server/modelcatalog"
)

// An Agent on a name that follows the newest version goes on when that version lacks the level it was saved with: it
// runs at the closest one, keeps its saved level, and its other settings can still be changed. Choosing a level the
// version lacks is refused, and so is every level its own row lacks.
func TestSavedLevelTheNewestVersionLacks(t *testing.T) {
	e := localAgentsEnv(t)
	ctx := context.Background()
	a, err := e.svc.CreateAgentWithSettings(ctx, e.scope, "latest", "claude-code", "opus", "", strPtr("xhigh"), nil, agentconfig.AgentSettings{})
	if err != nil {
		t.Fatal(err)
	}
	e.svc.Models = modelcatalog.New([]modelcatalog.Provider{modelcatalog.ClaudeCodeProvider([]modelcatalog.ClaudeCodeModel{
		{ID: "opus", Resolved: "claude-opus-4-6", Name: "Opus 4.6", Efforts: []string{"low", "medium", "high", "max"}}})})
	snap, err := e.svc.ExecutionSnapshot(ctx, a.ID)
	if err != nil || snap.ThinkingLevel == nil || *snap.ThinkingLevel != "high" || snap.ModelID != "opus" {
		t.Fatalf("runs: %+v %v", snap.ThinkingLevel, err)
	}
	if a, err = e.svc.UpdateAgent(ctx, a.ID, agentconfig.AgentPatch{PermissionMode: strPtr("supervised")}); err != nil || a.PermissionMode != "supervised" || a.ThinkingLevel == nil || *a.ThinkingLevel != "xhigh" {
		t.Fatalf("another setting: %+v %v", a, err)
	}
	if _, err = e.svc.UpdateAgent(ctx, a.ID, agentconfig.AgentPatch{ThinkingLevelSet: true, ThinkingLevel: strPtr("xhigh")}); fieldOf(t, err) != "thinkingLevel" {
		t.Fatalf("choosing it again: %v", err)
	}
	if _, err = e.svc.UpdateAgent(ctx, a.ID, agentconfig.AgentPatch{Provider: strPtr("claude-code"), ModelID: strPtr("claude-opus-4-6")}); fieldOf(t, err) != "thinkingLevel" {
		t.Fatalf("moving to the version with it: %v", err)
	}
}
