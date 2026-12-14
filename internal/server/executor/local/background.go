package local

import (
	"context"
	"errors"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/google/uuid"

	"loop-now/internal/server/agentconfig"
	"loop-now/internal/server/executor"
	"loop-now/internal/server/modelcatalog"
)

// procBackground holds the background tasks of one runtime process: work its CLI started during a reply that outlives
// the reply. They live only as long as the process; each is reported to the observer when it starts, when a stop is
// asked for and when it ends (once: the first end counts).
type procBackground struct {
	mu      sync.Mutex
	running map[string]*executor.BackgroundTask // by the runtime's id
	// ended are the tasks that ended since the platform last sent the runtime a message, in the order they ended: the
	// CLI tells about them in its next reply, its own or the one to that message.
	ended []executor.BackgroundTask
	// replyDue: one of them ended while the CLI gave no reply (between turns), so it begins a reply of its own about it
	// (Claude Code); forgotten once that reply has begun, or a message is sent.
	replyDue bool
	// ends counts the tasks that have ended.
	ends uint64
	// done are the tasks that have ended, by the runtime's id (the latest), so a stop can say how one ended.
	done map[string]executor.BackgroundTask
	// stopReasons are the reasons stops were asked for with, by the runtime's id: a driver records a task the runtime
	// reports as stopped with it.
	stopReasons map[string]string
	// changed is closed and replaced on every change, for those that wait for one.
	changed chan struct{}
}

func (b *procBackground) notifyLocked() {
	if b.changed != nil {
		close(b.changed)
	}
	b.changed = make(chan struct{})
}

// bgNotify wakes those that wait for a change of the process's background work.
func (p *proc) bgNotify() {
	p.bg.mu.Lock()
	p.bg.notifyLocked()
	p.bg.mu.Unlock()
}

// bgChanged returns a channel closed at the next change of the process's background tasks.
func (p *proc) bgChanged() <-chan struct{} {
	p.bg.mu.Lock()
	defer p.bg.mu.Unlock()
	if p.bg.changed == nil {
		p.bg.changed = make(chan struct{})
	}
	return p.bg.changed
}

// reportBackground hands a task's state to the observer, when it keeps background tasks.
func (e *Executor) reportBackground(p *proc, t executor.BackgroundTask) {
	if o, ok := e.obs.(executor.BackgroundObserver); ok {
		o.BackgroundTask(p.agentID, t)
	}
}

// bgStarted records a task the runtime started in the background; it belongs to the run replying now unless t.RunID
// says otherwise. A task already running with the same id is not started again.
func (e *Executor) bgStarted(p *proc, t executor.BackgroundTask) {
	if t.RunID == uuid.Nil {
		run := e.replyRun(p)
		if run == nil {
			p.log.Warn("a background task started with no reply to tie it to; it is not listed", "taskId", t.ID)
			return
		}
		t.RunID = *run
	}
	t.Key, t.Runtime, t.Status = uuid.Must(uuid.NewV7()), p.drv.runtime(), executor.BackgroundRunning
	t.Label = executor.ClipLabel(t.Label)
	t.EndedAt, t.ExitCode, t.StopReason, t.StopRequestedAt, t.Output = nil, nil, "", nil, nil
	if t.StartedAt.IsZero() {
		t.StartedAt = time.Now()
	}
	p.bg.mu.Lock()
	if _, ok := p.bg.running[t.ID]; ok {
		p.bg.mu.Unlock()
		return
	}
	if p.bg.running == nil {
		p.bg.running = map[string]*executor.BackgroundTask{}
	}
	p.bg.running[t.ID] = &t
	e.reportBackground(p, t)
	p.bg.notifyLocked()
	p.bg.mu.Unlock()
}

// bgEnded records the end of a running task and reports whether it counted: a task that is not running (unknown, or it
// has ended already) is left as it is.
func (e *Executor) bgEnded(p *proc, id string, end executor.BackgroundEnd) bool {
	return e.bgEnd(p, id, end, false)
}

