package local

import (
	"context"
	"os"
	"testing"
	"time"

	"github.com/google/uuid"

	"loop-now/internal/server/executor"
)

// The stops below are of tasks the CLI no longer has running, though it never said so: it forgot them, or they ended
// without a notice. The stop is settled at once, without waiting for an end that never comes.

// wantSettled checks a stop's answer: the task ended as want (stopped ones by the person), right away.
func wantSettled(t *testing.T, got executor.BackgroundTask, err error, begin time.Time, want string) {
	t.Helper()
	if err != nil || got.Status != want || got.EndedAt == nil || got.StopRequestedAt == nil {
		t.Fatalf("settled as %s: %+v %v", want, got, err)
	}
	if want == executor.BackgroundStopped && got.StopReason != executor.StopByPerson {
		t.Fatalf("stopped by the person: %+v", got)
	}
	if took := time.Since(begin); took > 3*time.Second {
		t.Fatalf("the stop waited for an end that never comes: %v", took)
	}
}

// Claude Code answers a stop of a task it does not know with an error (No task found with ID): the task ends as
// stopped by the person.
func TestClaudeStopOfAForgottenTaskEndsIt(t *testing.T) {
	h, obs, _ := newClaudeBg(t)
	id := h.claudeAgent(nil)
	h.execRunWith(id, "fake:background 30s sleep 60")
	if _, res, _ := h.execRunWith(id, "fake:lose b1"); res.Text != "lost" {
		t.Fatalf("lose: %+v", res)
	}
	begin := time.Now()
	got, err := h.e.StopBackground(context.Background(), id, "b1", executor.StopByPerson)
	wantSettled(t, got, err, begin, executor.BackgroundStopped)
	if last := lastReport(t, obs, "b1"); last.Status != executor.BackgroundStopped {
		t.Fatalf("its record: %+v", last)
	}
}

// Claude Code answers a stop of a task that ended without a notice with how it ended (Task … is not running (status:
// completed)): the task ends that way.
func TestClaudeStopOfATaskThatEndedUnheardTakesItsEnd(t *testing.T) {
	for status, want := range map[string]string{"completed": executor.BackgroundCompleted, "failed": executor.BackgroundFailed, "killed": executor.BackgroundStopped} {
		t.Run(status, func(t *testing.T) {
			h, _, _ := newClaudeBg(t)
			id := h.claudeAgent(nil)
			h.execRunWith(id, "fake:background 30s sleep 60")
			h.execRunWith(id, "fake:lose b1 "+status)
			begin := time.Now()
			got, err := h.e.StopBackground(context.Background(), id, "b1", executor.StopByPerson)
			wantSettled(t, got, err, begin, want)
		})
	}
}

// Codex answers terminated false for a command its app-server no longer runs: it ends as stopped by the person.
func TestCodexStopOfAForgottenCommandEndsIt(t *testing.T) {
	h, obs, _ := newCodexBg(t)
	id := h.codexAgent(nil)
	h.exec(id, "fake:background 30s sleep 60")
	task := lastItem(t, obs)
	if res, _ := h.exec(id, "fake:lose"); res.Text != "lost" {
		t.Fatalf("lose: %+v", res)
	}
	begin := time.Now()
	got, err := h.e.StopBackground(context.Background(), id, task, executor.StopByPerson)
	wantSettled(t, got, err, begin, executor.BackgroundStopped)
}

// Grok answers outcome not_found for a task it does not have: it ends as stopped by the person.
func TestGrokStopOfAForgottenTaskEndsIt(t *testing.T) {
	h, obs, _ := newGrokBg(t)
	id := h.acpAgent(nil)
	h.exec(id, "fake:bgtask 30s sleep 60")
	task := lastItem(t, obs)
	if res, _ := h.exec(id, "fake:losetasks"); res.Text != "lost" {
		t.Fatalf("lose: %+v", res)
	}
	begin := time.Now()
	got, err := h.e.StopBackground(context.Background(), id, task, executor.StopByPerson)
	wantSettled(t, got, err, begin, executor.BackgroundStopped)
}

