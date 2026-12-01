package local

import (
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"

	"loop-now/internal/server/agentconfig"
	"loop-now/internal/server/executor"
	"loop-now/internal/server/store"
)

// restartsNext asks whether the Agent's next message restarts its process.
func (h *harness) restartsNext(id uuid.UUID) bool {
	h.t.Helper()
	restart, err := h.e.RestartOnNextMessage(context.Background(), id)
	if err != nil {
		h.t.Fatal(err)
	}
	return restart
}

func level(s string) *string { return &s }

// Claude Code switches the model (control request set_model) and the effort (apply_flag_settings effortLevel; a level
// it has no effort for goes back to the model's default) in its live process: the next turn runs on them, the session
// goes on, and the turn is reported with the new choice. A change of anything else still restarts the process.
func TestClaudeSwitchesModelInPlace(t *testing.T) {
	h := newClaudeHarness(t, nil)
	id := h.claudeAgent(nil)
	if res, _ := h.exec(id, "hello"); res.Outcome != executor.OutcomeCompleted {
		t.Fatalf("first turn: %+v", res)
	}
	pid := h.claudePid(id)
	for _, c := range []struct {
		name   string
		change func(s *agentconfig.Snapshot)
		want   string
	}{
		{"model", func(s *agentconfig.Snapshot) { s.ModelID = "haiku" }, "model=claude-haiku-fake effort=high"},
		{"thinking level", func(s *agentconfig.Snapshot) { s.ThinkingLevel = level("low") }, "model=claude-haiku-fake effort=low"},
		{"a level with no effort", func(s *agentconfig.Snapshot) { s.ThinkingLevel = level("off") }, "model=claude-haiku-fake effort="},
		{"model and level", func(s *agentconfig.Snapshot) { s.ModelID, s.ThinkingLevel = "opus", level("max") }, "model=claude-opus-fake effort=max"},
	} {
		h.src.updateModel(id, c.change)
		if h.restartsNext(id) {
			t.Fatalf("%s: the composer is told the next message restarts", c.name)
		}
		res, sink := h.exec(id, "fake:model")
		if res.Text != c.want || h.claudePid(id) != pid || len(h.launches()) != 1 {
			t.Fatalf("%s: %q on pid %d (was %d), %d launches", c.name, res.Text, h.claudePid(id), pid, len(h.launches()))
		}
		h.src.mu.Lock()
		want := *h.src.snaps[id]
		h.src.mu.Unlock()
		if sink.selection.ModelID != want.ModelID || *sink.selection.ThinkingLevel != *want.ThinkingLevel || res.ConfigVersion != want.ConfigVersion {
			t.Fatalf("%s: the turn is reported as %+v, version %d", c.name, sink.selection, res.ConfigVersion)
		}
	}
	if res, _ := h.exec(id, "fake:history"); res.Text != "history=5" {
		t.Fatalf("the session goes on: %q", res.Text)
	}
	if reused := h.obs.eventsOf(id, store.EventPiReused); len(reused) != 5 {
		t.Fatalf("every later turn reuses the process: %d", len(reused))
	}

	// A change that needs a restart, together with a model change, restarts with both.
	h.src.update(id, func(s *agentconfig.Snapshot) { s.ModelID, s.PermissionMode = "sonnet", executor.ModeSupervised })
	if !h.restartsNext(id) {
		t.Fatal("a new permission mode restarts the process")
	}
	if res, _ := h.exec(id, "fake:model"); res.Text != "model=claude-sonnet-fake effort=max" || h.claudePid(id) == pid || len(h.launches()) != 2 ||
		argValue(h.launches()[1], "--model") != "sonnet" || argValue(h.launches()[1], "--resume") == "" {
		t.Fatalf("restart: %q, launches %v", res.Text, h.launches())
	}
}

