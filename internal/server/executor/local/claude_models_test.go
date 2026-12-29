package local

import (
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	"loop-now/internal/server/agentconfig"
	"loop-now/internal/server/executor"
	"loop-now/internal/server/modelcatalog"
	"loop-now/internal/testutil/claudemodels"
)

// claudeListing is what the fake Claude Code lists (see .fakeclaude-models.json there).
type claudeListing struct {
	Models  []claudemodels.Row `json:"models"`
	Sizes   map[string]int     `json:"sizes,omitempty"`
	Retired map[string]string  `json:"retired,omitempty"`
	Silent  string             `json:"silent,omitempty"`
}

func (h *claudeHarness) lists(l claudeListing) {
	h.t.Helper()
	b, err := json.Marshal(l)
	if err != nil {
		h.t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(h.realHome, ".fakeclaude-models.json"), b, 0o600); err != nil {
		h.t.Fatal(err)
	}
}

func newClaudeModelsHarness(t *testing.T) (*claudeHarness, string, string) {
	tmp := t.TempDir()
	h := newClaudeHarness(t, func(o *Options) {
		o.Passthrough = append(o.Passthrough, "FAKECLAUDE_CONTROL_LOG", "FAKECLAUDE_VERSION")
		o.TextTempDir = tmp
	})
	log := filepath.Join(t.TempDir(), "control.log")
	h.env["FAKECLAUDE_CONTROL_LOG"] = log
	return h, log, tmp
}

func controlLines(t *testing.T, log string) []string {
	t.Helper()
	b, err := os.ReadFile(log)
	if err != nil && !os.IsNotExist(err) {
		t.Fatal(err)
	}
	return strings.FieldsFunc(string(b), func(r rune) bool { return r == '\n' })
}

func asked(t *testing.T, log, subtype string) int {
	n := 0
	for _, l := range controlLines(t, log) {
		if strings.Contains(l, " "+subtype) {
			n++
		}
	}
	return n
}

func sizeOf(p modelcatalog.Provider, id string) int {
	for _, m := range p.Models {
		if m.ID == id {
			return m.ContextWindow
		}
	}
	return -1
}

// readClaudeModels reads the list once and returns every catalog it gave.
func (h *claudeHarness) readClaudeModels(ctx context.Context) ([]modelcatalog.Provider, error) {
	var out []modelcatalog.Provider
	err := h.e.ClaudeModels(ctx, func(p modelcatalog.Provider) { out = append(out, p) })
	return out, err
}

// Claude Code's models come from the claude on this computer: the list at once, then the same list with the size of each
// model, asked in the same process. A size is asked once per model and version of the CLI.
func TestClaudeModels(t *testing.T) {
	h, log, tmp := newClaudeModelsHarness(t)
	h.lists(claudeListing{Models: claudemodels.Recorded(t), Sizes: map[string]int{"claude-opus-4-6": 200000, "claude-haiku-4-5-20251001": 200000}})
	got, err := h.readClaudeModels(context.Background())
	if err != nil || len(got) != 2 || len(got[0].Models) != 18 || len(got[1].Models) != 18 {
		t.Fatalf("first read: %v, %+v", err, got)
	}
	if sizeOf(got[0], "opus") != 0 || sizeOf(got[1], "opus") != 1000000 || sizeOf(got[1], "claude-opus-4-6") != 200000 || sizeOf(got[1], "claude-haiku-4-5-20251001") != 200000 || sizeOf(got[1], "claude-sonnet-5") != 1000000 {
		t.Fatalf("sizes: %+v", got)
	}
	if n := asked(t, log, "get_context_usage"); n != 18 {
		t.Fatalf("one question per model: %d", n)
	}
	if asked(t, log, "set_model") != 0 {
		t.Fatal("set_model makes Claude Code send a model request; it is not used")
	}
	args := h.launches()
	if len(args) != 1 {
		t.Fatalf("one process: %v", args)
	}
	for _, flag := range []string{"-p", "--no-session-persistence", "--strict-mcp-config", "--disable-slash-commands"} {
		if !hasFlag(args[0], flag) {
			t.Errorf("missing argument %s", flag)
		}
	}
	if hasFlag(args[0], "--model") {
		t.Errorf("an unknown --model would be added to the list: %v", args[0])
	}
	if !strings.Contains(argValue(args[0], "--settings"), `"disableAllHooks":true`) || argValue(args[0], "--setting-sources") != "user" || argValue(args[0], "--mcp-config") != `{"mcpServers":{}}` {
		t.Errorf("no hooks, no MCP servers, the person's own settings and no project's: %v", args[0])
	}
	lines := controlLines(t, log)
	if !strings.HasSuffix(lines[len(lines)-1], " exit") {
		t.Errorf("the process ended by itself: %v", lines)
	}
	if left, _ := os.ReadDir(tmp); len(left) != 0 {
		t.Errorf("its folder is removed: %v", left)
	}
	if _, err := os.Stat(filepath.Join(h.realHome, ".claude")); !os.IsNotExist(err) {
		t.Errorf("no session file: %v", err)
	}

	got, err = h.readClaudeModels(context.Background())
	if err != nil || len(got) != 1 || sizeOf(got[0], "claude-opus-4-6") != 200000 || asked(t, log, "get_context_usage") != 18 {
		t.Fatalf("a second read has the sizes at once and asks none: %v, %d catalogs, %d questions", err, len(got), asked(t, log, "get_context_usage"))
	}
	rows := append(claudemodels.Recorded(t), claudemodels.Row{"value": "claude-opus-5-7", "resolvedModel": "claude-opus-5-7", "displayName": "Opus 5.7", "supportedEffortLevels": []string{"low"}, "supportsEffort": true})
	h.lists(claudeListing{Models: rows, Sizes: map[string]int{"claude-opus-5-7": 2000000}})
	if got, err = h.readClaudeModels(context.Background()); err != nil || len(got) != 2 || sizeOf(got[1], "claude-opus-5-7") != 2000000 || asked(t, log, "get_context_usage") != 19 {
		t.Fatalf("only a new model's size is asked: %v, %+v", err, got)
	}
	h.env["FAKECLAUDE_VERSION"] = "9.9.10"
	if got, err = h.readClaudeModels(context.Background()); err != nil || len(got) != 2 || sizeOf(got[1], "claude-opus-4-6") != 1000000 || asked(t, log, "get_context_usage") != 38 {
		t.Fatalf("another version of the CLI is asked again: %v, %d questions", err, asked(t, log, "get_context_usage"))
	}
}

