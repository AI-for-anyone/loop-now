package local

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"

	authhelper "loop-now/auth-helper"
	"loop-now/internal/browsertools"
	"loop-now/internal/server/agentconfig"
	"loop-now/internal/server/agentruntime"
	"loop-now/internal/server/executor"
	"loop-now/internal/server/executor/local/acp"
	"loop-now/internal/testutil/fakeacpbin"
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

// acpSessionConfig is what fakeacp's fake:config says of the session and the process.
type acpSessionConfig struct {
	MCPServers []struct {
		Name    string   `json:"name"`
		Command string   `json:"command"`
		Args    []string `json:"args"`
		Env     []string `json:"env"`
	} `json:"mcpServers"`
	Args []string `json:"args"`
}

func (h *acpHarness) sessionConfig(id uuid.UUID) acpSessionConfig {
	h.t.Helper()
	res, _ := h.exec(id, "fake:config")
	var cfg acpSessionConfig
	if err := json.Unmarshal([]byte(res.Text), &cfg); err != nil {
		h.t.Fatalf("%q: %v", res.Text, err)
	}
	return cfg
}

// checkBrowserServer fails unless the session has loopctl's browser MCP server, and only it, given no variables: the
// Agent's identity (LOOPCTL_AGENT_URL, LOOPCTL_AGENT_TOKEN) reaches it through the agent's own environment, which the
// server inherits (agy 1.5.20 keeps the variables given with a session's MCP server in its conversation database).
func checkBrowserServer(t *testing.T, cfg acpSessionConfig, bin string) {
	t.Helper()
	if len(cfg.MCPServers) != 1 {
		t.Fatalf("MCP servers: %+v", cfg.MCPServers)
	}
	srv := cfg.MCPServers[0]
	if srv.Name != "loop-now-browser" || srv.Command != filepath.Join(bin, "loopctl") || strings.Join(srv.Args, " ") != "browser mcp" || len(srv.Env) != 0 {
		t.Fatalf("browser MCP server: %+v", srv)
	}
}

// An Antigravity or Grok Agent allowed to use Chrome gets loopctl's browser MCP server in its ACP session, a new one
// and one loaded after a restart; an Agent without the switch gets none. Grok, outside Full access, is also told to let
// the server's tools run without its own prompt (--allow before agent; Grok 2.0.5 rejects it after agent).
func TestACPBrowserMCPServer(t *testing.T) {
	for _, flavor := range []string{"grok", "agy"} {
		t.Run(flavor, func(t *testing.T) {
			bin := t.TempDir()
			h := newACPHarness(t, flavor, withLoopctl(bin))
			on := h.acpAgent(func(s *agentconfig.Snapshot) { s.ChromeAccess, s.PermissionMode = true, "supervised" })
			cfg := h.sessionConfig(on)
			checkBrowserServer(t, cfg, bin)
			allow := slices.Index(cfg.Args, "--allow")
			if flavor == "grok" && (allow < 0 || allow+1 >= len(cfg.Args) || cfg.Args[allow+1] != "MCPTool(loop-now-browser__*)" || allow > slices.Index(cfg.Args, "agent")) {
				t.Fatalf("Grok lets the browser tools through, before agent: %v", cfg.Args)
			}
			if flavor == "agy" && allow >= 0 {
				t.Fatalf("agy takes no --allow: %v", cfg.Args)
			}
			h.src.update(on, func(s *agentconfig.Snapshot) { s.ConfigVersion++; s.RestartVersion = s.ConfigVersion })
			if cfg := h.sessionConfig(on); len(h.starts()) != 2 {
				t.Fatalf("restarted: %d starts", len(h.starts()))
			} else {
				checkBrowserServer(t, cfg, bin)
			}
			if cfg := h.sessionConfig(h.acpAgent(nil)); len(cfg.MCPServers) != 0 || slices.Contains(cfg.Args, "--allow") {
				t.Fatalf("an Agent without Chrome has the browser: %+v", cfg)
			}
			if flavor == "grok" {
				full := h.acpAgent(func(s *agentconfig.Snapshot) { s.ChromeAccess, s.PermissionMode = true, "full" })
				if cfg := h.sessionConfig(full); slices.Contains(cfg.Args, "--allow") || !slices.Contains(cfg.Args, "--always-approve") {
					t.Fatalf("Full access approves everything already: %v", cfg.Args)
				}
			}
		})
	}
}