// A switch Claude Code refuses restarts the process with the new model instead, and the message goes through.
func TestClaudeRefusedSwitchRestarts(t *testing.T) {
	h := newClaudeHarness(t, func(o *Options) { o.Passthrough = append(o.Passthrough, "FAKECLAUDE_REFUSE_SWITCH") })
	h.env["FAKECLAUDE_REFUSE_SWITCH"] = "1"
	id := h.claudeAgent(nil)
	h.exec(id, "hello")
	pid := h.claudePid(id)
	h.src.updateModel(id, func(s *agentconfig.Snapshot) { s.ModelID = "haiku" })
	res, _ := h.exec(id, "fake:model")
	if res.Outcome != executor.OutcomeCompleted || res.Text != "model=claude-haiku-fake effort=high" || h.claudePid(id) == pid || len(h.launches()) != 2 {
		t.Fatalf("after a refused switch: %+v, %d launches", res, len(h.launches()))
	}
	if !strings.Contains(h.logs.String(), "restarting") {
		t.Fatalf("the refused switch is logged: %s", h.logs.String())
	}
	if starts := h.obs.eventsOf(id, store.EventPiStarted); len(starts) != 2 || starts[1].ev.Data["reason"] != stopConfigChanged {
		t.Fatalf("the restart is recorded as for a config change: %+v", starts)
	}
	if res, _ := h.exec(id, "fake:history"); res.Text != "history=2" {
		t.Fatalf("the session goes on after the restart: %q", res.Text)
	}
}

// A change made while a turn runs applies to the next turn: the running one finishes on the model it started with.
func TestClaudeSwitchDuringATurnAppliesNext(t *testing.T) {
	h := newClaudeHarness(t, nil)
	id := h.claudeAgent(nil)
	h.exec(id, "hello")
	pid := h.claudePid(id)
	type out struct {
		res  executor.Result
		sink *recSink
	}
	done := make(chan out, 1)
	go func() {
		res, sink := h.exec(id, "fake:wait 400ms")
		done <- out{res, sink}
	}()
	deadline := time.Now().Add(5 * time.Second)
	for {
		h.e.mu.Lock()
		p := h.e.procs[id]
		h.e.mu.Unlock()
		if p != nil && p.curRun.Load() != nil {
			break
		}
		if time.Now().After(deadline) {
			t.Fatal("the turn did not start")
		}
		time.Sleep(5 * time.Millisecond)
	}
	h.src.updateModel(id, func(s *agentconfig.Snapshot) { s.ModelID = "haiku" })
	first := <-done
	if first.res.Text != "waited" || first.sink.selection.ModelID != "sonnet" {
		t.Fatalf("the running turn finishes on its model: %+v %+v", first.res, first.sink.selection)
	}
	if res, sink := h.exec(id, "fake:model"); res.Text != "model=claude-haiku-fake effort=high" || sink.selection.ModelID != "haiku" || h.claudePid(id) != pid {
		t.Fatalf("the next turn runs on the new model in the same process: %q %+v", res.Text, sink.selection)
	}
}

// Codex takes the model and effort with every turn, so a change of either reaches the next turn of the live
// app-server, and its usage is recorded under the model the turn ran on. A level with no effort cannot clear the one
// an earlier turn set, so that change restarts the process.
func TestCodexSwitchesModelInPlace(t *testing.T) {
	h := newCodexHarness(t, nil)
	id := h.codexAgent(nil)
	h.exec(id, "hello")
	pid := h.pid(id)
	h.src.updateModel(id, func(s *agentconfig.Snapshot) { s.ModelID, s.ThinkingLevel = "gpt-mini", level("low") })
	if h.restartsNext(id) {
		t.Fatal("a model change does not restart Codex")
	}
	res, _ := h.exec(id, "fake:config")
	var cfg struct{ Model, Effort any }
	if err := json.Unmarshal([]byte(res.Text), &cfg); err != nil || cfg.Model != "gpt-mini" || cfg.Effort != "low" || h.pid(id) != pid || len(h.starts()) != 1 {
		t.Fatalf("the next turn's settings: %s %v, %d starts", res.Text, err, len(h.starts()))
	}
	h.exec(id, "fake:usage")
	if u := h.obs.usageOf(id); len(u) == 0 || u[len(u)-1].u.Model != "gpt-mini" {
		t.Fatalf("usage names the model the turn ran on: %+v", u)
	}
	if res, _ := h.exec(id, "fake:history"); res.Text != "history=3" {
		t.Fatalf("the thread goes on: %q", res.Text)
	}
	h.src.updateModel(id, func(s *agentconfig.Snapshot) { s.ThinkingLevel = level("off") })
	if !h.restartsNext(id) {
		t.Fatal("clearing the effort restarts Codex")
	}
	res, _ = h.exec(id, "fake:config")
	if err := json.Unmarshal([]byte(res.Text), &cfg); err != nil || cfg.Effort != nil || h.pid(id) == pid || len(h.starts()) != 2 {
		t.Fatalf("after the restart: %s %v", res.Text, err)
	}
}

