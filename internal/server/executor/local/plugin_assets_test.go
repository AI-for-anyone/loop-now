package local

import (
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"github.com/google/uuid"

	"loop-now/internal/server/executor"
	"loop-now/internal/server/modelcatalog"
	"loop-now/internal/server/pluginhost"
	"loop-now/internal/testutil/fakeacpbin"
)

// Nothing from plugins reaches Pi (plugins have only a platform side since 2026-11-28): Pi starts with only the
// platform's own arguments, PATH and variables, and what an earlier version left in the Agent directory is removed
// first: the plugin MCP servers' mcp.json and claude-mcp.json, and the recorded links to a plugin provider's
// subscription account (only the links; what they point to is not touched), and the whole Pi directory older versions
// kept for the Agent.
func TestNoPluginAssetsReachPi(t *testing.T) {
	h := newHarness(t, nil, "")
	dumpPath := filepath.Join(t.TempDir(), "dump.json")
	h.env["FAKEPI_DUMP"] = dumpPath
	id := h.agent(nil)
	d := h.e.dirs(id)
	if err := d.ensure(); err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(d.pi, 0o700); err != nil {
		t.Fatal(err)
	}
	old := `{"mcpServers":{"playwright-browser":{"command":"node","args":["/p/playwright/mcp/launch.mjs"]}}}`
	for _, f := range []string{piMCPFile(d), d.claudeMCP} {
		if err := os.WriteFile(f, []byte(old), 0o600); err != nil {
			t.Fatal(err)
		}
	}
	state := t.TempDir()
	if err := os.WriteFile(filepath.Join(state, "auth.json"), []byte(`{"grok-cli":{}}`), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(filepath.Join(state, ".pi", "grok-cli"), 0o700); err != nil {
		t.Fatal(err)
	}
	links := []string{filepath.Join(d.pi, "auth.json"), filepath.Join(d.home, ".pi", "grok-cli")}
	if err := os.Symlink(filepath.Join(state, "auth.json"), links[0]); err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(filepath.Join(d.home, ".pi"), 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(filepath.Join(state, ".pi", "grok-cli"), links[1]); err != nil {
		t.Fatal(err)
	}
	record, _ := json.Marshal(links)
	if err := os.WriteFile(filepath.Join(d.root, providerLinksFile), record, 0o600); err != nil {
		t.Fatal(err)
	}

	if res, _ := h.exec(id, "hi"); res.Outcome != executor.OutcomeCompleted {
		t.Fatalf("run: %+v", res)
	}
	got := readDump(t, dumpPath)
	for _, a := range got.Args {
		if a == "-e" || a == "builtin:mcp" || a == "--mcp-config" || strings.Contains(a, "/p/") {
			t.Fatalf("Pi should get no plugin arguments: %v", got.Args)
		}
	}
	if skills := argValues(got.Args, "--skill"); len(skills) != 1 || filepath.Dir(skills[0]) != d.skills {
		t.Fatalf("only the platform's own Skill directory: %v", got.Args)
	}
	if got.Env["PATH"] != "/usr/bin:/bin:/usr/sbin:/sbin:"+filepath.Dir(h.e.o.PiBin) {
		t.Fatalf("PATH: %q", got.Env["PATH"])
	}
	for k := range got.Env {
		if strings.HasPrefix(k, "LOOP_NOW_PLUGIN_") || strings.HasPrefix(k, "LOOP_NOW_ACCOUNT") {
			t.Fatalf("plugin variable %s reached Pi", k)
		}
	}
	for _, f := range []string{piMCPFile(d), d.claudeMCP, filepath.Join(d.root, providerLinksFile), links[0], links[1], d.pi} {
		if _, err := os.Lstat(f); !os.IsNotExist(err) {
			t.Fatalf("%s should be removed: %v", f, err)
		}
	}
	if b, err := os.ReadFile(filepath.Join(state, "auth.json")); err != nil || string(b) != `{"grok-cli":{}}` {
		t.Fatalf("what the link pointed to should not be touched: %s %v", b, err)
	}
}

func argValues(args []string, flag string) []string {
	var out []string
	for i, a := range args {
		if a == flag && i+1 < len(args) {
			out = append(out, args[i+1])
		}
	}
	return out
}

type blockingHooks struct {
	events []map[string]any
	block  bool
}

func (b *blockingHooks) Hook(_ context.Context, kind pluginhost.Kind, event map[string]any, _ *uuid.UUID) (pluginhost.Outcome, error) {
	b.events = append(b.events, event)
	return pluginhost.Outcome{Blocked: b.block, Plugin: "guard", Reason: "Under maintenance"}, nil
}

// When run.before_start blocks, this turn fails with plugin_blocked and Pi is not started; when it allows, the run goes
// ahead as usual. The event carries the source and the triggering message.
func TestRunBeforeStartHook(t *testing.T) {
	hooks := &blockingHooks{block: true}
	h := newHarness(t, func(o *Options) { o.Hooks = hooks }, "")
	id := h.agent(nil)
	msg := uuid.New()
	res, err := h.e.Execute(context.Background(), executor.Request{AgentID: id, RunID: uuid.Must(uuid.NewV7()), Message: "hi", Origin: "console", MessageID: msg}, newSink())
	if err != nil || res.Outcome != executor.OutcomeFailed || res.ErrorCode != executor.ErrPluginBlocked || !strings.Contains(res.ErrorMessage, "guard") || !strings.Contains(res.ErrorMessage, "Under maintenance") {
		t.Fatalf("blocked: %+v %v", res, err)
	}
	if h.pid(id) != 0 {
		t.Fatal("Pi should not start when blocked")
	}
	if ev := hooks.events[0]; ev["type"] != "run.before_start" || ev["origin"] != "console" || ev["messageId"] != msg {
		t.Fatalf("event: %v", ev)
	}
	hooks.block = false
	if res, _ := h.exec(id, "hi"); res.Outcome != executor.OutcomeCompleted {
		t.Fatalf("should run as usual once allowed: %+v", res)
	}
}

// A dialog Pi sends during a turn (nothing Loop Now loads into Pi should send one any more) is answered as cancelled
// right away, and the turn goes on to its reply.
func TestExtensionDialogIsCancelled(t *testing.T) {
	h := newHarness(t, nil, "")
	id := h.agent(nil)
	for _, method := range []string{"select", "confirm", "input"} {
		if res, _ := h.exec(id, "!ask="+method); res.Outcome != executor.OutcomeCompleted || res.Text != "answer cancelled" {
			t.Fatalf("%s: %+v", method, res)
		}
	}
}

// An Agent whose model provider no runtime's CLI lists (one a plugin registered before 2026-11-28, or one the Pi on this
// computer does not have) fails its turn with model_not_listed and a message that names Pi and asks for another model,
// and Pi does not start; a live process is not counted as restarting with the next message, which fails first.
func TestNotListedProviderRunAsksForAnotherModel(t *testing.T) {
	h := newHarness(t, nil, "")
	id := h.agent(nil)
	if res, _ := h.exec(id, "hi"); res.Outcome != executor.OutcomeCompleted {
		t.Fatalf("first turn: %+v", res)
	}
	h.src.mu.Lock()
	h.src.snapshotErr = &modelcatalog.NotListedError{Provider: "pi-grok-cli", ModelID: "grok-4"}
	h.src.mu.Unlock()
	if restart, err := h.e.RestartOnNextMessage(context.Background(), id); err != nil || restart {
		t.Fatalf("the next message fails before it reaches the process, so it does not restart it: %v %v", restart, err)
	}
	if err := h.e.Release(context.Background(), id); err != nil {
		t.Fatal(err)
	}
	res, _ := h.exec(id, "hi")
	if res.Outcome != executor.OutcomeFailed || res.ErrorCode != executor.ErrModelNotListed ||
		res.ErrorMessage != "Pi does not list pi-grok-cli/grok-4 right now; try again shortly or choose another model." {
		t.Fatalf("result: %+v", res)
	}
	if h.pid(id) != 0 {
		t.Fatal("Pi should not start")
	}
}

// An Agent whose model its runtime's CLI (installed here) has not listed lately fails its turn with model_not_listed and
// a message that names the runtime and the model, and the runtime does not start; a live process is not counted as
// restarting with the next message, which fails first.
func TestModelNotListedRunNamesTheRuntimeAndModel(t *testing.T) {
	h := newHarness(t, func(o *Options) {
		o.AntigravityBin = fakeacpbin.Path(t)
		o.Passthrough = append(o.Passthrough, "FAKEACP_FLAVOR")
	}, "")
	h.env["FAKEACP_FLAVOR"] = "agy"
	id := h.agent(nil)
	if res, _ := h.exec(id, "hi"); res.Outcome != executor.OutcomeCompleted {
		t.Fatalf("first turn: %+v", res)
	}
	h.src.mu.Lock()
	h.src.snapshotErr = &modelcatalog.NotListedError{Provider: "antigravity-cli", ModelID: "gemini-4-neon"}
	h.src.mu.Unlock()
	if restart, err := h.e.RestartOnNextMessage(context.Background(), id); err != nil || restart {
		t.Fatalf("the next message fails before it reaches the process, so it does not restart it: %v %v", restart, err)
	}
	if err := h.e.Release(context.Background(), id); err != nil {
		t.Fatal(err)
	}
	res, _ := h.exec(id, "hi")
	if res.Outcome != executor.OutcomeFailed || res.ErrorCode != executor.ErrModelNotListed ||
		res.ErrorMessage != "Antigravity does not list gemini-4-neon right now; try again shortly or choose another model." {
		t.Fatalf("result: %+v", res)
	}
	if h.pid(id) != 0 {
		t.Fatal("the runtime should not start")
	}
}
