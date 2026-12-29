package local

import (
	"context"
	"os"
	"path/filepath"
	"sync/atomic"
	"testing"
	"time"

	"github.com/google/uuid"

	"loop-now/internal/server/agentconfig"
	"loop-now/internal/server/agentruntime"
	"loop-now/internal/server/executor"
	"loop-now/internal/server/modelcatalog"
	"loop-now/internal/server/store"
	"loop-now/internal/testutil/fakeacpbin"
	"loop-now/internal/testutil/fakeclaudebin"
	"loop-now/internal/testutil/fakecodexbin"
	"loop-now/internal/testutil/fakepibin"
	"loop-now/internal/testutil/fakerelease"
)

// cliRuntime is a runtime whose process lives on between turns, as the update tests drive it: its fake CLI laid out as
// releases of two versions behind a link, the harness running it from that link, and the messages its fake answers with
// the version the process plays and with the session's history.
type cliRuntime struct {
	name     string
	versions [2]string
	start    func(t *testing.T, versions [2]string) (*harness, uuid.UUID, *fakerelease.CLI)
	version  string // the fake replies version=<v>
	history  string // the fake replies history=<earlier turns of its session>; empty when it has no such reply (Pi)
}

func cliRuntimes() []cliRuntime {
	return []cliRuntime{
		{name: "codex", versions: [2]string{"0.172.0", "0.177.3"}, version: "fake:version", history: "fake:history",
			start: func(t *testing.T, vs [2]string) (*harness, uuid.UUID, *fakerelease.CLI) {
				cli := fakerelease.New(t, fakecodexbin.Path(t), "codex", vs[:]...)
				h := newCodexHarness(t, func(o *Options) { o.CodexBin = cli.Path })
				return h.harness, h.codexAgent(nil), cli
			}},
		{name: "grok", versions: [2]string{"1.0.88", "1.0.95"}, version: "fake:version", history: "fake:history",
			start: func(t *testing.T, vs [2]string) (*harness, uuid.UUID, *fakerelease.CLI) {
				cli := fakerelease.New(t, fakeacpbin.Path(t), "grok", vs[:]...)
				h := newACPHarness(t, "grok", func(o *Options) { o.GrokBin = cli.Path })
				return h.harness, h.acpAgent(nil), cli
			}},
		{name: "agy", versions: [2]string{"1.5.14", "1.5.20"}, version: "fake:version", history: "fake:history",
			start: func(t *testing.T, vs [2]string) (*harness, uuid.UUID, *fakerelease.CLI) {
				cli := fakerelease.New(t, fakeacpbin.Path(t), "agy", vs[:]...)
				h := newACPHarness(t, "agy", func(o *Options) { o.AntigravityBin = cli.Path })
				return h.harness, h.acpAgent(nil), cli
			}},
		{name: "pi", versions: [2]string{"1.5.1", "1.6.0"}, version: "!version",
			start: func(t *testing.T, vs [2]string) (*harness, uuid.UUID, *fakerelease.CLI) {
				cli := fakerelease.New(t, fakepibin.Path(t), "pi", vs[:]...)
				h := newHarness(t, func(o *Options) { o.PiBin = cli.Path }, "")
				return h, h.agent(nil), cli
			}},
		{name: "claude", versions: [2]string{"2.1.332", "2.1.333"}, version: "fake:version", history: "fake:history",
			start: func(t *testing.T, vs [2]string) (*harness, uuid.UUID, *fakerelease.CLI) {
				cli := fakerelease.New(t, fakeclaudebin.Path(t), "claude", vs[:]...)
				h := newClaudeHarness(t, func(o *Options) { o.ClaudeBin = cli.Path })
				return h.harness, h.claudeAgent(nil), cli
			}},
	}
}

// sessionOf is the session reference last recorded for the Agent.
func (h *harness) sessionOf(id uuid.UUID) string {
	h.src.mu.Lock()
	defer h.src.mu.Unlock()
	return h.src.recorded[id]
}

