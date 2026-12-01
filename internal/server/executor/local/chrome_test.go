package local

import (
	"encoding/json"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"

	"loop-now/internal/server/agentconfig"
	"loop-now/internal/server/executor"
	"loop-now/internal/server/executor/local/ccstream"
)

// Claude in Chrome: an Agent allowed to use Chrome starts Claude Code with --chrome, whether it runs with Loop Now's
// limits or the person's own configuration. The browser tools come from an MCP server the flag adds, so the --tools list
// and --strict-mcp-config stay as they are. Any other Agent starts with --no-chrome, so the person's own Claude Code
// settings never turn the browser on behind the switch.
func TestClaudeChromeFlags(t *testing.T) {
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
			h := newClaudeHarness(t, nil)
			id := h.claudeAgent(func(s *agentconfig.Snapshot) { s.ChromeAccess, s.UseLocalConfig = c.chrome, c.own })
			if res, _ := h.exec(id, "hello"); res.Outcome != executor.OutcomeCompleted {
				t.Fatalf("turn: %+v", res)
			}
			args := h.launches()[0]
			if hasFlag(args, "--chrome") != c.chrome || hasFlag(args, "--no-chrome") == c.chrome {
				t.Fatalf("chrome %v: %v", c.chrome, args)
			}
			if !c.own && (!hasFlag(args, "--strict-mcp-config") || argValue(args, "--tools") != strings.Join(ClaudeCodeTools, ",")) {
				t.Fatalf("Loop Now's limits stay: %v", args)
			}
			if c.own && hasFlag(args, "--tools") {
				t.Fatalf("the person's own configuration keeps every tool: %v", args)
			}
		})
	}
}

// A task step keeps the Chrome access its Agent had when the task started (the snapshot carries it), with or without a
// workspace.
func TestClaudeChromeInTaskStep(t *testing.T) {
	h := newClaudeHarness(t, nil)
	id := h.claudeAgent(func(s *agentconfig.Snapshot) {
		s.ChromeAccess = true
		s.TaskID, s.ConfigurationAgentID = uuid.New(), uuid.New()
	})
	if res, _ := h.exec(id, "hello"); res.Outcome != executor.OutcomeCompleted {
		t.Fatalf("turn: %+v", res)
	}
	if args := h.launches()[0]; !hasFlag(args, "--chrome") || hasFlag(args, "--no-chrome") {
		t.Fatalf("the step uses Chrome: %v", args)
	}
}

// A browser action is asked about as a tool, titled with Chrome and what it does on which site (from Claude Code's own
// description of the request); navigation names the address it opens. The details are the call's input.
func TestClaudeChromeToolRequest(t *testing.T) {
	for _, c := range []struct {
		tool, display, description, input, title string
	}{
		{"mcp__claude-in-chrome__navigate", "Navigate", "Allow Claude in Chrome to navigate on 127.0.0.1:5210?",
			`{"url":"http://127.0.0.1:5210/","tabId":7}`, "Chrome: open http://127.0.0.1:5210/"},
		{"mcp__claude-in-chrome__computer", "Computer", "Allow Claude in Chrome to click on 127.0.0.1:5210?",
			`{"action":"left_click","ref":"ref_4","tabId":7}`, "Chrome: click on 127.0.0.1:5210"},
		{"mcp__claude-in-chrome__tabs_context_mcp", "Tabs Context Mcp", "Allow Claude in Chrome to create a browser window and read your tabs?",
			`{"createIfEmpty":true}`, "Chrome: create a browser window and read your tabs"},
		{"mcp__claude-in-chrome__get_page_text", "Get Page Text", "", `{"tabId":7}`, "Chrome: Get Page Text"},
	} {
		kind, title, detail := claudeToolRequest(ccstream.ToolPermission{ToolName: c.tool, DisplayName: c.display, Description: c.description,
			Input: json.RawMessage(c.input)})
		if kind != executor.PermissionTool || title != c.title {
			t.Errorf("%s: %s %q, want %q", c.tool, kind, title, c.title)
		}
		if detail != executor.PrettyJSON(json.RawMessage(c.input)) {
			t.Errorf("%s: detail %q", c.tool, detail)
		}
	}
}

// In Full access Claude Code asks no one, but it still asks about browser actions. So an Agent in Full access with
// Chrome starts with its prompts coming to Loop Now, which answers them itself without asking the person: a Claude in
// Chrome action is allowed, anything else refused as Full access always refuses what would need asking. Without Chrome,
// Full access stays as it was.
func TestClaudeFullAccessWithChrome(t *testing.T) {
	asker := newFakeAsker()
	h := newClaudeHarness(t, withAsker(asker))
	id := h.claudeAgent(func(s *agentconfig.Snapshot) { s.PermissionMode, s.ChromeAccess = "full", true })
	if res, _ := h.exec(id, "fake:askchrome http://127.0.0.1:5210/"); res.Text != "allowed" {
		t.Fatalf("a browser action in Full access: %+v", res)
	}
	if res, _ := h.exec(id, "fake:ask rm -rf build"); !strings.HasPrefix(res.Text, "denied: ") || res.Text == "denied: " {
		t.Fatalf("anything else is refused with a reason: %+v", res)
	}
	args := h.launches()[0]
	if argValue(args, "--permission-mode") != "bypassPermissions" || argValue(args, "--permission-prompts") != "host" ||
		argValue(args, "--permission-prompt-tool") != "stdio" || !hasFlag(args, "--chrome") {
		t.Fatalf("Full access with Chrome: %v", args)
	}
	asker.mu.Lock()
	asked := len(asker.asked)
	asker.mu.Unlock()
	if asked != 0 {
		t.Fatalf("the person is never asked in Full access: %d requests", asked)
	}

	plain := h.claudeAgent(func(s *agentconfig.Snapshot) { s.PermissionMode = "full" })
	if res, _ := h.exec(plain, "fake:askchrome http://127.0.0.1:5210/"); res.Text != "sandbox-denied" {
		t.Fatalf("Full access without Chrome asks nothing: %+v", res)
	}
	launches := h.launches()
	if args := launches[len(launches)-1]; argValue(args, "--permission-prompts") != "none" || hasFlag(args, "--permission-prompt-tool") || !hasFlag(args, "--no-chrome") {
		t.Fatalf("Full access without Chrome: %v", args)
	}
}

// In the other modes a browser action is asked about like any tool.
func TestClaudeSupervisedChromeAsks(t *testing.T) {
	asker := newFakeAsker()
	asker.set(executor.PermissionAnswer{Approved: true}, false)
	h := newClaudeHarness(t, withAsker(asker))
	id := h.claudeAgent(func(s *agentconfig.Snapshot) { s.PermissionMode, s.ChromeAccess = "supervised", true })
	if res, _ := h.exec(id, "fake:askchrome http://127.0.0.1:5210/"); res.Text != "allowed" {
		t.Fatalf("approved: %+v", res)
	}
	select {
	case q := <-asker.asking:
		if q.Kind != executor.PermissionTool || q.Title != "Chrome: open http://127.0.0.1:5210/" {
			t.Fatalf("request: %+v", q)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("nothing was asked")
	}
}