// Grok switches the model and the effort in its live session with session/set_config_option, as Grok 2.0.5 documents;
// an answer that does not show the new value, a refusal, or a level with no effort restart the process instead.
func TestGrokSwitchesModelInPlace(t *testing.T) {
	h := newACPHarness(t, "grok", func(o *Options) {
		o.Passthrough = append(o.Passthrough, "FAKEACP_REFUSE_SWITCH", "FAKEACP_IGNORE_SWITCH")
	})
	flags := t.TempDir()
	for _, env := range []string{"FAKEACP_REFUSE_SWITCH", "FAKEACP_IGNORE_SWITCH"} {
		h.env[env] = filepath.Join(flags, env)
	}
	id := h.acpAgent(nil)
	h.exec(id, "hello")
	pid := h.pid(id)
	config := func() (model, effort string) {
		t.Helper()
		res, _ := h.exec(id, "fake:config")
		var cfg struct{ Model, Effort string }
		if err := json.Unmarshal([]byte(res.Text), &cfg); err != nil {
			t.Fatal(res.Text, err)
		}
		return cfg.Model, cfg.Effort
	}
	h.src.updateModel(id, func(s *agentconfig.Snapshot) { s.ModelID = "fake-2" })
	if h.restartsNext(id) {
		t.Fatal("a model change does not restart Grok")
	}
	if m, e := config(); m != "fake-2" || e != "high" || h.pid(id) != pid || len(h.starts()) != 1 {
		t.Fatalf("model switched in place: %s %s, %d starts", m, e, len(h.starts()))
	}
	h.src.updateModel(id, func(s *agentconfig.Snapshot) { s.ThinkingLevel = level("low") })
	if m, e := config(); m != "fake-2" || e != "low" || h.pid(id) != pid || len(h.starts()) != 1 {
		t.Fatalf("effort switched in place: %s %s, %d starts", m, e, len(h.starts()))
	}
	if res, _ := h.exec(id, "fake:history"); res.Text != "history=3" {
		t.Fatalf("the session goes on: %q", res.Text)
	}

	h.src.updateModel(id, func(s *agentconfig.Snapshot) { s.ThinkingLevel = level("off") })
	if !h.restartsNext(id) {
		t.Fatal("Grok cannot clear its effort in place")
	}
	if m, e := config(); m != "fake-2" || e != "" || len(h.starts()) != 2 {
		t.Fatalf("a level with no effort restarts: %s %q, %d starts", m, e, len(h.starts()))
	}

	for _, env := range []string{"FAKEACP_IGNORE_SWITCH", "FAKEACP_REFUSE_SWITCH"} {
		flag := filepath.Join(flags, env)
		if err := os.WriteFile(flag, nil, 0o600); err != nil {
			t.Fatal(err)
		}
		before := len(h.starts())
		h.exec(id, "hi") // the process has run a prompt
		h.src.updateModel(id, func(s *agentconfig.Snapshot) {
			s.ModelID = map[string]string{"fake-1": "fake-2", "fake-2": "fake-1"}[s.ModelID]
		})
		h.src.mu.Lock()
		want := h.src.snaps[id].ModelID
		h.src.mu.Unlock()
		if m, _ := config(); m != want || len(h.starts()) != before+1 {
			t.Fatalf("%s: the switch falls back to a restart: %s, %d starts", env, m, len(h.starts()))
		}
		if err := os.Remove(flag); err != nil {
			t.Fatal(err)
		}
	}
}