// bgEnd is bgEnded; replyFollows says the CLI begins a reply of its own about this end (it ended between turns). That is
// recorded with the end, before anyone waiting is woken, so a turn that begins to hold only after the end was read
// still waits for that reply.
func (e *Executor) bgEnd(p *proc, id string, end executor.BackgroundEnd, replyFollows bool) bool {
	p.bg.mu.Lock()
	defer p.bg.mu.Unlock()
	t := p.bg.running[id]
	if t == nil {
		return false
	}
	delete(p.bg.running, id)
	if replyFollows {
		p.bg.replyDue = true
	}
	e.endTaskLocked(p, t, end, time.Now(), true)
	return true
}

// bgEndUntold records the end of a running task that the runtime does not tell about (it no longer ran the task when a
// stop was asked for, or never confirmed the stop): no reply of the CLI's is about it, so it is not among the tasks
// ended since the last message and a held turn does not wait for such a reply. It reports whether it counted.
func (e *Executor) bgEndUntold(p *proc, id string, end executor.BackgroundEnd) bool {
	p.bg.mu.Lock()
	defer p.bg.mu.Unlock()
	t := p.bg.running[id]
	if t == nil {
		return false
	}
	delete(p.bg.running, id)
	e.endTaskLocked(p, t, end, time.Now(), false)
	return true
}

// endTaskLocked records the end of t, taken out of the running tasks; told: the CLI tells about it (in its next reply).
func (e *Executor) endTaskLocked(p *proc, t *executor.BackgroundTask, end executor.BackgroundEnd, at time.Time, told bool) {
	t.Status, t.EndedAt, t.ExitCode = end.Status, &at, end.ExitCode
	if end.Status == executor.BackgroundStopped {
		t.StopReason = end.StopReason
	}
	if end.Output != nil {
		tail := executor.TailOutput(*end.Output)
		t.Output = &tail
	}
	e.reportBackground(p, *t)
	if told {
		p.bg.ended = append(p.bg.ended, *t)
		p.bg.ends++
	}
	if p.bg.done == nil {
		p.bg.done = map[string]executor.BackgroundTask{}
	}
	p.bg.done[t.ID] = *t
	p.bg.notifyLocked()
}

// bgStopRequested records that a stop was asked for a running task, and reports whether it was (only once per task).
func (e *Executor) bgStopRequested(p *proc, id string, at time.Time) bool {
	p.bg.mu.Lock()
	defer p.bg.mu.Unlock()
	t := p.bg.running[id]
	if t == nil || t.StopRequestedAt != nil {
		return false
	}
	t.StopRequestedAt = &at
	e.reportBackground(p, *t)
	p.bg.notifyLocked()
	return true
}

// bgRunning returns the running tasks, oldest first.
func (e *Executor) bgRunning(p *proc) []executor.BackgroundTask {
	p.bg.mu.Lock()
	defer p.bg.mu.Unlock()
	return e.bgRunningLocked(p)
}

func (e *Executor) bgRunningLocked(p *proc) []executor.BackgroundTask {
	out := make([]executor.BackgroundTask, 0, len(p.bg.running))
	for _, t := range p.bg.running {
		out = append(out, *t)
	}
	slices.SortFunc(out, func(a, b executor.BackgroundTask) int {
		if c := a.StartedAt.Compare(b.StartedAt); c != 0 {
			return c
		}
		return strings.Compare(a.Key.String(), b.Key.String()) // uuid v7: in the order they were made
	})
	return out
}

// bgTakeEnded returns the tasks that ended since it was last called, and forgets them with the reply due about them
// (a message is sent: the CLI tells about them in its reply to it).
func (e *Executor) bgTakeEnded(p *proc) []executor.BackgroundTask {
	out := e.bgTakeEndedKeepDue(p)
	p.bgReplyBegan()
	return out
}

// bgTakeEndedKeepDue returns the tasks that ended since the last take, and forgets them; a reply due about them stays
// due until the CLI's own reply that tells about them is where a held turn takes it (bgReplyBegan).
func (e *Executor) bgTakeEndedKeepDue(p *proc) []executor.BackgroundTask {
	p.bg.mu.Lock()
	defer p.bg.mu.Unlock()
	out := p.bg.ended
	p.bg.ended = nil
	return out
}

// bgReplyBegan forgets the reply due: the reply that tells about the tasks that ended has begun.
func (p *proc) bgReplyBegan() {
	p.bg.mu.Lock()
	p.bg.replyDue = false
	p.bg.mu.Unlock()
}