// reasons are the reasons of the Agent's process events of type typ, in order.
func (h *harness) reasons(id uuid.UUID, typ string) []any {
	var out []any
	for _, e := range h.obs.eventsOf(id, typ) {
		out = append(out, e.ev.Data["reason"])
	}
	return out
}

// After the CLI updates itself (the link on the PATH moves to a new release), the next message stops the idle process
// still running the old release and starts one on the new release, continuing the same session; the turn names both
// versions and the process events say why. Nothing changed means no restart, before and after.
func TestIdleProcessRestartsOnUpdatedCLI(t *testing.T) {
	for _, rt := range cliRuntimes() {
		t.Run(rt.name, func(t *testing.T) {
			h, id, cli := rt.start(t, rt.versions)
			from, to := rt.versions[0], rt.versions[1]
			for range 2 {
				res, sink := h.exec(id, rt.version)
				if res.Outcome != executor.OutcomeCompleted || res.Text != "version="+from || sink.selection.CLIUpdate != nil {
					t.Fatalf("on %s: %+v %+v", from, res, sink.selection)
				}
			}
			pid := h.pid(id)
			session := h.sessionOf(id)
			if session == "" || len(h.obs.eventsOf(id, store.EventPiStarted)) != 1 {
				t.Fatalf("one process with a session: %q, %d starts", session, len(h.obs.eventsOf(id, store.EventPiStarted)))
			}

			cli.Update(to)
			res, sink := h.exec(id, rt.version)
			if res.Outcome != executor.OutcomeCompleted || res.Text != "version="+to || h.pid(id) == pid {
				t.Fatalf("the turn after the update runs on %s in a new process: %+v (pid %d, was %d)", to, res, h.pid(id), pid)
			}
			if u := sink.selection.CLIUpdate; u == nil || u.FromVersion != from || u.ToVersion != to {
				t.Fatalf("the turn names the update: %+v", sink.selection.CLIUpdate)
			}
			if got := h.reasons(id, store.EventPiStopped); len(got) != 1 || got[0] != stopCLIUpdated {
				t.Fatalf("the old process is stopped for the update: %v", got)
			}
			if got := h.reasons(id, store.EventPiStarted); len(got) != 2 || got[1] != stopCLIUpdated {
				t.Fatalf("the new process is started for the update: %v", got)
			}
			if now := h.sessionOf(id); now != session {
				t.Fatalf("the session goes on: %q, was %q", now, session)
			}
			if rt.history != "" {
				if res, _ := h.exec(id, rt.history); res.Text != "history=3" {
					t.Fatalf("the new process continues the session: %q", res.Text)
				}
			}

			pid = h.pid(id)
			res, sink = h.exec(id, rt.version)
			if res.Text != "version="+to || h.pid(id) != pid || sink.selection.CLIUpdate != nil || len(h.obs.eventsOf(id, store.EventPiStarted)) != 2 {
				t.Fatalf("no restart once it runs the new release: %+v %+v", res, sink.selection)
			}
		})
	}
}

// A Pi process restarted on an updated pi resumes the session file it recorded.
func TestPiRestartOnUpdatedCLIResumesTheSessionFile(t *testing.T) {
	cli := fakerelease.New(t, fakepibin.Path(t), "pi", "1.5.1", "1.6.0")
	h := newHarness(t, func(o *Options) { o.PiBin = cli.Path }, "")
	dumpPath := filepath.Join(t.TempDir(), "dump.json")
	h.env["FAKEPI_DUMP"] = dumpPath
	id := h.agent(nil)
	h.exec(id, "one")
	session := h.sessionOf(id)
	cli.Update("1.6.0")
	if res, _ := h.exec(id, "!version"); res.Text != "version=1.6.0" {
		t.Fatalf("%+v", res)
	}
	if got := argValue(readDump(t, dumpPath).Args, "--session"); session == "" || got != session {
		t.Fatalf("the new pi resumes %q: %q", session, got)
	}
}

