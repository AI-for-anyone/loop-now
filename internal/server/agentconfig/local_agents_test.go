package agentconfig_test

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"testing"
	"time"

	"github.com/google/uuid"

	"loop-now/internal/server/agentconfig"
	"loop-now/internal/server/apperr"
	"loop-now/internal/server/modelcatalog"
	"loop-now/internal/server/store"
)

// localAgentsEnv has Pi's anthropic provider, Claude Code and Codex in the catalog.
func localAgentsEnv(t *testing.T) *env {
	t.Helper()
	e := newEnv(t)
	e.svc.Models = modelcatalog.New([]modelcatalog.Provider{
		{ID: "anthropic", Models: []modelcatalog.Model{{ID: "claude-x", Name: "Claude X"}}},
		modelcatalog.ClaudeCodeProvider(nil),
		modelcatalog.CodexProvider([]modelcatalog.CodexModel{{ID: "gpt-6", Name: "GPT-6"}}),
	})
	return e
}

func strPtr(s string) *string { return &s }

func boolPtr(b bool) *bool { return &b }

func fieldOf(t *testing.T, err error) string {
	t.Helper()
	var ae *apperr.Error
	if !errors.As(err, &ae) || ae.Code != apperr.CodeValidationFailed || len(ae.Fields) == 0 {
		t.Fatalf("want a validation error, got %v", err)
	}
	return ae.Fields[0].Field
}

// Pi works in a folder the person picks and in every permission mode, as the other runtimes do: an Agent can be created
// on Pi with a working folder and a mode, and keeps both when it moves to Pi or back.
func TestPiTakesAWorkingFolderAndEveryMode(t *testing.T) {
	e := localAgentsEnv(t)
	ctx := context.Background()
	dir := t.TempDir()
	pi, err := e.svc.CreateAgentWithSettings(ctx, e.scope, "pi-folder", "anthropic", "claude-x", "", nil, nil,
		agentconfig.AgentSettings{WorkingDirectory: &dir})
	if err != nil || pi.WorkingDirectory == nil || *pi.WorkingDirectory != dir || pi.PermissionMode != "full" {
		t.Fatalf("Pi with a working folder: %+v %v", pi, err)
	}
	for _, mode := range []string{"supervised", "accept_edits", "auto"} {
		a, err := e.svc.CreateAgentWithSettings(ctx, e.scope, "pi-"+mode, "anthropic", "claude-x", "", nil, nil,
			agentconfig.AgentSettings{PermissionMode: strPtr(mode)})
		if err != nil || a.PermissionMode != mode {
			t.Fatalf("Pi in %s: %+v %v", mode, a, err)
		}
	}
	a, err := e.svc.CreateAgentWithSettings(ctx, e.scope, "claude-folder", "claude-code", "opus", "", nil, nil,
		agentconfig.AgentSettings{WorkingDirectory: &dir, UseLocalConfig: boolPtr(true)})
	if err != nil || a.WorkingDirectory == nil || *a.WorkingDirectory != dir || !a.UseLocalConfig || a.PermissionMode != "full" {
		t.Fatalf("Claude Code with a working folder: %+v %v", a, err)
	}
	moved, err := e.svc.UpdateAgent(ctx, a.ID, agentconfig.AgentPatch{Provider: strPtr("anthropic"), ModelID: strPtr("claude-x")})
	if err != nil || moved.WorkingDirectory == nil || *moved.WorkingDirectory != dir || moved.ModelProvider != "anthropic" {
		t.Fatalf("moving to Pi keeps the working folder: %+v %v", moved, err)
	}
	other := t.TempDir()
	changed, err := e.svc.UpdateAgent(ctx, a.ID, agentconfig.AgentPatch{WorkingDirectory: &other, WorkingDirectorySet: true})
	if err != nil || changed.WorkingDirectory == nil || *changed.WorkingDirectory != other {
		t.Fatalf("another working folder on Pi: %+v %v", changed, err)
	}
	if s, err := e.svc.UpdateAgent(ctx, a.ID, agentconfig.AgentPatch{PermissionMode: strPtr("auto")}); err != nil || s.PermissionMode != "auto" {
		t.Fatalf("Auto on Pi: %+v %v", s, err)
	}
	back, err := e.svc.UpdateAgent(ctx, a.ID, agentconfig.AgentPatch{Provider: strPtr("claude-code"), ModelID: strPtr("opus")})
	if err != nil || back.PermissionMode != "auto" {
		t.Fatalf("back to Claude Code with its mode: %+v %v", back, err)
	}
	again, err := e.svc.UpdateAgent(ctx, a.ID, agentconfig.AgentPatch{Provider: strPtr("anthropic"), ModelID: strPtr("claude-x")})
	if err != nil || again.PermissionMode != "auto" || again.ModelProvider != "anthropic" {
		t.Fatalf("an Agent in Auto moves to Pi: %+v %v", again, err)
	}
	cleared, err := e.svc.UpdateAgent(ctx, a.ID, agentconfig.AgentPatch{WorkingDirectorySet: true})
	if err != nil || cleared.WorkingDirectory != nil {
		t.Fatalf("clearing the folder on Pi: %+v %v", cleared, err)
	}
	plain := e.agent(t)
	if plain.WorkingDirectory != nil || plain.UseLocalConfig || plain.PermissionMode != "full" {
		t.Fatalf("defaults change nothing: %+v", plain)
	}
}