// When the CLI's process goes away without a word, its background tasks end with it: they become unknown.
func TestProcessGoneEndsItsTasks(t *testing.T) {
	for _, c := range []struct {
		name  string
		start func(t *testing.T) (*harness, *bgObs, uuid.UUID)
	}{
		{"claude", func(t *testing.T) (*harness, *bgObs, uuid.UUID) {
			h, obs, _ := newClaudeBg(t)
			id := h.claudeAgent(nil)
			h.execRunWith(id, "fake:background 30s sleep 60")
			return h.harness, obs, id
		}},
		{"codex", func(t *testing.T) (*harness, *bgObs, uuid.UUID) {
			h, obs, _ := newCodexBg(t)
			id := h.codexAgent(nil)
			h.exec(id, "fake:background 30s sleep 60")
			return h.harness, obs, id
		}},
		{"grok", func(t *testing.T) (*harness, *bgObs, uuid.UUID) {
			h, obs, _ := newGrokBg(t)
			id := h.acpAgent(nil)
			h.exec(id, "fake:bgtask 30s sleep 60")
			return h.harness, obs, id
		}},
	} {
		t.Run(c.name, func(t *testing.T) {
			h, obs, id := c.start(t)
			task := lastItem(t, obs)
			proc, err := os.FindProcess(h.pid(id))
			if err != nil {
				t.Fatal(err)
			}
			_ = proc.Kill()
			if end := waitEnded(t, obs, task); end.Status != executor.BackgroundUnknown || end.EndedAt == nil {
				t.Fatalf("ended with the process: %+v", end)
			}
			if got, err := h.e.StopBackground(context.Background(), id, task, executor.StopByPerson); err == nil {
				t.Fatalf("nothing left to stop: %+v", got)
			}
		})
	}
}

// wantUnknownAfterTheBound checks a stop the runtime never confirms: the answer comes after the stop wait with the task
// still running and the stop asked for, and once the bound has passed the task ends as unknown, the stop kept, as an end
// the CLI does not tell about.
func wantUnknownAfterTheBound(t *testing.T, h *harness, obs *bgObs, id uuid.UUID, task string) {
	t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	begin := time.Now()
	got, err := h.e.StopBackground(ctx, id, task, executor.StopByPerson)
	if err != nil || got.Status != executor.BackgroundRunning || got.StopRequestedAt == nil || time.Since(begin) > 2*time.Second {
		t.Fatalf("still being stopped after the stop wait: %+v %v (%v)", got, err, time.Since(begin))
	}
	end := waitEnded(t, obs, task)
	if end.Status != executor.BackgroundUnknown || end.StopRequestedAt == nil || end.EndedAt == nil || end.StopReason != "" {
		t.Fatalf("unknown once the bound has passed: %+v", end)
	}
	if took := end.EndedAt.Sub(*end.StopRequestedAt); took < 700*time.Millisecond || took > 3*time.Second {
		t.Fatalf("ended %v after the stop was asked for", took)
	}
	p := h.e.liveProc(id)
	if p == nil {
		t.Fatal("the process goes on")
	}
	if ended := h.e.bgTakeEnded(p); len(ended) != 0 {
		t.Fatalf("no reply of the CLI's is about it: %+v", ended)
	}
}

// bound sets a short stop wait and settle bound, and passes env to the fake.
func bound(obs *bgObs, env ...string) func(o *Options) {
	return func(o *Options) {
		o.Observer, o.BackgroundStopWait, o.BackgroundStopSettle = obs, 300*time.Millisecond, time.Second
		o.Passthrough = append(o.Passthrough, env...)
	}
}

// Claude Code that never answers stop_task (and goes on with the task).
func TestClaudeUnansweredStopEndsUnknownAfterTheBound(t *testing.T) {
	obs := &bgObs{}
	h := newClaudeHarness(t, bound(obs, "FAKECLAUDE_STOP_SILENT"))
	h.env["FAKECLAUDE_STOP_SILENT"] = "1"
	id := h.claudeAgent(nil)
	h.execRunWith(id, "fake:background 30s sleep 60")
	wantUnknownAfterTheBound(t, h.harness, obs, id, "b1")
}