// A CLI replaced in place (a new file at the same path, as a package manager updates it) restarts the idle process
// too, even when the new file has the old one's size and time (npm writes the same time on every file it unpacks). A
// new file of the same version restarts it the same way, but the turn names no update.
func TestCLIReplacedInPlaceRestarts(t *testing.T) {
	skipOnWindows(t, "Windows does not let a running executable be replaced")
	cli := fakerelease.NewFile(t, fakecodexbin.Path(t), "codex", "0.172.0")
	h := newCodexHarness(t, func(o *Options) { o.CodexBin = cli.Path })
	id := h.codexAgent(nil)
	h.exec(id, "hello")
	pid := h.pid(id)

	cli.Replace("0.177.3")
	res, sink := h.exec(id, "fake:version")
	if res.Text != "version=0.177.3" || h.pid(id) == pid {
		t.Fatalf("restart on the new file: %+v", res)
	}
	if u := sink.selection.CLIUpdate; u == nil || u.FromVersion != "0.172.0" || u.ToVersion != "0.177.3" {
		t.Fatalf("the turn names the update: %+v", u)
	}

	pid = h.pid(id)
	old, err := os.Stat(cli.Path)
	if err != nil {
		t.Fatal(err)
	}
	cli.Replace("0.177.3")
	if err := os.Chtimes(cli.Path, old.ModTime(), old.ModTime()); err != nil {
		t.Fatal(err)
	}
	res, sink = h.exec(id, "fake:history")
	if res.Text != "history=2" || h.pid(id) == pid || sink.selection.CLIUpdate != nil {
		t.Fatalf("a new file of the same version restarts without naming an update: %+v %+v", res, sink.selection.CLIUpdate)
	}
	if got := h.reasons(id, store.EventPiStopped); len(got) != 2 || got[1] != stopCLIUpdated {
		t.Fatalf("stopped for the new file: %v", got)
	}
}

// When the CLI cannot be found any more (its new release is not there), the idle process that still runs goes on taking
// messages instead of being stopped for a start that would fail.
func TestMissingCLIKeepsTheIdleProcess(t *testing.T) {
	cli := fakerelease.New(t, fakecodexbin.Path(t), "codex", "0.172.0", "0.177.3")
	h := newCodexHarness(t, func(o *Options) { o.CodexBin = cli.Path })
	id := h.codexAgent(nil)
	h.exec(id, "hello")
	pid := h.pid(id)
	cli.Update("0.177.3")
	cli.Remove("0.177.3")
	if res, _ := h.exec(id, "fake:version"); res.Outcome != executor.OutcomeCompleted || res.Text != "version=0.172.0" || h.pid(id) != pid {
		t.Fatalf("the old process answers: %+v", res)
	}
}

// An update during a turn never touches the process running it: the turn finishes on the old release, and the next
// message, with the process idle, restarts it on the new one.
func TestCLIUpdateWaitsForTheTurnInProgress(t *testing.T) {
	cli := fakerelease.New(t, fakecodexbin.Path(t), "codex", "0.172.0", "0.177.3")
	h := newCodexHarness(t, func(o *Options) { o.CodexBin = cli.Path })
	id := h.codexAgent(nil)
	h.exec(id, "hello")
	pid := h.pid(id)
	done := make(chan executor.Result, 1)
	go func() {
		res, _ := h.e.Execute(context.Background(), executor.Request{AgentID: id, RunID: uuid.Must(uuid.NewV7()), Message: "fake:sleep 600ms"}, newSink())
		done <- res
	}()
	waitTurn(t, h.harness, id)
	cli.Update("0.177.3")
	if res := <-done; res.Outcome != executor.OutcomeCompleted || res.Text != "slept" || h.pid(id) != pid {
		t.Fatalf("the turn in progress finishes on its process: %+v (pid %d, was %d)", res, h.pid(id), pid)
	}
	if got := h.reasons(id, store.EventPiStopped); len(got) != 0 {
		t.Fatalf("nothing was stopped during the turn: %v", got)
	}
	res, sink := h.exec(id, "fake:history")
	if res.Text != "history=2" || h.pid(id) == pid || sink.selection.CLIUpdate == nil || sink.selection.CLIUpdate.ToVersion != "0.177.3" {
		t.Fatalf("the next message restarts on the new release: %+v %+v", res, sink.selection.CLIUpdate)
	}
}

