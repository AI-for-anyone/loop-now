package agentruntime

import (
	"slices"
	"testing"

	"github.com/google/uuid"
)

// The registry is well formed: unique ids and names, exactly one default runtime listed first, no provider claimed by
// two runtimes, and session commands taken from SessionCommands.
func TestRegistry(t *testing.T) {
	all := All()
	if len(all) == 0 || !all[0].IsDefault() {
		t.Fatal("the default runtime must come first")
	}
	ids, names, providers := map[string]bool{}, map[string]bool{}, map[string]string{}
	defaults := 0
	for _, r := range all {
		if r.ID == "" || r.Name == "" || ids[r.ID] || names[r.Name] {
			t.Fatalf("id and name must be set and unique: %+v", r)
		}
		ids[r.ID], names[r.Name] = true, true
		if r.IsDefault() {
			defaults++
		}
		for _, p := range r.Providers {
			if other, ok := providers[p]; ok {
				t.Fatalf("provider %s is listed by %s and %s", p, other, r.ID)
			}
			providers[p] = r.ID
		}
		for _, c := range r.Capabilities.SessionCommands {
			if !slices.Contains(SessionCommands, c) {
				t.Fatalf("%s: unknown session command %s", r.ID, c)
			}
		}
	}
	if defaults != 1 {
		t.Fatalf("want exactly one default runtime, got %d", defaults)
	}
}

// ForProvider: a provider listed by a runtime goes to it, every other provider to the default runtime; ByID and Known
// find only registered ids; the results are copies.
func TestLookup(t *testing.T) {
	if got := ForProvider(ClaudeCodeProvider).ID; got != ClaudeCode {
		t.Fatalf("claude-code provider: %s", got)
	}
	for _, p := range []string{"anthropic", "openai-codex", "", "some-plugin"} {
		if got := ForProvider(p).ID; got != Pi {
			t.Fatalf("provider %q: %s", p, got)
		}
	}
	if r, ok := ByID(ClaudeCode); !ok || r.Name != "Claude Code" || !Known(Pi) || !Known(Codex) || !Known(Grok) || !Known(Antigravity) || Known("unknown-runtime") || Known("") {
		t.Fatal("ByID/Known")
	}
	r, _ := ByID(ClaudeCode)
	r.Providers[0] = "changed"
	if ForProvider(ClaudeCodeProvider).ID != ClaudeCode {
		t.Fatal("ByID must return a copy")
	}
}

// Every built-in runtime says how to install it or log in on each operating system: Pi with its own installer (a
// PowerShell one on Windows) and pi auth login, at least the version Loop Now was built against.
func TestSetupCommands(t *testing.T) {
	pi, _ := ByID(Pi)
	if pi.MinVersion != "1.5.1" || ForProvider("anthropic").ID != Pi || !pi.IsDefault() {
		t.Fatalf("Pi: %+v", pi)
	}
	for goos, install := range map[string]string{
		"darwin":  "curl -fsSL https://pi.dev/install.sh | sh",
		"linux":   "curl -fsSL https://pi.dev/install.sh | sh",
		"windows": `powershell -c "irm https://pi.dev/install.ps1 | iex"`,
	} {
		s := pi.SetupOn(goos)
		if s == nil || s.Install == nil || *s.Install != install || s.Login == nil || *s.Login != "pi auth login <provider>" || s.DocsURL == nil {
			t.Fatalf("Pi on %s: %+v", goos, s)
		}
	}
	cc, _ := ByID(ClaudeCode)
	for goos, install := range map[string]string{
		"darwin":  "curl -fsSL https://claude.ai/install.sh | bash",
		"linux":   "curl -fsSL https://claude.ai/install.sh | bash",
		"windows": "irm https://claude.ai/install.ps1 | iex",
	} {
		s := cc.SetupOn(goos)
		if s == nil || s.Install == nil || *s.Install != install || s.Login == nil || *s.Login != "claude auth login" || s.DocsURL == nil {
			t.Fatalf("%s: %+v", goos, s)
		}
	}
}

// Codex is installed with npm on every system, logs in with codex login, and needs at least the version tested.
func TestCodexSetup(t *testing.T) {
	cx, ok := ByID(Codex)
	if !ok || cx.MinVersion != "0.167.0" || ForProvider(CodexProvider).ID != Codex {
		t.Fatalf("registry entry: %+v", cx)
	}
	for _, goos := range []string{"darwin", "linux", "windows"} {
		s := cx.SetupOn(goos)
		if s == nil || *s.Install != "npm install -g @openai/codex" || *s.Login != "codex login" || s.DocsURL == nil {
			t.Fatalf("%s: %+v", goos, s)
		}
	}
}