// Codex that never answers thread/backgroundTerminals/terminate.
func TestCodexUnansweredStopEndsUnknownAfterTheBound(t *testing.T) {
	obs := &bgObs{}
	h := newCodexHarness(t, bound(obs, "FAKECODEX_TERMINATE_SILENT"))
	h.env["FAKECODEX_TERMINATE_SILENT"] = "1"
	id := h.codexAgent(nil)
	h.exec(id, "fake:background 30s sleep 60")
	wantUnknownAfterTheBound(t, h.harness, obs, id, lastItem(t, obs))
}

// Grok that never answers _x.ai/task/kill.
func TestGrokUnansweredStopEndsUnknownAfterTheBound(t *testing.T) {
	obs := &bgObs{}
	h := newACPHarness(t, "grok", bound(obs, "FAKEACP_KILL_SILENT"))
	h.env["FAKEACP_KILL_SILENT"] = "1"
	id := h.acpAgent(nil)
	h.exec(id, "fake:bgtask 30s sleep 60")
	wantUnknownAfterTheBound(t, h.harness, obs, id, lastItem(t, obs))
}

// agy refuses to stop its background commands while a reply runs (session/cancel would stop the reply): the stop asked
// for then ends as unknown after the bound.
func TestAntigravityRefusedStopEndsUnknownAfterTheBound(t *testing.T) {
	obs := &bgObs{}
	h := newACPHarness(t, "agy", bound(obs))
	id := h.acpAgent(nil)
	h.exec(id, "fake:background 30s")
	task := lastItem(t, obs)
	replied := make(chan struct{})
	go func() {
		defer close(replied)
		h.exec(id, "fake:sleep 3s")
	}()
	deadline := time.Now().Add(5 * time.Second)
	for {
		h.e.mu.Lock()
		p := h.e.procs[id]
		busy := p != nil && p.busy
		h.e.mu.Unlock()
		if busy {
			break
		}
		if time.Now().After(deadline) {
			t.Fatal("the reply did not start")
		}
		time.Sleep(10 * time.Millisecond)
	}
	wantUnknownAfterTheBound(t, h.harness, obs, id, task)
	<-replied
}

// A stop the runtime confirms keeps its end after the bound, and a task that is not stopped goes on.
func TestConfirmedStopOutlastsTheBound(t *testing.T) {
	obs := &bgObs{}
	h := newClaudeHarness(t, bound(obs))
	h.e.SetFollowUps(newFollowUpHost())
	id := h.claudeAgent(nil)
	h.execRunWith(id, "fake:background 30s sleep 60")
	h.execRunWith(id, "fake:background 30s sleep 70")
	got, err := h.e.StopBackground(context.Background(), id, "b1", executor.StopByPerson)
	if err != nil || got.Status != executor.BackgroundStopped || got.StopReason != executor.StopByPerson {
		t.Fatalf("stopped: %+v %v", got, err)
	}
	time.Sleep(1500 * time.Millisecond)
	if last := lastReport(t, obs, "b1"); last.Status != executor.BackgroundStopped || last.StopReason != executor.StopByPerson {
		t.Fatalf("the confirmed end stays: %+v", last)
	}
	if last := lastReport(t, obs, "b2"); last.Status != executor.BackgroundRunning || last.StopRequestedAt != nil {
		t.Fatalf("the other task goes on: %+v", last)
	}
}

