package local

import (
	"encoding/json"
	"path/filepath"
	"runtime"
	"strings"

	"github.com/google/uuid"

	"loop-now/internal/browsertools"
	"loop-now/internal/server/agentconfig"
	"loop-now/internal/server/browser"
)

// browserCommand is loopctl's browser MCP server (`loopctl browser mcp`), which a CLI starts for an Agent that may use
// Chrome; empty when there is no loopctl to run it (tests without one). It carries the Agent's identity in the
// LOOPCTL_AGENT_URL and LOOPCTL_AGENT_TOKEN of the CLI's environment.
func (e *Executor) browserCommand(snap agentconfig.Snapshot) string {
	if !chromeAccess(snap) || e.o.LoopctlBinDir == "" {
		return ""
	}
	name := "loopctl"
	if runtime.GOOS == "windows" {
		name += ".exe"
	}
	return filepath.Join(e.o.LoopctlBinDir, name)
}

// browserMCPArgs are the arguments of the browser MCP server's command.
var browserMCPArgs = []string{"browser", "mcp"}

// claudeBrowserTools starts the names Claude Code gives the browser tools (mcp__<server>__<tool>).
const claudeBrowserTools = "mcp__" + browsertools.ServerName + "__"

// claudeBrowserMCP is the --mcp-config of an Claude Code Agent that may use Chrome.
func claudeBrowserMCP(command string) string {
	b, _ := json.Marshal(map[string]any{"mcpServers": map[string]any{browsertools.ServerName: map[string]any{
		"type": "stdio", "command": command, "args": browserMCPArgs}}})
	return string(b)
}

// codexBrowserMCP is the thread configuration that gives Codex the browser MCP server: Codex passes only a fixed set of
// variables to MCP servers, so the Agent's identity is forwarded by name (env_vars; the token never goes into the
// configuration); its calls run without Codex's own prompt (the server asks the person), and a call may wait for that
// answer as long as it takes.
func codexBrowserMCP(command string) map[string]any {
	return map[string]any{"mcp_servers." + browsertools.ServerName: map[string]any{
		"command": command, "args": browserMCPArgs,
		"env_vars":                    []string{"LOOPCTL_AGENT_URL", "LOOPCTL_AGENT_TOKEN"},
		"default_tools_approval_mode": "approve",
		"startup_timeout_sec":         30,
		"tool_timeout_sec":            86400,
	}}
}

// isBrowserTool reports whether a tool Claude Code asks about is one of Loop Now's browser tools.
func isBrowserTool(name string) bool { return strings.HasPrefix(name, claudeBrowserTools) }

// BrowserCaller implements browser.Callers: what the live process of an instance runs as.
func (e *Executor) BrowserCaller(instance uuid.UUID) (browser.Caller, bool) {
	e.mu.Lock()
	p, r := e.procs[instance], e.runs[instance]
	e.mu.Unlock()
	if p == nil {
		return browser.Caller{}, false
	}
	c := browser.Caller{Mode: p.mode, Runtime: p.drv.runtime(), Chrome: p.chrome}
	if cur := p.curRun.Load(); cur != nil {
		c.RunID = *cur
		if r != nil && r.id == *cur {
			c.Done = r.done
		}
	}
	return c, true
}