// waitTurn waits until a turn runs on the Agent's process.
func waitTurn(t *testing.T, h *harness, id uuid.UUID) {
	t.Helper()
	deadline := time.Now().Add(10 * time.Second)
	for {
		h.e.mu.Lock()
		p := h.e.procs[id]
		h.e.mu.Unlock()
		if p != nil && p.curRun.Load() != nil {
			return
		}
		if time.Now().After(deadline) {
			t.Fatal("the turn did not start")
		}
		time.Sleep(5 * time.Millisecond)
	}
}

// While the old process still runs background work, the update waits: messages go to that process (its work goes on),
// and the first message after the work ended restarts it on the new release.
func TestCLIUpdateWaitsForBackgroundWork(t *testing.T) {
	cli := fakerelease.New(t, fakecodexbin.Path(t), "codex", "0.172.0", "0.177.3")
	obs, host := &bgObs{}, newFollowUpHost()
	h := newCodexHarness(t, func(o *Options) { o.CodexBin, o.Observer, o.BackgroundStopWait = cli.Path, obs, 5*time.Second })
	h.e.SetFollowUps(host)
	id := h.codexAgent(nil)
	if res, _ := h.exec(id, "fake:background 30s sleep 60"); res.Outcome != executor.OutcomeCompleted {
		t.Fatalf("%+v", res)
	}
	task := lastItem(t, obs)
	pid := h.pid(id)
	cli.Update("0.177.3")
	if res, sink := h.exec(id, "fake:version"); res.Text != "version=0.172.0" || h.pid(id) != pid || sink.selection.CLIUpdate != nil {
		t.Fatalf("the process with background work takes the message: %+v", res)
	}
	if restart, err := h.e.RestartOnNextMessage(context.Background(), id); err != nil || restart {
		t.Fatalf("the composer is not told the next message stops the work: %v %v", restart, err)
	}
	if got, err := h.e.StopBackground(context.Background(), id, task, executor.StopByPerson); err != nil || got.Status != executor.BackgroundStopped {
		t.Fatalf("%+v %v", got, err)
	}
	if res, sink := h.exec(id, "fake:version"); res.Text != "version=0.177.3" || h.pid(id) == pid || sink.selection.CLIUpdate == nil {
		t.Fatalf("restarted once the work ended: %+v %+v", res, sink.selection.CLIUpdate)
	}
}

// shiftingModels is a model catalog a test changes while the executor runs (as the CLIs' model lists change).
type shiftingModels struct {
	cur atomic.Pointer[modelcatalog.Catalog]
	// await stands for the wait for the CLI's first list.
	await func(ctx context.Context, provider, model string) bool
}

func newShiftingModels(providers ...modelcatalog.Provider) *shiftingModels {
	m := &shiftingModels{}
	m.set(providers...)
	return m
}

func (m *shiftingModels) set(providers ...modelcatalog.Provider) {
	m.cur.Store(modelcatalog.New(providers))
}
func (m *shiftingModels) Snapshot() *modelcatalog.Catalog { return m.cur.Load() }
func (m *shiftingModels) Provider(id string) (*modelcatalog.Provider, bool) {
	return m.cur.Load().Provider(id)
}
func (m *shiftingModels) HasModel(provider, model string) bool {
	return m.cur.Load().HasModel(provider, model)
}
func (m *shiftingModels) ResolveThinking(provider, model string, level *string) (string, error) {
	return m.cur.Load().ResolveThinking(provider, model, level)
}
func (m *shiftingModels) SupportsImages(provider, model string) bool {
	return m.cur.Load().SupportsImages(provider, model)
}
func (m *shiftingModels) AwaitModel(ctx context.Context, provider, model string) bool {
	return m.await != nil && m.await(ctx, provider, model)
}

