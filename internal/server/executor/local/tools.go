package local

import (
	"encoding/json"
	"path/filepath"
	"runtime"
	"slices"
	"strings"
	"sync"

	"loop-now/internal/browsertools"
	"loop-now/internal/drawingtools"
	"loop-now/internal/server/agentconfig"
	"loop-now/internal/server/executor/local/acp"
)

// identityVars are the variables of an Agent's CLI that carry the Agent's identity to loopctl.
var identityVars = []string{"LOOPCTL_AGENT_URL", "LOOPCTL_AGENT_TOKEN"}

// toolServer is one of Loop Now's own MCP servers (`loopctl browser mcp`, `loopctl drawing mcp`), which an Agent's CLI
// starts. It acts as the Agent by the identityVars, which it has from the CLI's environment; a CLI that does not pass its
// environment on is told to (Codex) or given them with the session (see acpToolServers).
// Loop Now's server decides what a call may do, and asks the person where one has to be asked, so no CLI asks about these
// tools itself: one action never shows two cards.
type toolServer struct {
	name string   // the server's name in the CLI's configuration
	args []string // loopctl's arguments
	list any      // its tools, as it lists them
	has  func(tool string) bool
	// timeout is how many seconds a call may take, for a CLI that wants to be told.
	timeout int
}

var (
	// browserServer: a call may wait for the person's answer as long as that takes.
	browserServer = toolServer{name: browsertools.ServerName, args: []string{"browser", "mcp"}, list: browsertools.MCPList(), timeout: 86400,
		has: func(tool string) bool { _, ok := browsertools.Lookup(tool); return ok }}
	drawingServer = toolServer{name: drawingtools.ServerName, args: []string{"drawing", "mcp"}, list: drawingtools.MCPList(), timeout: 600,
		has: func(tool string) bool { _, ok := drawingtools.Lookup(tool); return ok }}
)

// toolServersOf are the servers an Agent is given: the browser's when it may use Chrome, the drawings' when it is one of
// a project (its instance in a task too; an Agent of the platform has no drawings).
func toolServersOf(snap agentconfig.Snapshot) []toolServer {
	var out []toolServer
	if chromeAccess(snap) {
		out = append(out, browserServer)
	}
	if snap.ContextProjectID != nil {
		out = append(out, drawingServer)
	}
	return out
}

// toolServers are the servers an Agent's CLI is started with, and the loopctl that runs them; none when there is no
// loopctl (tests without one).
func (e *Executor) toolServers(snap agentconfig.Snapshot) (loopctl string, servers []toolServer) {
	if e.o.LoopctlBinDir == "" {
		return "", nil
	}
	name := "loopctl"
	if runtime.GOOS == "windows" {
		name += ".exe"
	}
	return filepath.Join(e.o.LoopctlBinDir, name), toolServersOf(snap)
}

// hasToolServer reports whether an Agent's CLI is started with the server.
func (e *Executor) hasToolServer(snap agentconfig.Snapshot, name string) bool {
	_, servers := e.toolServers(snap)
	return serverIn(servers, name)
}

func serverIn(servers []toolServer, name string) bool {
	return slices.ContainsFunc(servers, func(s toolServer) bool { return s.name == name })
}

// claudeToolServers are the arguments that give Claude Code the servers and let their tools run without its own prompt
// (measured on 2.1.333 in manual and auto).
func claudeToolServers(loopctl string, servers []toolServer) []string {
	if len(servers) == 0 {
		return nil
	}
	config, allowed := map[string]any{}, make([]string, 0, len(servers))
	for _, s := range servers {
		config[s.name] = map[string]any{"type": "stdio", "command": loopctl, "args": s.args}
		allowed = append(allowed, "mcp__"+s.name)
	}
	b, _ := json.Marshal(map[string]any{"mcpServers": config})
	return []string{"--mcp-config", string(b), "--allowedTools", strings.Join(allowed, ",")}
}

// codexToolServers is the thread configuration that gives Codex the servers: Codex passes only a fixed set of variables
// to MCP servers, so the Agent's identity is forwarded by name (env_vars; the token never goes into the configuration);
// their calls run without Codex's own prompt.
func codexToolServers(loopctl string, servers []toolServer) map[string]any {
	if len(servers) == 0 {
		return nil
	}
	out := map[string]any{}
	for _, s := range servers {
		out["mcp_servers."+s.name] = map[string]any{
			"command": loopctl, "args": s.args,
			"env_vars":                    identityVars,
			"default_tools_approval_mode": "approve",
			"startup_timeout_sec":         30,
			"tool_timeout_sec":            s.timeout,
		}
	}
	return out
}

