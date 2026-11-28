package tasks

import (
	"bytes"
	"context"
	"encoding/json"
	"log/slog"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/google/uuid"
	"loop-now/internal/server/auth"
	"loop-now/internal/server/store"
	"loop-now/internal/server/taskmodel"
)

// cleanupFixture is an ended (cancelled) task whose one instance records a session file under its own directory; it
// counts the cleanup attempts (one FreezeNormal call per attempt) and keeps what the service logs.
type cleanupFixture struct {
	s        *Service
	id       uuid.UUID
	inst     store.TaskInstance
	dir      string // the instance's sessions directory
	file     string // the recorded session file
	attempts atomic.Int32
	log      *syncBuffer
	clock    *fakeClock
}

func newCleanupFixture(t *testing.T) *cleanupFixture {
	t.Helper()
	s, id, _ := fixture(t, false)
	ctx := context.Background()
	instances, e := s.Store.TaskInstances(ctx, id)
	if e != nil {
		t.Fatal(e)
	}
	f := &cleanupFixture{s: s, id: id, inst: instances[0], log: &syncBuffer{}, clock: &fakeClock{t: time.Date(2026, 11, 28, 9, 0, 0, 0, time.UTC)}}
	root := t.TempDir()
	s.Source = &Source{Store: s.Store, WorkRoot: root, MaxSessionBytes: 4096, FreezeNormal: func(context.Context, uuid.UUID) error {
		f.attempts.Add(1)
		return nil
	}}
	s.Log = slog.New(slog.NewTextHandler(f.log, nil))
	s.now = f.clock.Now
	f.dir = filepath.Join(root, "agents", f.inst.ID.String(), "sessions")
	if e = os.MkdirAll(f.dir, 0o700); e != nil {
		t.Fatal(e)
	}
	f.file = filepath.Join(f.dir, "session.jsonl")
	if e = s.Store.RecordTaskSession(ctx, f.inst.ID, f.file); e != nil {
		t.Fatal(e)
	}
	if _, e = s.Cancel(ctx, auth.Console(), id, taskmodel.CancelInput{ActionID: uuid.New()}); e != nil {
		t.Fatal(e)
	}
	return f
}

// start starts the service (its first reconcile runs at once; later ticks are an hour apart, so the test ticks by
// calling reconcile itself) and waits for that first reconcile's cleanup attempt.
func (f *cleanupFixture) start(t *testing.T) {
	t.Helper()
	if e := f.s.Start(context.Background()); e != nil {
		t.Fatal(e)
	}
	t.Cleanup(func() { _ = f.s.Stop(context.Background()) })
	waitFor(t, func() bool { return f.attempts.Load() >= 1 })
	f.idle(t)
}

// tick runs one reconcile and waits until the task's driver, if it started one, has finished.
func (f *cleanupFixture) tick(t *testing.T) {
	t.Helper()
	f.s.reconcile()
	f.idle(t)
}
func (f *cleanupFixture) idle(t *testing.T) {
	t.Helper()
	waitFor(t, func() bool {
		f.s.mu.Lock()
		defer f.s.mu.Unlock()
		return !f.s.drivers[f.id]
	})
}
func (f *cleanupFixture) write(t *testing.T, data string) {
	t.Helper()
	if e := os.WriteFile(f.file, []byte(data), 0o600); e != nil {
		t.Fatal(e)
	}
}
func (f *cleanupFixture) archive(t *testing.T) (payload struct {
	State   string
	Session []byte
}) {
	t.Helper()
	var archived []byte
	if e := f.s.Store.Pool.QueryRow(context.Background(), `SELECT b.data FROM task_archives a JOIN blobs b ON b.sha256=a.blob_sha256 WHERE a.runtime_id=$1`, f.inst.ID).Scan(&archived); e != nil {
		t.Fatal(e)
	}
	if e := json.Unmarshal(archived, &payload); e != nil {
		t.Fatal(e)
	}
	return payload
}
func (f *cleanupFixture) lines(match string) int {
	n := 0
	for _, line := range strings.Split(f.log.String(), "\n") {
		if strings.Contains(line, match) {
			n++
		}
	}
	return n
}

type fakeClock struct {
	mu sync.Mutex
	t  time.Time
}

func (c *fakeClock) Now() time.Time {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.t
}
func (c *fakeClock) Advance(d time.Duration) {
	c.mu.Lock()
	c.t = c.t.Add(d)
	c.mu.Unlock()
}

type syncBuffer struct {
	mu sync.Mutex
	b  bytes.Buffer
}

func (b *syncBuffer) Write(p []byte) (int, error) {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.b.Write(p)
}
func (b *syncBuffer) String() string {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.b.String()
}