// A local ACP command is a runtime of its own, after the registry's, running the provider of its own id; the registry
// hands out copies.
func TestLocalCommands(t *testing.T) {
	id := uuid.Must(uuid.NewV7())
	rt := LocalCommandRuntime(id, "My Agent", LocalCommand{Command: "my-agent", Args: []string{"acp"}, Env: map[string]string{"K": "v"}})
	SetLocalCommands([]Runtime{rt})
	t.Cleanup(func() { SetLocalCommands(nil) })
	rid := LocalCommandRuntimeID(id)
	all := All()
	if last := all[len(all)-1]; last.ID != rid || last.Name != "My Agent" || last.CommandID != id || last.IsDefault() {
		t.Fatalf("listed last: %+v", last)
	}
	got, ok := ByID(rid)
	if !ok || got.Command == nil || got.Command.Command != "my-agent" || !got.Capabilities.RealHome || got.Capabilities.TaskFork {
		t.Fatalf("by id: %+v %v", got, ok)
	}
	if ForProvider(rid).ID != rid || !Known(rid) {
		t.Fatal("its provider runs on it")
	}
	got.Command.Args[0], got.Command.Env["K"] = "changed", "changed"
	if again, _ := ByID(rid); again.Command.Args[0] != "acp" || again.Command.Env["K"] != "v" {
		t.Fatalf("a copy: %+v", again.Command)
	}
	SetLocalCommands(nil)
	if Known(rid) || ForProvider(rid).ID != Pi {
		t.Fatal("removed")
	}
}

// Every runtime but Pi writes texts with AI; Automatic tries Claude Code, Codex, Antigravity and Grok, then the local
// ACP commands in their order, each with its small model.
func TestTextWriters(t *testing.T) {
	a, b := uuid.New(), uuid.New()
	SetLocalCommands([]Runtime{LocalCommandRuntime(a, "First", LocalCommand{Command: "first"}), LocalCommandRuntime(b, "Second", LocalCommand{Command: "second"})})
	defer SetLocalCommands(nil)
	for _, r := range All() {
		if (r.TextGeneration != nil) != (r.ID != Pi) {
			t.Errorf("%s: writes texts %v", r.ID, r.TextGeneration != nil)
		}
	}
	var order []string
	for _, r := range Writers() {
		order = append(order, r.ID)
	}
	want := []string{ClaudeCode, Codex, Antigravity, Grok, LocalCommandRuntimeID(a), LocalCommandRuntimeID(b)}
	if !slices.Equal(order, want) {
		t.Fatalf("Automatic's order: %v, want %v", order, want)
	}
	for id, tg := range map[string]TextGeneration{
		ClaudeCode:  {Models: []string{"haiku"}},
		Codex:       {Models: []string{"luna", "-mini"}, Level: "low"},
		Antigravity: {Models: []string{"gemini-4-neon", "flash"}, Level: LowestLevel},
		Grok:        {},
	} {
		r, _ := ByID(id)
		if got := *r.TextGeneration; !slices.Equal(got.Models, tg.Models) || got.Level != tg.Level {
			t.Errorf("%s: small model %+v, want %+v", id, got, tg)
		}
	}
	r, _ := ByID(LocalCommandRuntimeID(a))
	if len(r.TextGeneration.Models) != 0 || r.TextGeneration.Level != "" {
		t.Errorf("a local command writes with its default model: %+v", r.TextGeneration)
	}
	// A copy does not share the registry's entry.
	r, _ = ByID(ClaudeCode)
	r.TextGeneration.Models[0] = "changed"
	if again, _ := ByID(ClaudeCode); again.TextGeneration.Models[0] != "haiku" {
		t.Fatal("ByID must return a copy")
	}
}

// Every runtime, Pi included, can work in a folder the person picks; Pi, Claude Code and Codex can load the person's
// own CLI configuration. Every runtime offers Full access.
func TestWorkingFolderAndLocalConfigCapabilities(t *testing.T) {
	want := map[string][2]bool{Pi: {true, true}, ClaudeCode: {true, true}, Codex: {true, true}, Grok: {true, false}, Antigravity: {true, false}}
	for _, r := range All() {
		w, ok := want[r.ID]
		if !ok {
			continue
		}
		if c := r.Capabilities; c.WorkingDirectory != w[0] || c.LocalConfig != w[1] || !slices.Contains(c.PermissionModes, "full") {
			t.Errorf("%s: %+v", r.ID, c)
		}
	}
	cmd := LocalCommandRuntime(uuid.New(), "Mine", LocalCommand{Command: "/bin/true"})
	if c := cmd.Capabilities; !c.WorkingDirectory || c.LocalConfig || !slices.Contains(c.PermissionModes, "full") {
		t.Errorf("a local ACP command: %+v", c)
	}
}