// bgView is one look at a process's background work, as a held turn takes it.
type bgView struct {
	running int    // the tasks running
	ends    uint64 // how many tasks have ended so far: a held turn compares looks to see that one ended in between
	// due: a task ended between the CLI's turns and the CLI's own reply about it has not begun yet.
	due bool
	// untold: tasks have ended that the CLI has not told about yet (they ended since its last reply began or the
	// platform's last message), besides the task about: the one a reply it is giving is about, which may end just after
	// that reply began.
	untold bool
}

// bgLook takes one look at the process's background work.
func (e *Executor) bgLook(p *proc, about string) bgView {
	p.bg.mu.Lock()
	defer p.bg.mu.Unlock()
	return bgView{running: len(p.bg.running), ends: p.bg.ends, due: p.bg.replyDue,
		untold: slices.ContainsFunc(p.bg.ended, func(t executor.BackgroundTask) bool { return t.ID != about })}
}

// backgroundStopper is a driver that can ask its runtime to stop background tasks (each by the runtime's id). It returns
// once the runtime has answered: gone are the tasks it said it no longer runs (it did not know them, or they had ended
// without a word), each with the status it ended with (stopped when the runtime does not say); the other ends come as
// the runtime reports them.
type backgroundStopper interface {
	stopBackground(ctx context.Context, p *proc, ids []string) (gone map[string]string, err error)
}

var (
	_ executor.BackgroundStopper  = (*Executor)(nil)
	_ executor.BackgroundFollower = (*Executor)(nil)
	_ executor.RestartChecker     = (*Executor)(nil)
)

// FollowedBackground implements executor.BackgroundFollower: the record keys of the tasks running on the Agent's live
// runtime processes, those being stopped included (their tasks end as they stop).
func (e *Executor) FollowedBackground(agentID uuid.UUID) map[uuid.UUID]bool {
	e.mu.Lock()
	var procs []*proc
	for p := range e.live {
		if p.agentID == agentID {
			procs = append(procs, p)
		}
	}
	e.mu.Unlock()
	out := map[uuid.UUID]bool{}
	for _, p := range procs {
		p.bg.mu.Lock()
		for _, t := range p.bg.running {
			out[t.Key] = true
		}
		p.bg.mu.Unlock()
	}
	return out
}

// StopBackground implements executor.BackgroundStopper.
func (e *Executor) StopBackground(ctx context.Context, agentID uuid.UUID, id, reason string) (executor.BackgroundTask, error) {
	p := e.liveProc(agentID)
	if p == nil {
		return executor.BackgroundTask{}, executor.ErrBackgroundNotFound
	}
	p.bg.mu.Lock()
	_, ok := p.bg.running[id]
	p.bg.mu.Unlock()
	if !ok {
		return executor.BackgroundTask{}, executor.ErrBackgroundNotFound
	}
	return e.stopTasks(ctx, p, []string{id}, reason)[0], nil
}

// StopAllBackground implements executor.BackgroundStopper.
func (e *Executor) StopAllBackground(ctx context.Context, agentID uuid.UUID, reason string) ([]executor.BackgroundTask, error) {
	p := e.liveProc(agentID)
	if p == nil {
		return []executor.BackgroundTask{}, nil
	}
	running := e.bgRunning(p)
	ids := make([]string, 0, len(running))
	for _, t := range running {
		ids = append(ids, t.ID)
	}
	if len(ids) == 0 {
		return []executor.BackgroundTask{}, nil
	}
	return e.stopTasks(ctx, p, ids, reason), nil
}

func (e *Executor) liveProc(agentID uuid.UUID) *proc {
	e.mu.Lock()
	defer e.mu.Unlock()
	return e.procs[agentID]
}

