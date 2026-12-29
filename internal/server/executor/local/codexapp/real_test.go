package codexapp_test

import (
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"

	"loop-now/internal/server/executor/local/codexapp"
)

// TestRealAppServer checks the protocol assumptions against the Codex installed on this computer, without a
// conversation and without the user's login: a temporary Codex home, initialize, a thread start (prompts off, full
// access, which is refused in the granular form without the experimental API), its service tier with and without one in
// the settings, reading the thread's goal and setting its model, effort and tier, which do not save it (clearing or setting the goal does), and a thread that was never saved is
// not found. It runs only when LOOP_NOW_TEST_CODEX_BIN names the codex executable (CI skips it).
func TestRealAppServer(t *testing.T) {
	bin := os.Getenv("LOOP_NOW_TEST_CODEX_BIN")
	if bin == "" {
		t.Skip("LOOP_NOW_TEST_CODEX_BIN is not set")
	}
	home, _ := filepath.EvalSymlinks(t.TempDir())
	work, _ := filepath.EvalSymlinks(t.TempDir())
	if err := os.WriteFile(work+"/AGENTS.md", []byte("# Probe\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	settings := home + "/config.toml"
	if err := os.WriteFile(settings, []byte("service_tier = \"fast\"\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	cmd := exec.Command(bin, "app-server")
	cmd.Env = append(os.Environ(), "CODEX_HOME="+home)
	cmd.Dir = work
	c, err := codexapp.Start(cmd, codexapp.Options{})
	if err != nil {
		t.Fatal(err)
	}
	defer func() { c.CloseStdin(); <-c.Done() }()
	init, err := c.Initialize(ctx(t), "loop-now-test", "0.0.0")
	if err != nil || init.CodexHome != home {
		t.Fatalf("initialize: %+v %v", init, err)
	}
	thread, err := c.StartThread(ctx(t), codexapp.ThreadOptions{Cwd: work, DeveloperInstructions: "probe",
		Config: map[string]any{"mcp_servers.probe": map[string]any{"command": "/nonexistent/probe-mcp"}}})
	if err != nil || thread == "" {
		t.Fatalf("thread/start: %q %v", thread, err)
	}
	// The service tier: the settings', read anew each time, for a thread that names none; default for null or default.
	if tier, err := c.ConfigServiceTier(ctx(t), work); err != nil || tier != "priority" || c.ServiceTier() != "priority" {
		t.Fatalf("the settings' service tier: %q %v, the thread's %q", tier, err, c.ServiceTier())
	}
	if err := os.WriteFile(settings, nil, 0o600); err != nil {
		t.Fatal(err)
	}
	if tier, err := c.ConfigServiceTier(ctx(t), work); err != nil || tier != "" {
		t.Fatalf("settings without a service tier: %q %v", tier, err)
	}
	if thread, err = c.StartThread(ctx(t), codexapp.ThreadOptions{Cwd: work, ServiceTier: "default"}); err != nil || c.ServiceTier() != "default" {
		t.Fatalf("a thread at Standard: %q %v", c.ServiceTier(), err)
	}
	if err := c.SetSkillRoots(ctx(t), []string{work}); err != nil {
		t.Fatal(err)
	}
	if err := c.UpdateSettings(ctx(t), thread, "gpt-test", "low", "default"); err != nil {
		t.Fatalf("thread/settings/update: %v", err)
	}
	if g, err := c.GetGoal(ctx(t), thread); g != nil || err != nil {
		t.Fatalf("no goal yet: %+v %v", g, err)
	}
	if err := c.ResumeThread(ctx(t), thread, codexapp.ThreadOptions{Cwd: work}); err == nil {
		t.Log("resuming the loaded thread succeeded")
	}
	other := exec.Command(bin, "app-server")
	other.Env = cmd.Env
	c2, err := codexapp.Start(other, codexapp.Options{})
	if err != nil {
		t.Fatal(err)
	}
	defer func() { c2.CloseStdin(); <-c2.Done() }()
	if _, err := c2.Initialize(ctx(t), "loop-now-test", "0.0.0"); err != nil {
		t.Fatal(err)
	}
	if err := c2.ResumeThread(ctx(t), thread, codexapp.ThreadOptions{Cwd: work}); !codexapp.IsThreadNotFound(err) {
		t.Fatalf("a thread without turns is not saved: %v", err)
	}
	if err := c2.Archive(ctx(t), thread); !codexapp.IsThreadNotFound(err) {
		t.Fatalf("archiving a thread that was never saved: %v", err)
	}
	// Clearing or setting a goal saves the thread, even when there is none to clear or Codex refuses it.
	if cleared, err := c.ClearGoal(ctx(t), thread); cleared || err != nil {
		t.Fatalf("clearing no goal: %v %v", cleared, err)
	}
	var rpc *codexapp.RPCError
	if _, err := c.PauseGoal(ctx(t), thread, ""); !errors.As(err, &rpc) || !strings.Contains(rpc.Message, "no goal exists") {
		t.Fatalf("pausing no goal: %v", err)
	}
}