// acpToolServers are the servers an ACP session is given (session/new and session/load). They have no variables of their
// own when the agent starts them with its environment, which has the Agent's identity: an agent may keep what a session
// is given (agy 1.5.20 writes it into its conversation database), and the token must not be kept. For an agent that
// starts them without it (acpFlavor.bareServers), identity is the variables they need (identityOf).
func acpToolServers(loopctl string, servers []toolServer, identity map[string]string) []acp.MCPServer {
	var out []acp.MCPServer
	for _, s := range servers {
		out = append(out, acp.MCPServer{Name: s.name, Command: loopctl, Args: s.args, Env: identity})
	}
	return out
}

// identityOf are the identityVars an environment has.
func identityOf(env []string) map[string]string {
	out := map[string]string{}
	for _, v := range env {
		if name, value, _ := strings.Cut(v, "="); slices.Contains(identityVars, name) {
			out[name] = value
		}
	}
	return out
}

// grokAllow are Grok's allow rules for every tool of the servers (MCPTool(<server>__<tool>) with a glob, as Grok 2.0.5
// documents), so that its own prompt stays out of the way.
func grokAllow(servers []toolServer) []string {
	var out []string
	for _, s := range servers {
		out = append(out, "--allow", "MCPTool("+s.name+"__*)")
	}
	return out
}

// piToolServers is what Loop Now's tools extension for Pi (auth-helper/pi-loop-now-tools.mjs) reads: loopctl, and the
// servers with their tools as each lists them, which it gives Pi as direct tools (mcp__loop_now_browser__<tool>). Pi's own
// MCP support is not used: without the person's own configuration Pi runs with --no-mcp, and it cannot connect one MCP
// server alone.
func piToolServers(loopctl string, servers []toolServer) []string {
	type server struct {
		Name  string   `json:"name"`
		Args  []string `json:"args"`
		Tools any      `json:"tools"`
	}
	list := make([]server, 0, len(servers))
	for _, s := range servers {
		list = append(list, server{Name: s.name, Args: s.args, Tools: s.list})
	}
	b, _ := json.Marshal(list)
	return []string{"LOOP_NOW_TOOLS_LOOPCTL=" + loopctl, "LOOP_NOW_TOOLS=" + string(b)}
}

// ownToolOf is the tool of Loop Now's that a CLI's name or title of a tool call names, and its server, as the CLI names an
// MCP server's tool: mcp_<server>_<tool> (agy, whose title puts "Run " in front), <server>__<tool> (Grok) or
// mcp__<server>__<tool> (Claude Code); false for anything else.
func ownToolOf(name string) (server, tool string, ok bool) {
	name = strings.TrimPrefix(strings.TrimSpace(name), "Run ")
	for _, s := range []toolServer{browserServer, drawingServer} {
		for _, prefix := range []string{"mcp_" + s.name + "_", s.name + "__", "mcp__" + s.name + "__"} {
			if tool, ok := strings.CutPrefix(name, prefix); ok {
				if !s.has(tool) {
					return "", "", false
				}
				return s.name, tool, true
			}
		}
	}
	return "", "", false
}

// isOwnTool reports whether a tool Claude Code asks about is one of Loop Now's own servers'.
func isOwnTool(name string) bool {
	return strings.HasPrefix(name, "mcp__"+browserServer.name+"__") || strings.HasPrefix(name, "mcp__"+drawingServer.name+"__")
}

// acpToolServer is the server of Loop Now's whose tool an ACP permission request is about: a tool that is not a command,
// file change or fetch, named (by its name when the agent gives one, else by its title) as the agent names an MCP
// server's tool (see ownToolOf); "" for any other.
func acpToolServer(r acp.PermissionRequest) string {
	switch r.Kind {
	case "execute", "edit", "delete", "move", "fetch":
		return ""
	}
	name := r.Name
	if name == "" {
		name = r.Title
	}
	server, _, _ := ownToolOf(name)
	return server
}

// openTools are the tool calls of a process's replies that have started and not ended, by id (their name as the
// runtime gave it): a call of one of Loop Now's tools can be found by its name for a CLI that gives the MCP server no id.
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

// find is the id of the one open call of the server's tool; "" when there is none or more than one.
func (o *openTools) find(server, tool string) string {
	if o == nil {
		return ""
	}
	o.mu.Lock()
	defer o.mu.Unlock()
	found := ""
	for id, name := range o.m {
		if s, t, ok := ownToolOf(name); ok && s == server && t == tool {
			if found != "" {
				return ""
			}
			found = id
		}
	}
	return found
}