// stopTasks asks the runtime to stop the tasks ids, waits up to BackgroundStopWait for them to end and returns each as
// it is then. A task that ends on its own meanwhile keeps that end. reason is what a stopped task is recorded with.
// Every stop is settled, also after the return: each request (stopGroups) by itself (settleStop).
func (e *Executor) stopTasks(ctx context.Context, p *proc, ids []string, reason string) []executor.BackgroundTask {
	now := time.Now()
	for _, id := range ids {
		e.bgStopRequested(p, id, now)
	}
	p.bg.mu.Lock()
	if p.bg.stopReasons == nil {
		p.bg.stopReasons = map[string]string{}
	}
	for _, id := range ids {
		p.bg.stopReasons[id] = reason
	}
	p.bg.mu.Unlock()
	for _, group := range stopGroups(p, ids) {
		go e.settleStop(p, group, reason)
	}
	wait := e.o.BackgroundStopWait
	if wait <= 0 {
		wait = 3 * time.Second
	}
	deadline := time.NewTimer(wait)
	defer deadline.Stop()
	for {
		changed := p.bgChanged()
		out, pending := e.tasksNow(p, ids)
		if !pending {
			return out
		}
		select {
		case <-changed:
		case <-deadline.C:
			return out
		case <-ctx.Done():
			return out
		}
	}
}

// allAtOnceStopper is a driver whose runtime may stop all of its background tasks at once only (agy's session/cancel):
// a stop of several is one request.
type allAtOnceStopper interface {
	stopsAllAtOnce(p *proc) bool
}

// stopGroups are the requests a stop of the tasks ids takes: one per task, so that one the runtime is slow to answer
// (or never answers) holds up no other; one for all where the runtime stops them all at once.
func stopGroups(p *proc, ids []string) [][]string {
	if s, ok := p.drv.(allAtOnceStopper); ok && s.stopsAllAtOnce(p) {
		return [][]string{ids}
	}
	out := make([][]string, 0, len(ids))
	for _, id := range ids {
		out = append(out, []string{id})
	}
	return out
}

// settleStop asks the runtime to stop the tasks ids and sees that each stop ends, whatever the runtime does: a task the
// runtime says it no longer runs ends at once, as it says (else stopped for reason); one still running
// BackgroundStopSettle after the stop was asked for ends as unknown, also when the runtime has not answered by then.
// Neither is an end the CLI tells about.
func (e *Executor) settleStop(p *proc, ids []string, reason string) {
	settle := e.o.BackgroundStopSettle
	if settle <= 0 {
		settle = 30 * time.Second
	}
	ctx, cancel := context.WithTimeout(context.Background(), settle)
	defer cancel()
	if s, ok := p.drv.(backgroundStopper); ok {
		gone, err := s.stopBackground(ctx, p, ids)
		if err != nil {
			p.log.Warn("the runtime could not be asked to stop background tasks", "tasks", ids, "err", err)
		}
		for _, id := range ids {
			status, ok := gone[id]
			if !ok {
				continue
			}
			end := executor.BackgroundEnd{Status: status}
			if status == executor.BackgroundStopped {
				end.StopReason = reason
			}
			if e.bgEndUntold(p, id, end) {
				p.log.Info("the runtime no longer ran a background task asked to stop; it ended as the runtime said", "taskId", id, "status", status)
			}
		}
	}
	for {
		changed := p.bgChanged()
		if _, pending := e.tasksNow(p, ids); !pending {
			return
		}
		select {
		case <-changed:
		case <-ctx.Done():
			for _, id := range ids {
				if e.bgEndUntold(p, id, executor.BackgroundEnd{Status: executor.BackgroundUnknown}) {
					p.log.Warn("the runtime did not confirm the stop of a background task in time; it ends as unknown", "taskId", id, "after", settle)
				}
			}
			return
		}
	}
}

// tasksNow returns the tasks ids as they are now (running or ended), and whether any of them still runs.
func (e *Executor) tasksNow(p *proc, ids []string) ([]executor.BackgroundTask, bool) {
	p.bg.mu.Lock()
	defer p.bg.mu.Unlock()
	out := make([]executor.BackgroundTask, 0, len(ids))
	pending := false
	for _, id := range ids {
		if t := p.bg.running[id]; t != nil {
			out = append(out, *t)
			pending = true
		} else {
			out = append(out, p.bg.done[id])
		}
	}
	return out, pending
}

// bgSetStopReason records reason as the one a stop of the task id was asked for with.
func (p *proc) bgSetStopReason(id, reason string) {
	p.bg.mu.Lock()
	defer p.bg.mu.Unlock()
	if p.bg.stopReasons == nil {
		p.bg.stopReasons = map[string]string{}
	}
	p.bg.stopReasons[id] = reason
}