func codexModels(ids ...string) modelcatalog.Provider {
	p := modelcatalog.Provider{ID: "codex-cli"}
	for _, id := range ids {
		p.Models = append(p.Models, modelcatalog.Model{ID: id, Name: id, Reasoning: true, ThinkingLevels: []string{"low", "high"}, DefaultThinkingLevel: "high"})
	}
	return p
}

// A switch to a model the CLI's list did not have when the process started (the list changed since) restarts the idle
// process with it, continuing the thread, instead of switching the old process in place; a switch between models it
// listed at its start still happens in place.
func TestSwitchToAModelListedSinceStartRestarts(t *testing.T) {
	models := newShiftingModels(codexModels("gpt-test"))
	h := newCodexHarness(t, func(o *Options) { o.Models = models })
	id := h.codexAgent(nil)
	h.exec(id, "hello")
	pid := h.pid(id)

	models.set(codexModels("gpt-test", "gpt-new"))
	h.src.updateModel(id, func(s *agentconfig.Snapshot) { s.ModelID = "gpt-new" })
	res, sink := h.exec(id, "fake:history")
	if res.Text != "history=1" || h.pid(id) == pid || sink.selection.ModelID != "gpt-new" || sink.selection.CLIUpdate != nil {
		t.Fatalf("restart with the new model, the thread going on: %+v %+v", res, sink.selection)
	}
	if got := h.reasons(id, store.EventPiStarted); len(got) != 2 || got[1] != stopConfigChanged {
		t.Fatalf("restarted as for a config change: %v", got)
	}

	pid = h.pid(id)
	h.src.updateModel(id, func(s *agentconfig.Snapshot) { s.ModelID = "gpt-test" })
	if res, sink := h.exec(id, "fake:history"); res.Text != "history=2" || h.pid(id) != pid || sink.selection.ModelID != "gpt-test" {
		t.Fatalf("a model listed at its start switches in place: %+v %+v", res, sink.selection)
	}
}

// An update that comes with a change needing a restart anyway (Codex cannot drop the effort in place, so going to a
// level with none restarts it) still names the update on the turn: the new process runs the new release.
func TestCLIUpdateWithARestartingChangeNamesTheUpdate(t *testing.T) {
	cli := fakerelease.New(t, fakecodexbin.Path(t), "codex", "0.172.0", "0.177.3")
	h := newCodexHarness(t, func(o *Options) { o.CodexBin = cli.Path })
	id := h.codexAgent(nil)
	h.exec(id, "hello")
	pid := h.pid(id)
	cli.Update("0.177.3")
	h.src.updateModel(id, func(s *agentconfig.Snapshot) { s.ModelID, s.ThinkingLevel = "gpt-off", level("off") })
	res, sink := h.exec(id, "fake:history")
	if res.Text != "history=1" || h.pid(id) == pid || sink.selection.ModelID != "gpt-off" {
		t.Fatalf("restarted with the new model, the thread going on: %+v %+v", res, sink.selection)
	}
	if u := sink.selection.CLIUpdate; u == nil || u.FromVersion != "0.172.0" || u.ToVersion != "0.177.3" {
		t.Fatalf("the turn names the update: %+v", u)
	}
	if res, _ := h.exec(id, "fake:version"); res.Text != "version=0.177.3" {
		t.Fatalf("on the new release: %q", res.Text)
	}
	// A change needing a restart with the same CLI names none.
	h.src.updateModel(id, func(s *agentconfig.Snapshot) { s.ModelID, s.ThinkingLevel = "gpt-test", level("high") })
	h.src.updateModel(id, func(s *agentconfig.Snapshot) { s.ThinkingLevel = level("off") })
	if _, sink := h.exec(id, "fake:history"); sink.selection.CLIUpdate != nil {
		t.Fatalf("no update without a new CLI: %+v", sink.selection.CLIUpdate)
	}
}

