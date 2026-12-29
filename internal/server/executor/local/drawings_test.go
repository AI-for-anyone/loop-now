package local

import (
	"context"
	"encoding/json"
	"fmt"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"

	"loop-now/internal/browsertools"
	"loop-now/internal/drawingtools"
	"loop-now/internal/server/agentconfig"
	"loop-now/internal/server/agentruntime"
	"loop-now/internal/server/drawingactions"
	"loop-now/internal/server/executor"
	"loop-now/internal/testutil/fakeacpbin"
)

// ofProject puts an Agent in a project: it draws, and an Agent of the platform (no project) does not.
func ofProject(s *agentconfig.Snapshot) {
	id := uuid.Must(uuid.NewV7())
	s.ContextProjectID = &id
}

// Every Agent of a project starts Claude Code with loopctl's drawing MCP server, its tools let through without Claude
// Code's own prompt, in a task step too, beside the browser tools when it may use Chrome.
func TestClaudeDrawingTools(t *testing.T) {
	for _, c := range []struct {
		name            string
		project, chrome bool
		step            bool
		servers         string
		allowed         string
	}{
		{"an Agent of the platform", false, false, false, "", ""},
		{"an Agent of a project", true, false, false, "loop-now-drawings", "mcp__loop-now-drawings"},
		{"a task step", true, false, true, "loop-now-drawings", "mcp__loop-now-drawings"},
		{"with Chrome", true, true, false, "loop-now-browser loop-now-drawings", "mcp__loop-now-browser,mcp__loop-now-drawings"},
	} {
		t.Run(c.name, func(t *testing.T) {
			bin := t.TempDir()
			h := newClaudeHarness(t, withLoopctl(bin))
			id := h.claudeAgent(func(s *agentconfig.Snapshot) {
				s.ChromeAccess = c.chrome
				if c.project {
					ofProject(s)
				}
				if c.step {
					s.TaskID, s.ConfigurationAgentID = uuid.New(), uuid.New()
				}
			})
			if res, _ := h.exec(id, "hello"); res.Outcome != executor.OutcomeCompleted {
				t.Fatalf("turn: %+v", res)
			}
			args := h.launches()[0]
			if c.servers == "" {
				if hasFlag(args, "--mcp-config") || hasFlag(args, "--allowedTools") {
					t.Fatalf("it has tools of Loop Now: %v", args)
				}
				return
			}
			var names []string
			servers := claudeMCPConfig(t, args)
			for name, srv := range servers {
				names = append(names, name)
				if srv.Type != "stdio" || srv.Command != filepath.Join(bin, "loopctl") {
					t.Fatalf("%s: %+v", name, srv)
				}
			}
			slices.Sort(names)
			if strings.Join(names, " ") != c.servers || strings.Join(servers["loop-now-drawings"].Args, " ") != "drawing mcp" || argValue(args, "--allowedTools") != c.allowed {
				t.Fatalf("servers %v, allowed %q", servers, argValue(args, "--allowedTools"))
			}
		})
	}
}

// Drawing never asks the person: a request of Claude Code about a drawing tool is let through without a card.
func TestClaudeDoesNotAskAboutTheDrawingTools(t *testing.T) {
	asker := newFakeAsker()
	asker.set(executor.PermissionAnswer{Approved: false, Reason: "no"}, false)
	h := newClaudeHarness(t, func(o *Options) {
		withAsker(asker)(o)
		o.LoopctlBinDir = t.TempDir()
	})
	id := h.claudeAgent(func(s *agentconfig.Snapshot) { ofProject(s); s.PermissionMode = "supervised" })
	if res, _ := h.exec(id, "fake:askdrawing create_drawing"); res.Text != "allowed" {
		t.Fatalf("a drawing tool: %+v", res)
	}
	select {
	case q := <-asker.asking:
		t.Fatalf("asked about a drawing tool: %+v", q)
	case <-time.After(200 * time.Millisecond):
	}
}

