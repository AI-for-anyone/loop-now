package local

import (
	"encoding/json"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"

	"loop-now/internal/server/agentconfig"
	"loop-now/internal/server/executor"
)

// withLoopctl gives the harness a loopctl to run the browser MCP server.
func withLoopctl(dir string) func(o *Options) {
	return func(o *Options) { o.LoopctlBinDir = dir }
}

// claudeMCPConfig reads the --mcp-config Claude Code was started with.
func claudeMCPConfig(t *testing.T, args []string) map[string]struct {
	Type    string   `json:"type"`
	Command string   `json:"command"`
	Args    []string `json:"args"`
} {
	t.Helper()
	var cfg struct {
		MCPServers map[string]struct {
			Type    string   `json:"type"`
			Command string   `json:"command"`
			Args    []string `json:"args"`
		} `json:"mcpServers"`
	}
	if err := json.Unmarshal([]byte(argValue(args, "--mcp-config")), &cfg); err != nil {
		t.Fatalf("--mcp-config %q: %v", argValue(args, "--mcp-config"), err)
	}
	return cfg.MCPServers
}

// Loop Now's browser tools: an Agent allowed to use Chrome starts Claude Code with loopctl's browser MCP server, its
// tools let through without Claude Code's own prompt, whether it runs with Loop Now's limits or the person's own
// configuration. Anthropic's Claude in Chrome is always off (never --chrome), so the person's own Claude Code settings
// never add a second browser.
func TestClaudeBrowserFlags(t *testing.T) {
	bin := t.TempDir()
	for _, c := range []struct {
		name        string
		chrome, own bool
	}{
		{"off", false, false},
		{"off with own configuration", false, true},
		{"on", true, false},
		{"on with own configuration", true, true},
	} {
		t.Run(c.name, func(t *testing.T) {
			h := newClaudeHarness(t, withLoopctl(bin))
			id := h.claudeAgent(func(s *agentconfig.Snapshot) { s.ChromeAccess, s.UseLocalConfig = c.chrome, c.own })
			if res, _ := h.exec(id, "hello"); res.Outcome != executor.OutcomeCompleted {
				t.Fatalf("turn: %+v", res)
			}
			args := h.launches()[0]
			if hasFlag(args, "--chrome") || !hasFlag(args, "--no-chrome") {
				t.Fatalf("Claude in Chrome must stay off: %v", args)
			}
			if hasFlag(args, "--mcp-config") != c.chrome || hasFlag(args, "--allowedTools") != c.chrome {
				t.Fatalf("chrome %v: %v", c.chrome, args)
			}
			if c.chrome {
				srv, ok := claudeMCPConfig(t, args)["loop-now-browser"]
				if !ok || srv.Type != "stdio" || srv.Command != filepath.Join(bin, "loopctl") || strings.Join(srv.Args, " ") != "browser mcp" {
					t.Fatalf("browser MCP server: %+v", srv)
				}
				if argValue(args, "--allowedTools") != "mcp__loop-now-browser" {
					t.Fatalf("allowed tools: %v", args)
				}
			}
			if !c.own && (!hasFlag(args, "--strict-mcp-config") || argValue(args, "--tools") != strings.Join(ClaudeCodeTools, ",")) {
				t.Fatalf("Loop Now's limits stay: %v", args)
			}
			if c.own && (hasFlag(args, "--tools") || hasFlag(args, "--strict-mcp-config")) {
				t.Fatalf("the person's own configuration keeps every tool and MCP server: %v", args)
			}
		})
	}
}

// A task step keeps the Chrome access its Agent had when the task started (the snapshot carries it).
func TestClaudeChromeInTaskStep(t *testing.T) {
	h := newClaudeHarness(t, withLoopctl(t.TempDir()))
	id := h.claudeAgent(func(s *agentconfig.Snapshot) {
		s.ChromeAccess = true
		s.TaskID, s.ConfigurationAgentID = uuid.New(), uuid.New()
	})
	if res, _ := h.exec(id, "hello"); res.Outcome != executor.OutcomeCompleted {
		t.Fatalf("turn: %+v", res)
	}
	if args := h.launches()[0]; !hasFlag(args, "--mcp-config") {
		t.Fatalf("the step has the browser tools: %v", args)
	}
}