// Claude Code replaced in place by a new file that keeps the old one's size and time: the new process reads the new
// version, and the turn names the update.
func TestClaudeReplacedInPlaceNamesTheUpdate(t *testing.T) {
	skipOnWindows(t, "Windows does not let a running executable be replaced")
	cli := fakerelease.NewFile(t, fakeclaudebin.Path(t), "claude", "2.1.332")
	h := newClaudeHarness(t, func(o *Options) { o.ClaudeBin = cli.Path })
	id := h.claudeAgent(nil)
	h.exec(id, "hello")
	pid := h.pid(id)
	old, err := os.Stat(cli.Path)
	if err != nil {
		t.Fatal(err)
	}
	cli.Replace("2.1.333")
	if err := os.Chtimes(cli.Path, old.ModTime(), old.ModTime()); err != nil {
		t.Fatal(err)
	}
	res, sink := h.exec(id, "fake:version")
	if res.Text != "version=2.1.333" || h.pid(id) == pid {
		t.Fatalf("restarted on the new file: %+v", res)
	}
	if u := sink.selection.CLIUpdate; u == nil || u.FromVersion != "2.1.332" || u.ToVersion != "2.1.333" {
		t.Fatalf("the turn names the update: %+v", u)
	}
}

// A change of runtime replaces the process with another CLI's: that is no update, and the turn names none.
func TestRuntimeChangeNamesNoUpdate(t *testing.T) {
	h := newClaudeHarness(t, nil)
	id := h.agent(nil)
	if res, _ := h.exec(id, "pi turn"); res.Outcome != executor.OutcomeCompleted {
		t.Fatalf("Pi: %+v", res)
	}
	h.src.update(id, func(s *agentconfig.Snapshot) { s.Provider, s.ModelID = "claude-code", "haiku" })
	res, sink := h.exec(id, "claude turn")
	if res.Outcome != executor.OutcomeCompleted || sink.selection.Runtime != "claude-code" || sink.selection.CLIUpdate != nil {
		t.Fatalf("Claude Code, no update: %+v %+v", res, sink.selection)
	}
}

// A local ACP command has no version read: a restart for a change of settings on the same program names no update,
// and one after the program changed names it without versions.
func TestLocalCommandUpdateWithoutVersions(t *testing.T) {
	cli := fakerelease.New(t, fakeacpbin.Path(t), "agy-local", "1.5.14", "1.5.20")
	h := newACPHarness(t, "agy", nil)
	cmdID := uuid.Must(uuid.NewV7())
	agentruntime.SetLocalCommands([]agentruntime.Runtime{agentruntime.LocalCommandRuntime(cmdID, "My Agent",
		agentruntime.LocalCommand{Command: cli.Path, Args: []string{"acp"}})})
	t.Cleanup(func() { agentruntime.SetLocalCommands(nil) })
	id := h.agent(func(s *agentconfig.Snapshot) {
		s.Provider, s.ModelID = agentruntime.LocalCommandRuntimeID(cmdID), "default"
	})
	h.exec(id, "hello")
	pid := h.pid(id)

	h.src.update(id, func(s *agentconfig.Snapshot) { s.Prompt = "Be brief." })
	res, sink := h.exec(id, "fake:version")
	if res.Text != "version=1.5.14" || h.pid(id) == pid || sink.selection.CLIUpdate != nil {
		t.Fatalf("a settings restart on the same program names no update: %+v %+v", res, sink.selection.CLIUpdate)
	}

	pid = h.pid(id)
	cli.Update("1.5.20")
	res, sink = h.exec(id, "fake:version")
	if res.Text != "version=1.5.20" || h.pid(id) == pid {
		t.Fatalf("restarted on the new program: %+v", res)
	}
	if u := sink.selection.CLIUpdate; u == nil || u.FromVersion != "" || u.ToVersion != "" {
		t.Fatalf("named without versions: %+v", u)
	}
	if got := h.reasons(id, store.EventPiStopped); len(got) != 2 || got[0] != stopConfigChanged || got[1] != stopCLIUpdated {
		t.Fatalf("stops: %v", got)
	}
}