func waitFor(t *testing.T, ok func() bool) {
	t.Helper()
	deadline := time.Now().Add(5 * time.Second)
	for !ok() {
		if time.Now().After(deadline) {
			t.Fatal("timed out waiting")
		}
		time.Sleep(5 * time.Millisecond)
	}
}

// A session the runtime has already lost cannot come back: cleanup archives the instance with the session recorded as
// missing and reclaims its directory instead of failing (and keeping it) forever.
func TestCleanupArchivesAMissingSessionAndReclaims(t *testing.T) {
	f := newCleanupFixture(t)
	ctx := context.Background()
	if e := f.s.Store.MarkTaskSessionMissing(ctx, f.inst.ID); e != nil {
		t.Fatal(e)
	}
	if e := f.s.cleanup(ctx, f.id); e != nil {
		t.Fatal("a missing session blocked cleanup:", e)
	}
	if got := f.archive(t); got.State != "missing" || got.Session != nil {
		t.Fatalf("archive does not record the missing session: %+v", got)
	}
	if _, e := os.Stat(f.dir); !os.IsNotExist(e) {
		t.Fatal("cleanup kept the instance directory", e)
	}
	if r := current(t, f.s, f.id); r.View.Cleanup != "archived" {
		t.Fatal("cleanup not marked archived:", r.View.Cleanup)
	}
}

// A session marked missing whose file can still be read is archived with it.
func TestCleanupArchivesAMissingSessionThatStillReads(t *testing.T) {
	f := newCleanupFixture(t)
	ctx := context.Background()
	data := "{\"type\":\"session\",\"id\":\"fixture\"}\n"
	f.write(t, data)
	if e := f.s.Store.MarkTaskSessionMissing(ctx, f.inst.ID); e != nil {
		t.Fatal(e)
	}
	if e := f.s.cleanup(ctx, f.id); e != nil {
		t.Fatal(e)
	}
	if got := f.archive(t); got.State != "missing" || string(got.Session) != data {
		t.Fatalf("archive lost the readable session: %+v", got)
	}
}

// A failure that may pass (here a session file with an incomplete record) is retried with a growing wait, not on every
// reconcile tick or kick; the same reason is logged once, as a warning, and the cleanup finishes once it can.
func TestFailedCleanupBacksOffAndLogsOncePerReason(t *testing.T) {
	f := newCleanupFixture(t)
	f.write(t, "broken")
	f.start(t)
	if r := current(t, f.s, f.id); r.View.Cleanup != "failed" {
		t.Fatal("failure not visible:", r.View.Cleanup)
	}
	for range 50 {
		f.tick(t)
		f.s.Kick(f.id)
		f.idle(t)
	}
	if n := f.attempts.Load(); n != 1 {
		t.Fatalf("cleanup tried %d times before its wait was over", n)
	}
	f.clock.Advance(59 * time.Second)
	f.tick(t)
	if n := f.attempts.Load(); n != 1 {
		t.Fatalf("cleanup tried %d times before a minute passed", n)
	}
	f.clock.Advance(2 * time.Second)
	f.tick(t)
	f.tick(t)
	if n := f.attempts.Load(); n != 2 {
		t.Fatalf("cleanup tried %d times after the first wait, want 2", n)
	}
	// The second wait is two minutes.
	f.clock.Advance(time.Minute + 30*time.Second)
	f.tick(t)
	if n := f.attempts.Load(); n != 2 {
		t.Fatalf("cleanup tried %d times before the second wait was over", n)
	}
	f.clock.Advance(time.Minute)
	f.tick(t)
	if n := f.attempts.Load(); n != 3 {
		t.Fatalf("cleanup tried %d times after the second wait, want 3", n)
	}
	if n := f.lines("task cleanup failed"); n != 1 {
		t.Fatalf("the same reason was logged %d times:\n%s", n, f.log.String())
	}
	if n := f.lines("level=ERROR"); n != 0 {
		t.Fatalf("cleanup failures logged as errors:\n%s", f.log.String())
	}
	if !strings.Contains(f.log.String(), "level=WARN") || !strings.Contains(f.log.String(), f.id.String()) || !strings.Contains(f.log.String(), "incomplete records") {
		t.Fatalf("the warning lacks the task or the reason:\n%s", f.log.String())
	}

	// Another reason is logged once more.
	f.write(t, " ")
	f.clock.Advance(4 * time.Minute)
	f.tick(t)
	if n := f.attempts.Load(); n != 4 {
		t.Fatalf("cleanup tried %d times, want 4", n)
	}
	if n := f.lines("task cleanup failed"); n != 2 || !strings.Contains(f.log.String(), "session is empty") {
		t.Fatalf("a new reason was not logged once:\n%s", f.log.String())
	}

	f.write(t, "{\"type\":\"session\",\"id\":\"fixture\"}\n")
	f.clock.Advance(8 * time.Minute)
	f.tick(t)
	if r := current(t, f.s, f.id); r.View.Cleanup != "archived" {
		t.Fatal("cleanup did not finish after its wait:", r.View.Cleanup)
	}
	if _, e := os.Stat(f.dir); !os.IsNotExist(e) {
		t.Fatal("cleanup kept the instance directory", e)
	}
	// Archived: nothing is due any more, however long it waits.
	f.clock.Advance(24 * time.Hour)
	for range 5 {
		f.tick(t)
	}
	if n := f.attempts.Load(); n != 5 {
		t.Fatalf("an archived task was cleaned again (%d attempts)", n)
	}
}