// A local ACP command's Agent allowed to use Chrome gets the browser MCP server too.
func TestLocalACPCommandBrowserMCPServer(t *testing.T) {
	bin := t.TempDir()
	h := newACPHarness(t, "agy", withLoopctl(bin))
	cmdID := uuid.Must(uuid.NewV7())
	agentruntime.SetLocalCommands([]agentruntime.Runtime{agentruntime.LocalCommandRuntime(cmdID, "My Agent",
		agentruntime.LocalCommand{Command: fakeacpbin.Path(t), Args: []string{"acp"}})})
	t.Cleanup(func() { agentruntime.SetLocalCommands(nil) })
	id := h.agent(func(s *agentconfig.Snapshot) {
		s.Provider, s.ModelID, s.ChromeAccess = agentruntime.LocalCommandRuntimeID(cmdID), "default", true
	})
	checkBrowserServer(t, h.sessionConfig(id), bin)
}

// Loop Now's server asks the person about browser actions itself, so when an ACP agent still asks about one of the
// browser tools (agy asks by the person's own settings) it is allowed without a second card; anything else is asked as
// before, and so is a request that only looks like a browser tool, from an Agent that cannot use Chrome.
func TestACPDoesNotAskAboutTheBrowserTools(t *testing.T) {
	for _, flavor := range []string{"grok", "agy"} {
		t.Run(flavor, func(t *testing.T) {
			asker := newFakeAsker()
			asker.set(executor.PermissionAnswer{Approved: false, Reason: "no"}, false)
			h := newACPHarness(t, flavor, func(o *Options) {
				withAsker(asker)(o)
				o.LoopctlBinDir = t.TempDir()
			})
			id := h.acpAgent(func(s *agentconfig.Snapshot) { s.PermissionMode, s.ChromeAccess = "supervised", true })
			if res, _ := h.exec(id, "fake:askbrowser tabs_create"); !strings.HasSuffix(res.Text, "permission=yes") {
				t.Fatalf("a browser tool: %+v", res)
			}
			select {
			case q := <-asker.asking:
				t.Fatalf("asked about a browser tool: %+v", q)
			case <-time.After(200 * time.Millisecond):
			}
			if res, _ := h.exec(id, "fake:permission"); !strings.HasSuffix(res.Text, "permission=no") {
				t.Fatalf("a command is still asked: %+v", res)
			}
			<-asker.asking
			off := h.acpAgent(func(s *agentconfig.Snapshot) { s.PermissionMode = "supervised" })
			if res, _ := h.exec(off, "fake:askbrowser click"); !strings.HasSuffix(res.Text, "permission=no") {
				t.Fatalf("without Chrome it is asked: %+v", res)
			}
		})
	}
}

// Which ACP permission requests are Loop Now's browser tools: the tool's name or title as agy (mcp_<server>_<tool>,
// "Run …"), Grok (<server>__<tool>) or Claude Code's form (mcp__<server>__<tool>) give it, for a tool of the browser
// tools and a kind that is not a command, file change or fetch.
func TestACPBrowserToolRequest(t *testing.T) {
	for _, c := range []struct {
		r    acp.PermissionRequest
		want bool
	}{
		{acp.PermissionRequest{Name: "mcp_loop-now-browser_tabs_create", Title: "Run mcp_loop-now-browser_tabs_create", Kind: "other"}, true},
		{acp.PermissionRequest{Title: "Run mcp_loop-now-browser_click", Kind: "other"}, true},
		{acp.PermissionRequest{Title: "loop-now-browser__type", Kind: "other"}, true},
		{acp.PermissionRequest{Title: "mcp__loop-now-browser__press_key"}, true},
		{acp.PermissionRequest{Title: "loop-now-browser__tabs_create", Kind: "execute"}, false},
		{acp.PermissionRequest{Title: "loop-now-browser__tabs_create", Kind: "edit"}, false},
		{acp.PermissionRequest{Title: "loop-now-browser__tabs_create", Kind: "fetch"}, false},
		{acp.PermissionRequest{Title: "loop-now-browser__rm_rf", Kind: "other"}, false},
		{acp.PermissionRequest{Title: "Run rm -rf / # loop-now-browser__click", Kind: "other"}, false},
		{acp.PermissionRequest{Name: "mcp_other_click", Title: "loop-now-browser__click", Kind: "other"}, false},
		{acp.PermissionRequest{Title: "Run make deploy", Kind: "other"}, false},
	} {
		if got := acpToolServer(c.r) == browsertools.ServerName; got != c.want {
			t.Errorf("%+v: %v, want %v", c.r, got, c.want)
		}
	}
}

// installedHelpers installs the auth helper assets as the server does and returns their folder.
func installedHelpers(t *testing.T) string {
	t.Helper()
	root, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	private := filepath.Join(root, "private")
	if err := os.Mkdir(private, 0o700); err != nil {
		t.Fatal(err)
	}
	dir, err := authhelper.Install(filepath.Join(private, "helper"))
	if err != nil {
		t.Fatal(err)
	}
	return dir
}