// The executor follows the tasks running on the Agent's live processes, also on one taken out of the process table that
// is still to be stopped (its tasks end as it stops); not the ones that ended, nor another Agent's.
func TestFollowedBackgroundIsWhatLiveProcessesRun(t *testing.T) {
	h, _, id, p := newBgHarness(t)
	run := uuid.Must(uuid.NewV7())
	p.curRun.Store(&run)
	h.e.bgStarted(p, executor.BackgroundTask{ID: "a", Kind: executor.BackgroundCommand, Label: "sleep 9"})
	h.e.bgStarted(p, executor.BackgroundTask{ID: "b", Kind: executor.BackgroundCommand, Label: "sleep 9"})
	h.e.bgEnded(p, "b", executor.BackgroundEnd{Status: executor.BackgroundCompleted})
	a := h.e.bgRunning(p)[0]
	if got := h.e.FollowedBackground(id); len(got) != 1 || !got[a.Key] {
		t.Fatalf("followed: %v", got)
	}
	if got := h.e.FollowedBackground(uuid.New()); len(got) != 0 {
		t.Fatalf("another Agent's: %v", got)
	}
	h.e.mu.Lock()
	delete(h.e.procs, id)
	h.e.mu.Unlock()
	t.Cleanup(func() { h.e.stop(p, stopCause{reason: stopConfigChanged}) }) // also when the test fails before it does
	if got := h.e.FollowedBackground(id); !got[a.Key] {
		t.Fatalf("a process still to be stopped follows its tasks: %v", got)
	}
	h.e.stop(p, stopCause{reason: stopConfigChanged})
	if got := h.e.FollowedBackground(id); len(got) != 0 {
		t.Fatalf("a stopped process follows nothing: %v", got)
	}
}

// A Claude Code process whose background command still runs is not stopped as idle, however long it waits; once
// Claude Code reports the command ended, the idle process stops.
func TestClaudeIdleTimeoutKeepsAProcessWithABackgroundTask(t *testing.T) {
	obs := &bgObs{}
	h := newClaudeHarness(t, func(o *Options) { o.Observer, o.IdleTimeout = obs, 200*time.Millisecond })
	h.e.SetFollowUps(newFollowUpHost())
	id := h.claudeAgent(nil)
	h.execRunWith(id, "fake:background 1500ms sleep 60")
	pid := h.pid(id)
	time.Sleep(time.Second)
	if h.pid(id) != pid || lastReport(t, obs, "b1").Status != executor.BackgroundRunning {
		t.Fatal("the process with a running background command was stopped as idle")
	}
	if end := waitEnded(t, obs, "b1"); end.Status != executor.BackgroundCompleted {
		t.Fatalf("ended as Claude Code reported: %+v", end)
	}
	deadline := time.Now().Add(5 * time.Second)
	for h.pid(id) != 0 && time.Now().Before(deadline) {
		time.Sleep(20 * time.Millisecond)
	}
	if h.pid(id) != 0 {
		t.Fatal("once the command ended, the idle process stops")
	}
}

// wantMixedStopAll stops all of the Agent's tasks at once: lost is one the CLI no longer has, silent one whose stop it
// never answers, normal one it stops as usual. Each settles on its own: lost and normal end within the stop wait
// (normal with its output, when the runtime gives one), and silent alone waits for the bound, then ends as unknown.
func wantMixedStopAll(t *testing.T, h *harness, obs *bgObs, id uuid.UUID, lost, silent, normal string, withOutput bool) {
	t.Helper()
	all, err := h.e.StopAllBackground(context.Background(), id, executor.StopByPerson)
	if err != nil || len(all) != 3 {
		t.Fatalf("stop all: %+v %v", all, err)
	}
	byID := map[string]executor.BackgroundTask{}
	for _, task := range all {
		byID[task.ID] = task
	}
	for _, task := range []string{lost, normal} {
		got := byID[task]
		if got.Status != executor.BackgroundStopped || got.StopReason != executor.StopByPerson || got.EndedAt == nil || got.StopRequestedAt == nil {
			t.Fatalf("%s ends within the stop wait, held up by no other task: %+v", task, got)
		}
		if took := got.EndedAt.Sub(*got.StopRequestedAt); took > 250*time.Millisecond {
			t.Fatalf("%s ended %v after the stop was asked for", task, took)
		}
	}
	if withOutput && byID[normal].Output == nil {
		t.Fatalf("the task stopped as usual keeps its output: %+v", byID[normal])
	}
	if got := byID[silent]; got.Status != executor.BackgroundRunning || got.StopRequestedAt == nil {
		t.Fatalf("the unanswered stop is still under way: %+v", got)
	}
	if end := waitEnded(t, obs, silent); end.Status != executor.BackgroundUnknown || end.StopRequestedAt == nil {
		t.Fatalf("the unanswered stop ends as unknown at the bound: %+v", end)
	}
	if last := lastReport(t, obs, normal); last.Status != executor.BackgroundStopped {
		t.Fatalf("the stopped task keeps its end: %+v", last)
	}
}

