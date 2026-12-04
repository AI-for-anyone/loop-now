package local

import (
	"encoding/json"
	"path/filepath"
	"runtime"
	"strings"
	"sync"

	"github.com/google/uuid"

	"loop-now/internal/browsertools"
	"loop-now/internal/server/agentconfig"
	"loop-now/internal/server/browser"
	"loop-now/internal/server/executor/local/acp"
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

// browserPrompt is the platform prompt's Browser section for an Agent given the browser tools ("" for any other): that
// it has the person's Chrome and its own tabs, the tools by name (some CLIs find an MCP server's tools only when told
// their names), and when to ask the person to hand a tab over.
func (e *Executor) browserPrompt(snap agentconfig.Snapshot) string {
	if e.browserCommand(snap) == "" {
		return ""
	}
	names := make([]string, 0, len(browsertools.List()))
	for _, t := range browsertools.List() {
		names = append(names, t.Name)
	}
	return "## Browser\n\n" +
		"- You can use the person's own Chrome, where they are signed in to their sites, through Loop Now's browser tools (the MCP server " + browsertools.ServerName + ": " +
		strings.Join(names, ", ") + "; your CLI may show them with the server's name in front). Use them for anything on the web instead of saying you cannot browse; " +
		"the person may be asked to allow opening a site, clicking, typing, pressing keys, uploading files and closing a tab. " +
		"To upload files to a page, use upload_file; never click an upload button to pick files (no system window opens for you).\n" +
		"- You work only in the tabs you open, which sit in the shared \"Loop Now\" tab group; close them when you are done. You cannot see the person's other tabs: " +
		"when you need a page they already have open (one behind their sign-in, or in the middle of something), ask them to hand that tab over to you with the Loop Now button in Chrome's toolbar, then find it with tabs_list.\n"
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

// acpBrowserMCP is the browser MCP server an ACP session of an Agent that may use Chrome is given (session/new and
// session/load), with no variables of its own: the agent's environment, which its MCP servers inherit, carries the
// Agent's identity. Variables given here would be kept with the session (agy 1.5.20 writes them into its conversation
// database), and the token must not be.
func acpBrowserMCP(command string) []acp.MCPServer {
	if command == "" {
		return nil
	}
	return []acp.MCPServer{{Name: browsertools.ServerName, Command: command, Args: browserMCPArgs}}
}

// grokBrowserAllow is Grok's allow rule for every tool of the browser MCP server (MCPTool(<server>__<tool>) with a
// glob, as Grok 2.0.5 documents): its own prompt stays out of the way, the server asks the person.
const grokBrowserAllow = "MCPTool(" + browsertools.ServerName + "__*)"

// acpBrowserTool reports whether an ACP permission request is about one of Loop Now's browser tools: a tool that is
// not a command, file change or fetch, named (by its name when the agent gives one, else by its title) as the agent
// names an MCP server's tool (see browserToolOf).
func acpBrowserTool(r acp.PermissionRequest) bool {
	switch r.Kind {
	case "execute", "edit", "delete", "move", "fetch":
		return false
	}
	name := r.Name
	if name == "" {
		name = r.Title
	}
	_, ok := browserToolOf(name)
	return ok
}

// browserToolOf is the browser tool a CLI's name or title of a tool call names, as the CLI names an MCP server's tool:
// mcp_<server>_<tool> (agy, whose title puts "Run " in front), <server>__<tool> (Grok) or mcp__<server>__<tool> (Claude
// Code's form); false for anything else.
func browserToolOf(name string) (string, bool) {
	name = strings.TrimPrefix(strings.TrimSpace(name), "Run ")
	for _, prefix := range []string{"mcp_" + browsertools.ServerName + "_", browsertools.ServerName + "__", "mcp__" + browsertools.ServerName + "__"} {
		if tool, ok := strings.CutPrefix(name, prefix); ok {
			_, known := browsertools.Lookup(tool)
			return tool, known
		}
	}
	return "", false
}

// openTools are the tool calls of a process's replies that have started and not ended, by id (their name as the
// runtime gave it): a browser tool's call can be found by its name for a CLI that gives the MCP server no id.
type openTools struct {
	mu sync.Mutex
	m  map[string]string
}

func newOpenTools() *openTools { return &openTools{m: map[string]string{}} }

func (o *openTools) started(id, name string) {
	if o == nil {
		return
	}
	o.mu.Lock()
	o.m[id] = name
	o.mu.Unlock()
}

func (o *openTools) ended(id string) {
	if o == nil {
		return
	}
	o.mu.Lock()
	delete(o.m, id)
	o.mu.Unlock()
}

// find is the id of the one open call of the browser tool tool; "" when there is none or more than one.
func (o *openTools) find(tool string) string {
	if o == nil {
		return ""
	}
	o.mu.Lock()
	defer o.mu.Unlock()
	found := ""
	for id, name := range o.m {
		if t, ok := browserToolOf(name); ok && t == tool {
			if found != "" {
				return ""
			}
			found = id
		}
	}
	return found
}

// piBrowserEnv is what Loop Now's browser tools extension for Pi (auth-helper/pi-browser-tools.mjs) reads: loopctl,
// whose browser MCP server it starts, and the tools as that server lists them, which it gives Pi as direct tools
// (mcp__loop_now_browser__<tool>). Pi's own MCP support is not used: without the person's own configuration Pi runs
// with --no-mcp, and it cannot connect one MCP server alone.
func piBrowserEnv(command string) []string {
	tools, _ := json.Marshal(browsertools.MCPList())
	return []string{"LOOP_NOW_BROWSER_MCP=" + command, "LOOP_NOW_BROWSER_TOOLS=" + string(tools)}
}

// BrowserCaller implements browser.Callers: what the live process of an instance runs as.
func (e *Executor) BrowserCaller(instance uuid.UUID) (browser.Caller, bool) {
	e.mu.Lock()
	p, r := e.procs[instance], e.runs[instance]
	e.mu.Unlock()
	if p == nil {
		return browser.Caller{}, false
	}
	c := browser.Caller{Mode: p.mode, Runtime: p.drv.runtime(), Chrome: p.chrome, OpenToolCall: p.openTools.find}
	if cur := p.curRun.Load(); cur != nil {
		c.RunID = *cur
		if r != nil && r.id == *cur {
			c.Done = r.done
		}
	}
	return c, true
}