// piServer is one of Loop Now's tool servers as Pi's extension is given it.
type piServer struct {
	Name  string   `json:"name"`
	Args  []string `json:"args"`
	Tools []struct {
		Name        string          `json:"name"`
		Description string          `json:"description"`
		InputSchema json.RawMessage `json:"inputSchema"`
		Annotations struct {
			ReadOnly bool `json:"readOnlyHint"`
		} `json:"annotations"`
	} `json:"tools"`
}

func piServersOf(t *testing.T, d dump) []piServer {
	t.Helper()
	if d.Env["LOOP_NOW_TOOLS"] == "" {
		return nil
	}
	var servers []piServer
	if err := json.Unmarshal([]byte(d.Env["LOOP_NOW_TOOLS"]), &servers); err != nil {
		t.Fatalf("tools: %v", err)
	}
	return servers
}

// piServers says which servers Pi's extension is given: name (arguments) number of tools.
func piServers(t *testing.T, d dump) string {
	t.Helper()
	var out []string
	for _, s := range piServersOf(t, d) {
		out = append(out, fmt.Sprintf("%s (%s) %d", s.Name, strings.Join(s.Args, " "), len(s.Tools)))
	}
	return strings.Join(out, ", ")
}

// A Pi Agent allowed to use Chrome loads Loop Now's tools extension, with loopctl and the browser tools (as the MCP
// server lists them) in its environment, with or without the person's own configuration (without it Pi keeps
// --no-mcp: the extension does not use Pi's MCP support). An Agent without the switch gets neither, whatever the
// server's own environment holds; a missing or changed extension fails the start instead of running without the tools.
func TestPiBrowserTools(t *testing.T) {
	entry := filepath.Join(installedHelpers(t), "pi-loop-now-tools.mjs")
	bin := t.TempDir()
	h := newHarness(t, func(o *Options) {
		o.PiToolsExtension, o.LoopctlBinDir = entry, bin
		o.Passthrough = append(o.Passthrough, "LOOP_NOW_TOOLS", "LOOP_NOW_TOOLS_LOOPCTL")
	}, "")
	dumpFile := filepath.Join(t.TempDir(), "dump.json")
	h.env["FAKEPI_DUMP"] = dumpFile
	h.env["LOOP_NOW_TOOLS"], h.env["LOOP_NOW_TOOLS_LOOPCTL"] = "[]", "/elsewhere/loopctl"
	launch := func(fn func(s *agentconfig.Snapshot)) dump {
		t.Helper()
		id := h.agent(fn)
		if res, _ := h.exec(id, "hello"); res.Outcome != executor.OutcomeCompleted {
			t.Fatalf("turn: %+v", res)
		}
		return readDump(t, dumpFile)
	}
	for _, own := range []bool{false, true} {
		d := launch(func(s *agentconfig.Snapshot) { s.ChromeAccess, s.UseLocalConfig = true, own })
		if i := slices.Index(d.Args, entry); i < 1 || d.Args[i-1] != "-e" {
			t.Fatalf("own %v: the extension is loaded: %v", own, d.Args)
		}
		if slices.Contains(d.Args, "--no-mcp") == own {
			t.Fatalf("own %v: Pi's MCP support is as without Chrome: %v", own, d.Args)
		}
		if d.Env["LOOP_NOW_TOOLS_LOOPCTL"] != filepath.Join(bin, "loopctl") {
			t.Fatalf("loopctl: %q", d.Env["LOOP_NOW_TOOLS_LOOPCTL"])
		}
		servers := piServersOf(t, d)
		if len(servers) != 1 || servers[0].Name != "loop-now-browser" || strings.Join(servers[0].Args, " ") != "browser mcp" {
			t.Fatalf("servers: %+v", servers)
		}
		tools, list := servers[0].Tools, browsertools.List()
		if len(tools) != len(list) {
			t.Fatalf("%d tools, want %d", len(tools), len(list))
		}
		for i, tool := range list {
			if tools[i].Name != tool.Name || tools[i].Description != tool.Description || string(tools[i].InputSchema) != string(tool.InputSchema) || tools[i].Annotations.ReadOnly == tool.Acts {
				t.Fatalf("tool %d: %+v", i, tools[i])
			}
		}
	}
	d := launch(nil)
	if slices.Contains(d.Args, entry) || d.Env["LOOP_NOW_TOOLS"] != "" || d.Env["LOOP_NOW_TOOLS_LOOPCTL"] != "" {
		t.Fatalf("an Agent without Chrome has the browser: %v %v", d.Args, d.Env)
	}
	// Outside Full access the permission gate loads too, before the browser tools (it lets them through: the server
	// asks about them).
	gate := filepath.Join(filepath.Dir(entry), "pi-permission-gate.mjs")
	h.e.o.PiPermissionGateExtension = gate
	d = launch(func(s *agentconfig.Snapshot) { s.ChromeAccess, s.PermissionMode = true, "supervised" })
	if g, b := slices.Index(d.Args, gate), slices.Index(d.Args, entry); g < 1 || b < 1 || g > b || d.Env["LOOP_NOW_PERMISSION_MODE"] != "supervised" {
		t.Fatalf("gate and browser tools: %v", d.Args)
	}

	for name, ext := range map[string]string{"missing": "", "changed": filepath.Join(t.TempDir(), "pi-loop-now-tools.mjs")} {
		if ext != "" {
			if err := os.WriteFile(ext, []byte("export default () => {}\n"), 0o600); err != nil {
				t.Fatal(err)
			}
		}
		h := newHarness(t, func(o *Options) { o.PiToolsExtension, o.LoopctlBinDir = ext, bin }, "")
		id := h.agent(func(s *agentconfig.Snapshot) { s.ChromeAccess = true })
		if res, _ := h.exec(id, "never prompt"); res.ErrorCode != executor.ErrPiStartFailed || h.pid(id) != 0 {
			t.Fatalf("%s extension: %+v", name, res)
		}
	}
}

