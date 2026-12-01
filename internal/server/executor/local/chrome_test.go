package local

import (
	"encoding/json"
	"strings"
	"testing"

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