// A working folder must be an existing folder, given as an absolute path; changing it changes the Agent's config
// version (its CLI restarts there with the next message).
func TestWorkingDirectoryChecks(t *testing.T) {
	e := localAgentsEnv(t)
	ctx := context.Background()
	file := filepath.Join(t.TempDir(), "file")
	if err := os.WriteFile(file, nil, 0o600); err != nil {
		t.Fatal(err)
	}
	for _, bad := range []string{"relative/dir", "/does/not/exist", file} {
		if _, err := e.svc.CreateAgentWithSettings(ctx, e.scope, "bad-"+uuid.NewString()[:6], "claude-code", "opus", "", nil, nil,
			agentconfig.AgentSettings{WorkingDirectory: &bad}); fieldOf(t, err) != "workingDirectory" {
			t.Fatalf("%s: %v", bad, err)
		}
	}
	a, err := e.svc.CreateAgent(ctx, e.scope, "c", "claude-code", "opus", "")
	if err != nil {
		t.Fatal(err)
	}
	dir := t.TempDir()
	b, err := e.svc.UpdateAgent(ctx, a.ID, agentconfig.AgentPatch{WorkingDirectory: &dir, WorkingDirectorySet: true, UseLocalConfig: boolPtr(true)})
	if err != nil || b.ConfigVersion != a.ConfigVersion+1 || *b.WorkingDirectory != dir || !b.UseLocalConfig {
		t.Fatalf("update: %+v %v", b, err)
	}
	if c, err := e.svc.UpdateAgent(ctx, a.ID, agentconfig.AgentPatch{WorkingDirectory: &dir, WorkingDirectorySet: true}); err != nil || c.ConfigVersion != b.ConfigVersion {
		t.Fatalf("the same folder again changes nothing: %+v %v", c, err)
	}
}