// A signed-out Claude Code lists what anybody could have, and one that is too old lists nothing: neither is the
// account's list.
func TestClaudeModelsWithoutAList(t *testing.T) {
	h, _, _ := newClaudeModelsHarness(t)
	if got, err := h.readClaudeModels(context.Background()); err == nil || len(got) != 0 || !strings.Contains(err.Error(), "does not list") {
		t.Fatalf("too old: %v %+v", err, got)
	}
	h.lists(claudeListing{Models: claudemodels.Recorded(t)[:5]})
	if err := os.WriteFile(filepath.Join(h.realHome, ".fakeclaude-logged-out"), nil, 0o600); err != nil {
		t.Fatal(err)
	}
	if got, err := h.readClaudeModels(context.Background()); err == nil || len(got) != 0 || !strings.Contains(err.Error(), "not logged in") {
		t.Fatalf("signed out: %v %+v", err, got)
	}
	missing := newClaudeHarness(t, func(o *Options) { o.ClaudeBin = filepath.Join(t.TempDir(), "claude") })
	if got, err := missing.readClaudeModels(context.Background()); err == nil || len(got) != 0 {
		t.Fatalf("not installed: %v %+v", err, got)
	}
}

// A Claude Code that does not answer does not hold the read up for good, and is ended.
func TestClaudeModelsOfASilentCLI(t *testing.T) {
	h, log, _ := newClaudeModelsHarness(t)
	h.lists(claudeListing{Models: claudemodels.Recorded(t), Silent: "sizes"})
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	got, err := h.readClaudeModels(ctx)
	if err != nil || len(got) != 1 || len(got[0].Models) != 18 || sizeOf(got[0], "opus") != 0 || asked(t, log, "get_context_usage") != 1 {
		t.Fatalf("the list stays without sizes: %v %+v", err, got)
	}
	h.lists(claudeListing{Models: claudemodels.Recorded(t), Silent: "initialize"})
	ctx, cancel = context.WithTimeout(context.Background(), time.Second)
	defer cancel()
	if got, err = h.readClaudeModels(ctx); err == nil || len(got) != 0 {
		t.Fatalf("no list: %v %+v", err, got)
	}
}

// An Agent set to a version runs on it, and one set to a version Claude Code has retired does not run on another one in
// its place without a word: neither in a new process nor by a switch in place. A name that follows the newest version
// is not held to one.
func TestClaudeRunsTheVersionAskedFor(t *testing.T) {
	h, log, _ := newClaudeModelsHarness(t)
	h.lists(claudeListing{Models: claudemodels.Recorded(t), Retired: map[string]string{"claude-opus-4-1": "claude-opus-5-6"}})
	id := h.claudeAgent(func(s *agentconfig.Snapshot) { s.ModelID = "claude-opus-5-5" })
	if res, _ := h.exec(id, "fake:model"); res.Text != "model=claude-opus-5-5 effort=high" {
		t.Fatalf("a version: %+v", res)
	}
	refused := func(why string) {
		t.Helper()
		launches := len(h.launches())
		res, _ := h.exec(id, "fake:model")
		if res.Outcome != executor.OutcomeFailed || res.ErrorCode != executor.ErrModelNotListed || res.Text != "" ||
			!strings.Contains(res.ErrorMessage, "claude-opus-4-1") || !strings.Contains(res.ErrorMessage, "claude-opus-5-6") {
			t.Fatalf("%s: %+v", why, res)
		}
		if h.claudePid(id) != 0 || len(h.launches()) != launches+1 {
			t.Fatalf("%s: a process stays (%d), %d launches", why, h.claudePid(id), len(h.launches()))
		}
	}
	h.src.updateModel(id, func(s *agentconfig.Snapshot) { s.ModelID = "claude-opus-4-1" })
	refused("switched in place")
	refused("in a new process")
	h.src.updateModel(id, func(s *agentconfig.Snapshot) { s.ModelID = "opus" })
	before := asked(t, log, "get_settings")
	if res, _ := h.exec(id, "fake:model"); res.Text != "model=claude-opus-fake effort=high" {
		t.Fatalf("a name: %+v", res)
	}
	if res, _ := h.exec(id, "fake:history"); res.Text != "history=2" {
		t.Fatalf("the refused messages are not in the session, which goes on: %+v", res)
	}
	if asked(t, log, "get_settings") != before {
		t.Fatal("a name is not checked")
	}
	if !slices.Contains(h.launches()[len(h.launches())-1], "opus") {
		t.Fatalf("started with --model opus: %v", h.launches())
	}
}