// A Codex Agent of a project gets the drawing MCP server in its thread configuration, beside the browser's: the Agent's
// identity by variable name only, and its calls without Codex's own prompt.
func TestCodexDrawingMCPServer(t *testing.T) {
	bin := t.TempDir()
	h := newCodexHarness(t, withLoopctl(bin))
	read := func(fn func(s *agentconfig.Snapshot)) map[string]any {
		res, _ := h.exec(h.codexAgent(fn), "fake:config")
		var cfg struct {
			Config map[string]any `json:"config"`
		}
		if err := json.Unmarshal([]byte(res.Text), &cfg); err != nil {
			t.Fatalf("%q: %v", res.Text, err)
		}
		return cfg.Config
	}
	cfg := read(func(s *agentconfig.Snapshot) { ofProject(s); s.ChromeAccess, s.PermissionMode = true, "supervised" })
	b, _ := json.Marshal(cfg["mcp_servers.loop-now-drawings"])
	want := `{"args":["drawing","mcp"],"command":"` + filepath.ToSlash(filepath.Join(bin, "loopctl")) + `","default_tools_approval_mode":"approve","env_vars":["LOOPCTL_AGENT_URL","LOOPCTL_AGENT_TOKEN"],"startup_timeout_sec":30,"tool_timeout_sec":600}`
	if strings.ReplaceAll(string(b), `\\`, "/") != want {
		t.Fatalf("drawing MCP server:\n%s\nwant\n%s", b, want)
	}
	if cfg["mcp_servers.loop-now-browser"] == nil {
		t.Fatalf("the browser's server is gone: %v", cfg)
	}
	if cfg := read(ofProject); cfg["mcp_servers.loop-now-drawings"] == nil || cfg["mcp_servers.loop-now-browser"] != nil {
		t.Fatalf("an Agent of a project without Chrome: %v", cfg)
	}
	if cfg := read(nil); cfg["mcp_servers.loop-now-drawings"] != nil {
		t.Fatalf("an Agent of the platform draws: %v", cfg)
	}
}

// serverNames are the MCP servers of an ACP session, each checked to be loopctl's and given no variables (as
// checkBrowserServer does).
func serverNames(t *testing.T, cfg acpSessionConfig, bin string) string {
	t.Helper()
	var names []string
	for _, srv := range cfg.MCPServers {
		if srv.Command != filepath.Join(bin, "loopctl") || len(srv.Env) != 0 {
			t.Fatalf("MCP server: %+v", srv)
		}
		names = append(names, srv.Name+" ("+strings.Join(srv.Args, " ")+")")
	}
	return strings.Join(names, ", ")
}

// An Antigravity or Grok Agent of a project gets the drawing MCP server in its ACP session, beside the browser's when it
// may use Chrome, and Grok, outside Full access, lets the tools of each run without its own prompt.
func TestACPDrawingMCPServer(t *testing.T) {
	const browser, drawings = "loop-now-browser (browser mcp)", "loop-now-drawings (drawing mcp)"
	for _, flavor := range []string{"grok", "agy"} {
		t.Run(flavor, func(t *testing.T) {
			bin := t.TempDir()
			h := newACPHarness(t, flavor, withLoopctl(bin))
			allowed := func(cfg acpSessionConfig) string {
				var rules []string
				for i, a := range cfg.Args {
					if a == "--allow" {
						if i > slices.Index(cfg.Args, "agent") {
							t.Fatalf("--allow after agent: %v", cfg.Args)
						}
						rules = append(rules, cfg.Args[i+1])
					}
				}
				return strings.Join(rules, " ")
			}
			for _, c := range []struct {
				name, servers, allow string
				fn                   func(s *agentconfig.Snapshot)
			}{
				{"drawings", drawings, "MCPTool(loop-now-drawings__*)", func(s *agentconfig.Snapshot) { ofProject(s); s.PermissionMode = "supervised" }},
				{"both", browser + ", " + drawings, "MCPTool(loop-now-browser__*) MCPTool(loop-now-drawings__*)",
					func(s *agentconfig.Snapshot) { ofProject(s); s.ChromeAccess, s.PermissionMode = true, "supervised" }},
				{"full access", drawings, "", func(s *agentconfig.Snapshot) { ofProject(s); s.PermissionMode = "full" }},
				{"an Agent of the platform", "", "", func(s *agentconfig.Snapshot) { s.PermissionMode = "supervised" }},
			} {
				cfg := h.sessionConfig(h.acpAgent(c.fn))
				if got := serverNames(t, cfg, bin); got != c.servers {
					t.Fatalf("%s: servers %q", c.name, got)
				}
				if flavor == "agy" {
					c.allow = "" // it takes no --allow
				}
				if got := allowed(cfg); got != c.allow {
					t.Fatalf("%s: allowed %q", c.name, got)
				}
			}
		})
	}
}

// A local ACP command's Agent of a project draws too.
func TestLocalACPCommandDrawingMCPServer(t *testing.T) {
	bin := t.TempDir()
	h := newACPHarness(t, "agy", withLoopctl(bin))
	cmdID := uuid.Must(uuid.NewV7())
	agentruntime.SetLocalCommands([]agentruntime.Runtime{agentruntime.LocalCommandRuntime(cmdID, "My Agent",
		agentruntime.LocalCommand{Command: fakeacpbin.Path(t), Args: []string{"acp"}})})
	t.Cleanup(func() { agentruntime.SetLocalCommands(nil) })
	id := h.agent(func(s *agentconfig.Snapshot) {
		ofProject(s)
		s.Provider, s.ModelID = agentruntime.LocalCommandRuntimeID(cmdID), "default"
	})
	if got := serverNames(t, h.sessionConfig(id), bin); got != "loop-now-drawings (drawing mcp)" {
		t.Fatalf("servers %q", got)
	}
}