// An imported Agent's first turn continues the copy taken at import, on the runtime of the conversation; once it has a
// session of its own, or on another runtime, it does not. The snapshot carries its folder and own configuration.
func TestImportedFirstTurnSnapshot(t *testing.T) {
	e := localAgentsEnv(t)
	ctx := context.Background()
	dir := t.TempDir()
	capture := filepath.Join(t.TempDir(), "imported-session.jsonl")
	a, err := e.st.CreateImportedAgent(ctx, store.NewImportedAgent{ID: uuid.Must(uuid.NewV7()), ProjectID: e.scope.ProjectID, Name: "imported",
		Provider: "claude-code", ModelID: "opus", WorkingDirectory: dir,
		From: store.ImportedFrom{CLI: "claude", SessionID: "s1", Path: "/orig.jsonl", ImportedAt: time.Now(), Capture: capture}})
	if err != nil {
		t.Fatal(err)
	}
	snap, err := e.svc.ExecutionSnapshot(ctx, a.ID)
	if err != nil || snap.ForkSessionFile != capture || snap.WorkingDirectory != dir || !snap.UseLocalConfig {
		t.Fatalf("first turn: %+v %v", snap, err)
	}
	switchModel(t, e, a, "codex-cli", "gpt-6")
	if snap, _ := e.svc.ExecutionSnapshot(ctx, a.ID); snap.ForkSessionFile != "" {
		t.Fatalf("a Claude Code copy is not forked by Codex: %q", snap.ForkSessionFile)
	}
	switchModel(t, e, a, "claude-code", "opus")
	if err := e.st.RecordSessionFile(ctx, a.ID, filepath.Join(t.TempDir(), "own.jsonl")); err != nil {
		t.Fatal(err)
	}
	if snap, _ := e.svc.ExecutionSnapshot(ctx, a.ID); snap.ForkSessionFile != "" {
		t.Fatalf("with a session of its own the copy is not forked again: %q", snap.ForkSessionFile)
	}
}

// With the person's own configuration an Agent uses this computer's logins and PATH, whatever the local-mode switches
// say, and none of the accounts Loop Now keeps for it.
func TestLocalConfigUsesOwnLogins(t *testing.T) {
	e := localAgentsEnv(t)
	ctx := context.Background()
	a, err := e.svc.CreateAgent(ctx, store.PlatformScope(), "c", "claude-code", "opus", "")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := e.svc.AddCLI(ctx, a.ID, "gh"); err != nil {
		t.Fatal(err)
	}
	if _, err := e.svc.PutCLICredential(ctx, a.ID, "gh", map[string]string{"token": "synthetic-gh"}); err != nil {
		t.Fatal(err)
	}
	snap, err := e.svc.ExecutionSnapshot(ctx, a.ID)
	if err != nil || snap.CLIPayloads["gh"].Env["GH_TOKEN"] != "synthetic-gh" || snap.Local.Logins || snap.Local.UserPath {
		t.Fatalf("today's Agent: %+v %v", snap.Local, err)
	}
	if _, err := e.svc.UpdateAgent(ctx, a.ID, agentconfig.AgentPatch{UseLocalConfig: boolPtr(true)}); err != nil {
		t.Fatal(err)
	}
	snap, err = e.svc.ExecutionSnapshot(ctx, a.ID)
	if err != nil || len(snap.CLIs) != 0 || len(snap.CLIPayloads) != 0 || !snap.Local.Logins || !snap.Local.UserPath {
		t.Fatalf("own configuration: CLIs %v payloads %v local %+v %v", snap.CLIs, snap.CLIPayloads, snap.Local, err)
	}
}

// The default mode applies where the runtime offers it, and Pi now offers every mode: an Agent created on Pi without a
// mode gets the default, as on the other runtimes.
func TestDefaultModeOnPi(t *testing.T) {
	e := localAgentsEnv(t)
	ctx := context.Background()
	for _, mode := range []string{"supervised", "auto", "full"} {
		e.svc.DefaultMode = func(context.Context) (string, error) { return mode, nil }
		a, err := e.svc.CreateAgent(ctx, e.scope, "pi-"+mode, "anthropic", "claude-x", "")
		if err != nil || a.PermissionMode != mode {
			t.Fatalf("Pi without a mode, default %s: %+v %v", mode, a, err)
		}
	}
}

func switchModel(t *testing.T, e *env, id store.Agent, provider, model string) {
	t.Helper()
	if _, err := e.svc.UpdateAgent(context.Background(), id.ID, agentconfig.AgentPatch{Provider: &provider, ModelID: &model}); err != nil {
		t.Fatalf("switch to %s: %v", provider, err)
	}
}