// Grok, Antigravity and the local ACP commands decide by their own rules what to ask about; Claude Code and Codex ask
// about every action the mode does not allow, and so does Pi (through Loop Now's permission gate).
func TestPermissionAsksByOwnRules(t *testing.T) {
	want := map[string]bool{Pi: false, ClaudeCode: false, Codex: false, Grok: true, Antigravity: true}
	for id, own := range want {
		r, _ := ByID(id)
		if r.Capabilities.PermissionAsksByOwnRules != own {
			t.Errorf("%s: permissionAsksByOwnRules %v, want %v", id, r.Capabilities.PermissionAsksByOwnRules, own)
		}
	}
	if cmd := LocalCommandRuntime(uuid.New(), "Mine", LocalCommand{Command: "/bin/true"}); !cmd.Capabilities.PermissionAsksByOwnRules {
		t.Error("a local ACP command asks by its own rules")
	}
}

// Pi, Claude Code, Codex and Grok report the compactions their CLI does by itself; Antigravity and a local ACP command
// do not, so only their manual compactions can be counted.
func TestReportsAutoCompaction(t *testing.T) {
	want := map[string]bool{Pi: true, ClaudeCode: true, Codex: true, Grok: true, Antigravity: false}
	for id, reports := range want {
		r, _ := ByID(id)
		if r.Capabilities.ReportsAutoCompaction != reports {
			t.Errorf("%s: reportsAutoCompaction %v, want %v", id, r.Capabilities.ReportsAutoCompaction, reports)
		}
	}
	if cmd := LocalCommandRuntime(uuid.New(), "Mine", LocalCommand{Command: "/bin/true"}); cmd.Capabilities.ReportsAutoCompaction {
		t.Error("a local ACP command reports no automatic compactions")
	}
}

// Every runtime can use the person's Chrome through Loop Now's browser tools: Claude Code and Codex since stage 1,
// Pi, Grok, Antigravity and a local ACP command since stage 2.
func TestChromeCapability(t *testing.T) {
	for _, r := range All() {
		if !r.Capabilities.Chrome {
			t.Errorf("%s cannot use Chrome", r.ID)
		}
	}
	if cmd := LocalCommandRuntime(uuid.New(), "Mine", LocalCommand{Command: "/bin/true"}); !cmd.Capabilities.Chrome {
		t.Error("a local ACP command can use Chrome")
	}
}

// The permission modes each runtime offers: Pi, Claude Code, Codex, Grok and Antigravity all four, a local ACP command
// Supervised and Full access.
func TestPermissionModesPerRuntime(t *testing.T) {
	all := []string{"supervised", "accept_edits", "auto", "full"}
	want := map[string][]string{Pi: all, ClaudeCode: all, Codex: all, Antigravity: all, Grok: all}
	for id, modes := range want {
		r, _ := ByID(id)
		if !slices.Equal(r.Capabilities.PermissionModes, modes) {
			t.Errorf("%s: %v, want %v", id, r.Capabilities.PermissionModes, modes)
		}
	}
	cmd := LocalCommandRuntime(uuid.New(), "Mine", LocalCommand{Command: "/bin/true"})
	if !slices.Equal(cmd.Capabilities.PermissionModes, []string{"supervised", "full"}) {
		t.Errorf("a local ACP command: %v", cmd.Capabilities.PermissionModes)
	}
}

// A command typed at the start of a message reaches the CLI as text, and the CLI runs it by itself, in Pi, Claude Code
// and the ACP agents: a name the platform has not seen listed can go to them as typed. Codex takes a Skill only with
// its path from the list.
func TestTypedCommandsCapability(t *testing.T) {
	want := map[string]bool{Pi: true, ClaudeCode: true, Codex: false, Grok: true, Antigravity: true}
	for id, typed := range want {
		r, _ := ByID(id)
		if r.Capabilities.TypedCommands != typed {
			t.Errorf("%s: typedCommands %v, want %v", id, r.Capabilities.TypedCommands, typed)
		}
	}
	if cmd := LocalCommandRuntime(uuid.New(), "Mine", LocalCommand{Command: "/bin/true"}); !cmd.Capabilities.TypedCommands {
		t.Error("a local ACP command runs typed commands")
	}
}