// Drawing never asks the person: an ACP agent's own request about a drawing tool (agy asks by the person's settings) is
// allowed without a card, for an Agent that has the tools; one that has not is asked about.
func TestACPDoesNotAskAboutTheDrawingTools(t *testing.T) {
	for _, flavor := range []string{"grok", "agy"} {
		t.Run(flavor, func(t *testing.T) {
			asker := newFakeAsker()
			asker.set(executor.PermissionAnswer{Approved: false, Reason: "no"}, false)
			h := newACPHarness(t, flavor, func(o *Options) {
				withAsker(asker)(o)
				o.LoopctlBinDir = t.TempDir()
			})
			id := h.acpAgent(func(s *agentconfig.Snapshot) { ofProject(s); s.PermissionMode = "supervised" })
			if res, _ := h.exec(id, "fake:askdrawing add_elements"); !strings.HasSuffix(res.Text, "permission=yes") {
				t.Fatalf("a drawing tool: %+v", res)
			}
			select {
			case q := <-asker.asking:
				t.Fatalf("asked about a drawing tool: %+v", q)
			case <-time.After(200 * time.Millisecond):
			}
			if res, _ := h.exec(id, "fake:askbrowser click"); !strings.HasSuffix(res.Text, "permission=no") {
				t.Fatalf("a browser tool of an Agent without Chrome: %+v", res)
			}
			platform := h.acpAgent(func(s *agentconfig.Snapshot) { s.PermissionMode = "supervised" })
			if res, _ := h.exec(platform, "fake:askdrawing add_elements"); !strings.HasSuffix(res.Text, "permission=no") {
				t.Fatalf("an Agent of the platform: %+v", res)
			}
		})
	}
}

// Which tool of Loop Now's a CLI's name of a tool call names, and of which server.
func TestOwnToolNames(t *testing.T) {
	for name, want := range map[string]string{
		"mcp__loop-now-drawings__add_mermaid":          "loop-now-drawings add_mermaid", // Claude Code
		"Run mcp_loop-now-drawings_get_image":          "loop-now-drawings get_image",   // agy
		"loop-now-drawings__list_drawings":             "loop-now-drawings list_drawings",
		"loop-now-browser__click":                      "loop-now-browser click",
		"loop-now-drawings__click":                     "",
		"loop-now-browser__add_mermaid":                "",
		"Run rm -rf / # loop-now-drawings__get_image":  "",
		"mcp__excalidraw__add_mermaid":                 "",
		"mcp__loop-now-drawings__add_mermaid --delete": "",
	} {
		got := ""
		if server, tool, ok := ownToolOf(name); ok {
			got = server + " " + tool
		}
		if got != want {
			t.Errorf("%q: %q, want %q", name, got, want)
		}
	}
}

// The one open call of a drawing tool, for a CLI that gives the MCP server no id of the call.
func TestOpenDrawingToolCall(t *testing.T) {
	o := newOpenTools()
	a := sinkAdapter{s: newSink(), open: o}
	a.ToolStarted("call_1", "Run mcp_loop-now-drawings_get_image")
	a.ToolStarted("call_2", "Run mcp_loop-now-browser_screenshot")
	if got := o.find(drawingtools.ServerName, drawingtools.GetImage); got != "call_1" {
		t.Fatalf("get_image: %q", got)
	}
	if got := o.find(browsertools.ServerName, browsertools.Screenshot); got != "call_2" {
		t.Fatalf("screenshot: %q", got)
	}
	if got := o.find(browsertools.ServerName, drawingtools.GetImage); got != "" {
		t.Fatalf("get_image of the browser: %q", got)
	}
}

// A Pi Agent of a project loads Loop Now's tools extension with the drawing tools, beside the browser tools when it may
// use Chrome.
func TestPiDrawingTools(t *testing.T) {
	entry := filepath.Join(installedHelpers(t), "pi-loop-now-tools.mjs")
	bin := t.TempDir()
	h := newHarness(t, func(o *Options) { o.PiToolsExtension, o.LoopctlBinDir = entry, bin }, "")
	dumpFile := filepath.Join(t.TempDir(), "dump.json")
	h.env["FAKEPI_DUMP"] = dumpFile
	for _, c := range []struct {
		name    string
		servers string
		fn      func(s *agentconfig.Snapshot)
	}{
		{"an Agent of a project", "loop-now-drawings (drawing mcp) 10", ofProject},
		{"with Chrome", fmt.Sprintf("loop-now-browser (browser mcp) %d, loop-now-drawings (drawing mcp) 10", len(browsertools.List())), func(s *agentconfig.Snapshot) { ofProject(s); s.ChromeAccess = true }},
		{"an Agent of the platform", "", nil},
	} {
		if res, _ := h.exec(h.agent(c.fn), "hello"); res.Outcome != executor.OutcomeCompleted {
			t.Fatalf("%s: %+v", c.name, res)
		}
		d := readDump(t, dumpFile)
		if slices.Contains(d.Args, entry) != (c.servers != "") {
			t.Fatalf("%s: %v", c.name, d.Args)
		}
		if got := piServers(t, d); got != c.servers {
			t.Fatalf("%s: %q, want %q", c.name, got, c.servers)
		}
	}
}