// bgStopReason is the reason a stop of the task id was asked for with; empty when none was.
func (p *proc) bgStopReason(id string) string {
	p.bg.mu.Lock()
	defer p.bg.mu.Unlock()
	return p.bg.stopReasons[id]
}

// RestartOnNextMessage reports whether the Agent's next message restarts its runtime process: settings that need a
// restart changed since the process started (a model, thinking level or service tier it switches to in place do not).
// With no process there is nothing to restart.
func (e *Executor) RestartOnNextMessage(ctx context.Context, agentID uuid.UUID) (bool, error) {
	p := e.liveProc(agentID)
	if p == nil {
		return false, nil
	}
	snap, err := e.src.ExecutionSnapshot(ctx, agentID)
	notListed := (*modelcatalog.NotListedError)(nil)
	if errors.Is(err, agentconfig.ErrCredentialUnavailable) || errors.As(err, &notListed) {
		return false, nil // the next message fails before it reaches the process
	}
	if err != nil {
		return false, err
	}
	return e.reuseOf(p, snap) == reuseNone, nil
}

// bgBusyLocked reports whether the process has background work going on: tasks running (they would end with it) or a
// reply its CLI is giving by itself. Executor.mu is held.
func (p *proc) bgBusyLocked() bool {
	if p.selfTurn != nil {
		return true
	}
	p.bg.mu.Lock()
	defer p.bg.mu.Unlock()
	return len(p.bg.running) > 0
}

// bgEndAll ends every running task as the process ends: stopped for reason, or unknown when there is none (the
// process exited by itself).
func (e *Executor) bgEndAll(p *proc, reason string) {
	end := executor.BackgroundEnd{Status: executor.BackgroundStopped, StopReason: reason}
	if reason == "" {
		end = executor.BackgroundEnd{Status: executor.BackgroundUnknown}
	}
	now := time.Now()
	p.bg.mu.Lock()
	defer p.bg.mu.Unlock()
	for _, t := range e.bgRunningLocked(p) {
		delete(p.bg.running, t.ID)
		e.endTaskLocked(p, &t, end, now, true)
	}
}

// backgroundStopReason is why the process's background tasks stop when it is stopped for why: the platform's reason
// for stopping it, or, when it ended by itself, a reply being stopped (the runtime's stop ends the process); empty when
// it exited unexpectedly.
func backgroundStopReason(p *proc, why stopCause) string {
	if why.bg != "" {
		return why.bg
	}
	switch why.reason {
	case stopConfigChanged:
		if p.sessionStale.Load() {
			return executor.StopRuntimeSwitched
		}
		return executor.StopSettingsChanged
	case stopConsoleReload:
		return executor.StopSettingsChanged
	case stopReleased:
		return executor.StopAgentDeleted
	case stopShutdown:
		return executor.StopShutdown
	case stopAbortTimeout:
		return executor.StopReplyStopped
	case stopForkSnapshot:
		return executor.StopTaskStarted
	case stopSessionReset, stopSessionResumed:
		return executor.StopSessionReset
	}
	if p.replyStopping.Load() {
		return executor.StopReplyStopped
	}
	return ""
}

// bgAwaitEnd waits up to wait for the task id to end and returns it as it ended, taking it from the tasks ended since
// the last message (the follow-up it is about tells about it); false when it is unknown or still runs.
func (e *Executor) bgAwaitEnd(p *proc, id string, wait time.Duration) (executor.BackgroundTask, bool) {
	deadline := time.NewTimer(wait)
	defer deadline.Stop()
	for {
		changed := p.bgChanged()
		p.bg.mu.Lock()
		_, running := p.bg.running[id]
		t, ended := p.bg.done[id]
		if ended && !running {
			p.bg.ended = slices.DeleteFunc(p.bg.ended, func(x executor.BackgroundTask) bool { return x.ID == id })
			p.bg.mu.Unlock()
			return t, true
		}
		p.bg.mu.Unlock()
		if !running {
			return executor.BackgroundTask{}, false
		}
		select {
		case <-changed:
		case <-deadline.C:
			return executor.BackgroundTask{}, false
		}
	}
}