// An Agent that is given the browser tools is told so in its platform prompt: a Browser section that says it has the
// person's Chrome and its own tabs in the "Loop Now" group, names every tool, and says when to ask the person to hand a
// tab over. An Agent without the switch, or a server without loopctl to run the tools, says nothing of a browser.
func TestBrowserPromptSection(t *testing.T) {
	entry := filepath.Join(installedHelpers(t), "pi-loop-now-tools.mjs")
	for _, c := range []struct {
		name          string
		chrome, tools bool
	}{{"on", true, true}, {"off", false, true}, {"no loopctl", true, false}} {
		t.Run(c.name, func(t *testing.T) {
			bin := ""
			if c.tools {
				bin = t.TempDir()
			}
			h := newHarness(t, func(o *Options) { o.PiToolsExtension, o.LoopctlBinDir = entry, bin }, "")
			dumpFile := filepath.Join(t.TempDir(), "dump.json")
			h.env["FAKEPI_DUMP"] = dumpFile
			id := h.agent(func(s *agentconfig.Snapshot) { s.ChromeAccess, s.Prompt = c.chrome, "Be precise." })
			if res, _ := h.exec(id, "hello"); res.Outcome != executor.OutcomeCompleted {
				t.Fatalf("turn: %+v", res)
			}
			prompt := readDump(t, dumpFile).SystemPrompt
			section := strings.Contains(prompt, "\n## Browser\n")
			if section != (c.chrome && c.tools) {
				t.Fatalf("Browser section %v:\n%s", section, prompt)
			}
			if !section {
				return
			}
			_, body, _ := strings.Cut(prompt, "\n## Browser\n")
			for _, want := range []string{"Chrome", `"Loop Now" tab group`, "loop-now-browser", "hand", "use upload_file"} {
				if !strings.Contains(body, want) {
					t.Fatalf("the section does not say %q:\n%s", want, body)
				}
			}
			for _, tool := range browsertools.List() {
				if !strings.Contains(body, tool.Name) {
					t.Fatalf("the section does not name %s:\n%s", tool.Name, body)
				}
			}
		})
	}
}

// The open tool calls of a reply, and which one is a given browser tool: the screenshot's id for a CLI that gives the
// MCP server no id of its own (agy names the call "Run mcp_loop-now-browser_screenshot"). Only one open call counts.
func TestOpenBrowserToolCall(t *testing.T) {
	o := newOpenTools()
	a := sinkAdapter{s: newSink(), open: o}
	a.ToolStarted("call_1", "Run mcp_loop-now-browser_screenshot")
	a.ToolStarted("call_2", "execute")
	a.ToolStarted("call_3", "loop-now-browser__read_page")
	if got := o.find(browsertools.ServerName, "screenshot"); got != "call_1" {
		t.Fatalf("screenshot: %q", got)
	}
	if got := o.find(browsertools.ServerName, "read_page"); got != "call_3" {
		t.Fatalf("read_page: %q", got)
	}
	a.ToolStarted("call_4", "loop-now-browser__screenshot")
	if got := o.find(browsertools.ServerName, "screenshot"); got != "" {
		t.Fatalf("two open screenshots: %q", got)
	}
	a.ToolEnded("call_1", "Run mcp_loop-now-browser_screenshot", false)
	if got := o.find(browsertools.ServerName, "screenshot"); got != "call_4" {
		t.Fatalf("after one ended: %q", got)
	}
	a.ToolNoResult("call_4", "loop-now-browser__screenshot")
	if got := o.find(browsertools.ServerName, "screenshot"); got != "" {
		t.Fatalf("none open: %q", got)
	}
	var none *openTools
	sinkAdapter{s: newSink()}.ToolStarted("x", "y") // an adapter without the registry
	if none.find(browsertools.ServerName, "screenshot") != "" {
		t.Fatal("a nil registry finds nothing")
	}
}