// Loop Now's server asks the person about browser actions itself, so when Claude Code still asks about one of the
// browser tools it is let through without a second card; anything else is asked as before.
func TestClaudeDoesNotAskAboutTheBrowserTools(t *testing.T) {
	asker := newFakeAsker()
	asker.set(executor.PermissionAnswer{Approved: false, Reason: "no"}, false)
	h := newClaudeHarness(t, func(o *Options) {
		withAsker(asker)(o)
		o.LoopctlBinDir = t.TempDir()
	})
	id := h.claudeAgent(func(s *agentconfig.Snapshot) { s.PermissionMode, s.ChromeAccess = "supervised", true })
	if res, _ := h.exec(id, "fake:askbrowser https://example.com/"); res.Text != "allowed" {
		t.Fatalf("a browser tool: %+v", res)
	}
	select {
	case q := <-asker.asking:
		t.Fatalf("asked about a browser tool: %+v", q)
	case <-time.After(200 * time.Millisecond):
	}
	if res, _ := h.exec(id, "fake:ask rm -rf build"); !strings.HasPrefix(res.Text, "denied: ") {
		t.Fatalf("a command is still asked: %+v", res)
	}
}

// Full access with Chrome is Full access as without: nothing asks (the browser tools are allowed by Claude Code's
// bypass mode, and the server asks nothing in full).
func TestClaudeFullAccessWithChromeAsksNothing(t *testing.T) {
	h := newClaudeHarness(t, withLoopctl(t.TempDir()))
	id := h.claudeAgent(func(s *agentconfig.Snapshot) { s.PermissionMode, s.ChromeAccess = "full", true })
	if res, _ := h.exec(id, "hello"); res.Outcome != executor.OutcomeCompleted {
		t.Fatalf("turn: %+v", res)
	}
	args := h.launches()[0]
	if argValue(args, "--permission-mode") != "bypassPermissions" || argValue(args, "--permission-prompts") != "none" ||
		hasFlag(args, "--permission-prompt-tool") || !hasFlag(args, "--mcp-config") {
		t.Fatalf("Full access with Chrome: %v", args)
	}
}

// A Codex Agent allowed to use Chrome gets the browser MCP server in its thread configuration: the Agent's identity is
// forwarded by variable name only, its calls run without Codex's own prompt, and a call may wait for the person.
func TestCodexBrowserMCPServer(t *testing.T) {
	bin := t.TempDir()
	h := newCodexHarness(t, withLoopctl(bin))
	read := func(id uuid.UUID) map[string]any {
		res, _ := h.exec(id, "fake:config")
		var cfg struct {
			Config map[string]any `json:"config"`
		}
		if err := json.Unmarshal([]byte(res.Text), &cfg); err != nil {
			t.Fatalf("%q: %v", res.Text, err)
		}
		return cfg.Config
	}
	on := h.codexAgent(func(s *agentconfig.Snapshot) { s.ChromeAccess, s.PermissionMode = true, "supervised" })
	srv, ok := read(on)["mcp_servers.loop-now-browser"].(map[string]any)
	if !ok {
		t.Fatalf("no browser MCP server: %v", read(on))
	}
	b, _ := json.Marshal(srv)
	want := `{"args":["browser","mcp"],"command":"` + filepath.ToSlash(filepath.Join(bin, "loopctl")) + `","default_tools_approval_mode":"approve","env_vars":["LOOPCTL_AGENT_URL","LOOPCTL_AGENT_TOKEN"],"startup_timeout_sec":30,"tool_timeout_sec":86400}`
	if strings.ReplaceAll(string(b), `\\`, "/") != want {
		t.Fatalf("browser MCP server:\n%s\nwant\n%s", b, want)
	}
	off := h.codexAgent(nil)
	if cfg := read(off); cfg["mcp_servers.loop-now-browser"] != nil {
		t.Fatalf("an Agent without Chrome has the browser: %v", cfg)
	}
}