// A task left "failed" by an earlier version (the hot loop) is tried once after the update, and a missing session no
// longer stops it.
func TestOldFailedCleanupWithMissingSessionRecoversAfterUpdate(t *testing.T) {
	f := newCleanupFixture(t)
	ctx := context.Background()
	if e := f.s.Store.MarkTaskSessionMissing(ctx, f.inst.ID); e != nil {
		t.Fatal(e)
	}
	if _, e := f.s.Store.MutateTask(ctx, f.id, nil, func(m *store.TaskMutation) (any, error) {
		m.Record.View.Cleanup = "failed"
		return nil, nil
	}); e != nil {
		t.Fatal(e)
	}
	f.start(t)
	if r := current(t, f.s, f.id); r.View.Cleanup != "archived" {
		t.Fatal("old failed cleanup did not recover:", r.View.Cleanup)
	}
	if got := f.archive(t); got.State != "missing" {
		t.Fatalf("archive does not record the missing session: %+v", got)
	}
	if n := f.lines("level=ERROR") + f.lines("task cleanup failed"); n != 0 {
		t.Fatalf("recovery logged a failure:\n%s", f.log.String())
	}
}

func TestCleanupRetryDelaysDoubleUpToAnHour(t *testing.T) {
	want := []time.Duration{time.Minute, 2 * time.Minute, 4 * time.Minute, 8 * time.Minute, 16 * time.Minute, 32 * time.Minute, time.Hour, time.Hour}
	var d time.Duration
	for i, w := range want {
		if d = nextCleanupDelay(d); d != w {
			t.Fatalf("delay %d is %s, want %s", i+1, d, w)
		}
	}
}

// reconcile drives an ended task only when it has cleanup work due.
func TestReconcileDrivesEndedTasksOnlyWithCleanupDue(t *testing.T) {
	f := newCleanupFixture(t)
	s, id := f.s, f.id
	s.mu.Lock()
	s.cleanupRetries = map[uuid.UUID]cleanupRetry{id: {due: f.clock.Now().Add(time.Minute), delay: time.Minute, reason: "x"}}
	s.mu.Unlock()
	for _, c := range []struct {
		state store.TaskCleanupState
		want  bool
	}{
		{store.TaskCleanupState{ID: uuid.New(), Ended: false, Cleanup: "none"}, true},
		{store.TaskCleanupState{ID: uuid.New(), Ended: true, Cleanup: "pending"}, true},
		{store.TaskCleanupState{ID: uuid.New(), Ended: true, Cleanup: "archived"}, false},
		{store.TaskCleanupState{ID: uuid.New(), Ended: true, Cleanup: "none"}, false},
		{store.TaskCleanupState{ID: uuid.New(), Ended: true, Cleanup: "failed"}, true}, // failed before this process started
		{store.TaskCleanupState{ID: id, Ended: true, Cleanup: "failed"}, false},
	} {
		if got := s.needsDrive(c.state); got != c.want {
			t.Fatalf("needsDrive(%+v) = %v, want %v", c.state, got, c.want)
		}
	}
	f.clock.Advance(time.Minute)
	if !s.needsDrive(store.TaskCleanupState{ID: id, Ended: true, Cleanup: "failed"}) {
		t.Fatal("a failed cleanup whose wait is over is not driven")
	}
}

func TestTaskCleanupStatesListsEndAndCleanup(t *testing.T) {
	f := newCleanupFixture(t)
	states, e := f.s.Store.TaskCleanupStates(context.Background(), []string{"preparing", "running", "waiting", "blocked", "completed", "cancelled"})
	if e != nil {
		t.Fatal(e)
	}
	if len(states) != 1 || states[0] != (store.TaskCleanupState{ID: f.id, Ended: true, Cleanup: "pending"}) {
		t.Fatalf("states = %+v", states)
	}
}