// An Agent that has the drawing tools is told so in its platform prompt, shortly: every Agent of a project pays for it on
// every turn. Any other says nothing of drawings.
func TestDrawingPromptSection(t *testing.T) {
	entry := filepath.Join(installedHelpers(t), "pi-loop-now-tools.mjs")
	for _, c := range []struct {
		name           string
		project, tools bool
	}{{"an Agent of a project", true, true}, {"an Agent of the platform", false, true}, {"no loopctl", true, false}} {
		t.Run(c.name, func(t *testing.T) {
			bin := ""
			if c.tools {
				bin = t.TempDir()
			}
			h := newHarness(t, func(o *Options) { o.PiToolsExtension, o.LoopctlBinDir = entry, bin }, "")
			dumpFile := filepath.Join(t.TempDir(), "dump.json")
			h.env["FAKEPI_DUMP"] = dumpFile
			id := h.agent(func(s *agentconfig.Snapshot) {
				s.Prompt = "Be precise."
				if c.project {
					ofProject(s)
				}
			})
			if res, _ := h.exec(id, "hello"); res.Outcome != executor.OutcomeCompleted {
				t.Fatalf("turn: %+v", res)
			}
			_, section, has := strings.Cut(readDump(t, dumpFile).SystemPrompt, "\n## Drawings\n")
			if has != (c.project && c.tools) {
				t.Fatalf("Drawings section: %v", has)
			}
			if !has {
				return
			}
			section, _, _ = strings.Cut(section, "\n## ")
			for _, want := range []string{"loop-now-drawings", "get_image", "](/drawings/", "Mermaid"} {
				if !strings.Contains(section, want) {
					t.Fatalf("the section does not say %q:\n%s", want, section)
				}
			}
			for _, tool := range drawingtools.List() {
				if !strings.Contains(section, tool.Name) {
					t.Fatalf("the section does not name %s:\n%s", tool.Name, section)
				}
			}
			if len(section) > 1500 {
				t.Fatalf("the section is %d bytes; every Agent pays for it on every turn", len(section))
			}
		})
	}
}

// DrawingCaller is what the live process of an instance says of a drawing tool's call: the reply it belongs to, the one
// open call of the tool for a CLI that gives no id, and a way to record what the call did in that reply. Without a live
// process or a reply there is none.
func TestDrawingCaller(t *testing.T) {
	h := newACPHarness(t, "agy", withLoopctl(t.TempDir()))
	id := h.acpAgent(ofProject)
	if _, ok := h.e.DrawingCaller(id); ok {
		t.Fatal("a caller without a process")
	}
	run := uuid.Must(uuid.NewV7())
	done := make(chan struct{})
	go func() {
		defer close(done)
		_, _ = h.e.Execute(context.Background(), executor.Request{AgentID: id, RunID: run, Message: "fake:sleep 1s"}, newSink())
	}()
	var c drawingactions.Caller
	for deadline := time.Now().Add(20 * time.Second); ; time.Sleep(10 * time.Millisecond) {
		var ok bool
		if c, ok = h.e.DrawingCaller(id); ok {
			break
		}
		if time.Now().After(deadline) {
			t.Fatal("no caller while it replies")
		}
	}
	if c.RunID != run {
		t.Fatalf("run %s, want %s", c.RunID, run)
	}
	h.e.mu.Lock()
	p := h.e.procs[id]
	h.e.mu.Unlock()
	p.openTools.started("call_1", "Run mcp_loop-now-drawings_get_image")
	if got := c.OpenToolCall(drawingtools.GetImage); got != "call_1" {
		t.Fatalf("open call %q", got)
	}
	c.Record("tool.drawing", map[string]any{"toolCallId": "call_1", "tool": "get_image"})
	if events := h.obs.eventsOf(id, "tool.drawing"); len(events) != 1 || events[0].ev.Data["toolCallId"] != "call_1" || *events[0].run != run {
		t.Fatalf("recorded: %v", events)
	}
	<-done
	if _, ok := h.e.DrawingCaller(id); ok {
		t.Fatal("a caller after its reply")
	}
}