// Stop all with Claude Code: b1 forgotten, b2's stop_task unanswered, b3 stopped as usual.
func TestClaudeStopAllSettlesEachTaskOnItsOwn(t *testing.T) {
	obs := &bgObs{}
	h := newClaudeHarness(t, bound(obs, "FAKECLAUDE_STOP_SILENT"))
	h.env["FAKECLAUDE_STOP_SILENT"] = "sleep 62"
	h.e.SetFollowUps(newFollowUpHost())
	id := h.claudeAgent(nil)
	for _, cmd := range []string{"sleep 61", "sleep 62", "sleep 63"} {
		h.execRunWith(id, "fake:background 30s "+cmd)
	}
	h.execRunWith(id, "fake:lose b1")
	wantMixedStopAll(t, h.harness, obs, id, "b1", "b2", "b3", true)
}

// Stop all with Codex: the first command forgotten, the second's terminate unanswered, the third terminated.
func TestCodexStopAllSettlesEachTaskOnItsOwn(t *testing.T) {
	obs := &bgObs{}
	h := newCodexHarness(t, bound(obs, "FAKECODEX_TERMINATE_SILENT"))
	h.env["FAKECODEX_TERMINATE_SILENT"] = "sleep 62"
	id := h.codexAgent(nil)
	var tasks []string
	h.exec(id, "fake:background 30s sleep 61")
	tasks = append(tasks, lastItem(t, obs))
	h.exec(id, "fake:lose")
	for _, cmd := range []string{"sleep 62", "sleep 63"} {
		h.exec(id, "fake:background 30s "+cmd)
		tasks = append(tasks, lastItem(t, obs))
	}
	wantMixedStopAll(t, h.harness, obs, id, tasks[0], tasks[1], tasks[2], true)
}

// Stop all with Grok: the first task forgotten, the second's kill unanswered, the third killed.
func TestGrokStopAllSettlesEachTaskOnItsOwn(t *testing.T) {
	obs := &bgObs{}
	h := newACPHarness(t, "grok", bound(obs, "FAKEACP_KILL_SILENT"))
	h.env["FAKEACP_KILL_SILENT"] = "sleep 62"
	h.e.SetFollowUps(newFollowUpHost())
	id := h.acpAgent(nil)
	var tasks []string
	h.exec(id, "fake:bgtask 30s sleep 61")
	tasks = append(tasks, lastItem(t, obs))
	h.exec(id, "fake:losetasks")
	for _, cmd := range []string{"sleep 62", "sleep 63"} {
		h.exec(id, "fake:bgtask 30s "+cmd)
		tasks = append(tasks, lastItem(t, obs))
	}
	wantMixedStopAll(t, h.harness, obs, id, tasks[0], tasks[1], tasks[2], false)
}

// A stop of several tasks is one request per task, so that none holds up another; agy, which stops all of its
// commands at once only, gets one request for all.
func TestStopGroupsPerRuntime(t *testing.T) {
	for _, c := range []struct {
		flavor, msg string
		groups      int
	}{{"grok", "fake:bgtask 30s sleep 61", 2}, {"agy", "fake:background 30s", 1}} {
		t.Run(c.flavor, func(t *testing.T) {
			h := newACPHarness(t, c.flavor, func(o *Options) { o.Observer = &bgObs{} })
			id := h.acpAgent(nil)
			h.exec(id, c.msg)
			h.exec(id, c.msg)
			p := h.e.liveProc(id)
			var ids []string
			for _, task := range h.e.bgRunning(p) {
				ids = append(ids, task.ID)
			}
			if len(ids) != 2 {
				t.Fatalf("two tasks: %v", ids)
			}
			if got := stopGroups(p, ids); len(got) != c.groups {
				t.Fatalf("requests: %v", got)
			}
		})
	}
}