// Antigravity switches its session to the id agy lists for the model at the level (session/set_model), for a change of
// model and of level alike, without a restart; a refused switch restarts the process.
func TestAntigravitySwitchesModelInPlace(t *testing.T) {
	h := newACPHarness(t, "agy", func(o *Options) { o.Passthrough = append(o.Passthrough, "FAKEACP_REFUSE_SWITCH") })
	refuse := filepath.Join(t.TempDir(), "refuse")
	h.env["FAKEACP_REFUSE_SWITCH"] = refuse
	id := h.acpAgent(nil)
	h.exec(id, "hello")
	pid := h.pid(id)
	model := func() string {
		t.Helper()
		res, _ := h.exec(id, "fake:config")
		var cfg struct{ Model string }
		if err := json.Unmarshal([]byte(res.Text), &cfg); err != nil {
			t.Fatal(res.Text, err)
		}
		return cfg.Model
	}
	h.src.updateModel(id, func(s *agentconfig.Snapshot) { s.ThinkingLevel = level("low") })
	if h.restartsNext(id) {
		t.Fatal("a level change does not restart Antigravity")
	}
	if m := model(); m != "fake-low" || h.pid(id) != pid || len(h.starts()) != 1 {
		t.Fatalf("level switched in place: %s, %d starts", m, len(h.starts()))
	}
	h.src.updateModel(id, func(s *agentconfig.Snapshot) { s.ModelID = "fake2" })
	if m := model(); m != "fake2-low" || h.pid(id) != pid || len(h.starts()) != 1 {
		t.Fatalf("model switched in place: %s, %d starts", m, len(h.starts()))
	}
	if err := os.WriteFile(refuse, nil, 0o600); err != nil {
		t.Fatal(err)
	}
	h.src.updateModel(id, func(s *agentconfig.Snapshot) { s.ModelID = "fake" })
	if m := model(); m != "fake-low" || h.pid(id) == pid || len(h.starts()) != 2 {
		t.Fatalf("a refused switch restarts: %s, %d starts", m, len(h.starts()))
	}
	if res, _ := h.exec(id, "fake:history"); res.Text != "history=4" {
		t.Fatalf("the session goes on: %q", res.Text)
	}
}

// Pi switches the model with set_model and takes the thinking level before every turn, so neither restarts it; the
// service tier is given at start, so a change of it does; a model Pi refuses restarts it with that model.
func TestPiSwitchesModelInPlace(t *testing.T) {
	h := newHarness(t, func(o *Options) { o.Passthrough = append(o.Passthrough, "FAKEPI_REFUSE_SET_MODEL") }, "")
	refuse := filepath.Join(t.TempDir(), "refuse")
	h.env["FAKEPI_REFUSE_SET_MODEL"] = refuse
	id := h.agent(func(s *agentconfig.Snapshot) { s.ThinkingLevel = level("high") })
	h.exec(id, "hello")
	pid := h.pid(id)
	h.src.updateModel(id, func(s *agentconfig.Snapshot) { s.ModelID, s.ThinkingLevel = "claude-y", level("low") })
	if h.restartsNext(id) {
		t.Fatal("a model change does not restart Pi")
	}
	if res, sink := h.exec(id, "!model"); res.Text != "model=anthropic/claude-y thinking=low" || h.pid(id) != pid || sink.selection.ModelID != "claude-y" {
		t.Fatalf("model switched in place: %q, pid %d (was %d)", res.Text, h.pid(id), pid)
	}
	if err := os.WriteFile(refuse, nil, 0o600); err != nil {
		t.Fatal(err)
	}
	h.src.updateModel(id, func(s *agentconfig.Snapshot) { s.ModelID = "claude-z" })
	if res, _ := h.exec(id, "!model"); res.Text != "model=anthropic/claude-z thinking=low" || h.pid(id) == pid {
		t.Fatalf("a refused model restarts with it: %q", res.Text)
	}
	h.src.updateModel(id, func(s *agentconfig.Snapshot) { s.ServiceTier = level("priority") })
	if !h.restartsNext(id) {
		t.Fatal("a service tier change restarts Pi")
	}
	h.src.updateModel(id, func(s *agentconfig.Snapshot) { s.ServiceTier, s.Provider = nil, "openai" })
	if !h.restartsNext(id) {
		t.Fatal("a provider change restarts Pi")
	}
}

// Background tasks keep running across a switch of model: the process stays, so nothing stops them.
func TestModelSwitchKeepsBackgroundTasks(t *testing.T) {
	obs := &bgObs{}
	h := newHarness(t, func(o *Options) { o.Observer = obs }, "")
	id := h.agent(nil)
	h.exec(id, "hi")
	p := startTask(t, h, id, "a")
	h.src.updateModel(id, func(s *agentconfig.Snapshot) { s.ModelID = "claude-y" })
	if h.restartsNext(id) {
		t.Fatal("a model change does not restart the process")
	}
	h.exec(id, "again")
	h.e.mu.Lock()
	same := h.e.procs[id] == p
	h.e.mu.Unlock()
	if !same || lastReport(t, obs, "a").Status != executor.BackgroundRunning {
		t.Fatalf("the process and its task go on: same process %v, %+v", same, lastReport(t, obs, "a"))
	}
}
