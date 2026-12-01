package store_test

import (
	"testing"

	"loop-now/internal/server/content"
	"loop-now/internal/server/store"
)

// The restart version moves with every change that needs the runtime process restarted, and stays when only the
// model, the thinking level or the service tier changed (those a live process can switch to); the config version moves
// with all of them.
func TestRestartVersionLeavesModelChanges(t *testing.T) {
	e := newRecEnv(t)
	get := func() store.Agent {
		t.Helper()
		a, err := e.s.GetAgent(e.ctx, e.agent)
		if err != nil {
			t.Fatal(err)
		}
		return a
	}
	start := get()
	if start.RestartVersion != start.ConfigVersion {
		t.Fatalf("a new Agent starts with the restart version at its config version: %+v", start)
	}
	update := func(name string, p store.AgentPatch, restarts bool) {
		t.Helper()
		before := get()
		after, err := e.s.UpdateAgent(e.ctx, e.agent, p)
		if err != nil {
			t.Fatalf("%s: %v", name, err)
		}
		if after.ConfigVersion != before.ConfigVersion+1 {
			t.Errorf("%s: config version %d -> %d, want one more", name, before.ConfigVersion, after.ConfigVersion)
		}
		want := before.RestartVersion
		if restarts {
			want = after.ConfigVersion
		}
		if after.RestartVersion != want {
			t.Errorf("%s: restart version %d -> %d, want %d", name, before.RestartVersion, after.RestartVersion, want)
		}
	}
	model, high, priority := "claude-y", "high", "priority"
	update("model", store.AgentPatch{ModelID: &model}, false)
	update("thinking level", store.AgentPatch{ThinkingLevel: &high, ThinkingLevelSet: true}, false)
	update("model and thinking level", store.AgentPatch{ModelID: new("claude-z"), ThinkingLevel: new("low"), ThinkingLevelSet: true}, false)
	openai := "openai-codex"
	update("provider", store.AgentPatch{ModelProvider: &openai, ModelID: new("gpt-x")}, true)
	update("service tier", store.AgentPatch{ServiceTier: &priority, ServiceTierSet: true}, false)
	update("model and prompt", store.AgentPatch{ModelID: new("gpt-y"), Prompt: new("Be brief."), ExpectedPromptVersion: new(get().PromptVersion)}, true)
	update("permission mode", store.AgentPatch{PermissionMode: new(store.PermissionModeSupervised)}, true)
	update("local config", store.AgentPatch{UseLocalConfig: new(true)}, true)
	update("working directory", store.AgentPatch{WorkingDirectory: new(t.TempDir()), WorkingDirectorySet: true}, true)
	update("Chrome", store.AgentPatch{ChromeAccess: new(true)}, true)
	if renamed, err := e.s.UpdateAgent(e.ctx, e.agent, store.AgentPatch{Name: new("B")}); err != nil || renamed.RestartVersion != get().RestartVersion || renamed.ConfigVersion != get().ConfigVersion {
		t.Fatalf("a new name changes neither version: %+v %v", renamed, err)
	}

	// Every other config change (here a Skill) needs a restart.
	before := get()
	tmpl, err := e.s.CreateSkillTemplate(e.ctx, content.SkillMeta{Name: "pdf", Description: "d"}, []content.File{{Path: "SKILL.md", Data: []byte("x")}})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := e.s.AddAgentSkill(e.ctx, e.agent, tmpl.ID); err != nil {
		t.Fatal(err)
	}
	if after := get(); after.ConfigVersion != before.ConfigVersion+1 || after.RestartVersion != after.ConfigVersion {
		t.Fatalf("a Skill moves both versions: %+v -> %+v", before, after)
	}
}
