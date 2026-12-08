package codexapp_test

import (
	"sync"
	"testing"

	"loop-now/internal/server/executor/local/codexapp"
	"loop-now/internal/server/executor/local/runturn"
	"loop-now/internal/server/executor/local/runturn/runturntest"
)

type callSink struct {
	sink
	cmu   sync.Mutex
	calls []runturn.Call
}

func (s *callSink) ModelCall(c runturn.Call) {
	s.cmu.Lock()
	s.calls = append(s.calls, c)
	s.cmu.Unlock()
}

func (s *callSink) last() []runturn.Call {
	s.cmu.Lock()
	defer s.cmu.Unlock()
	var keys []uint64
	by := map[uint64]runturn.Call{}
	for _, c := range s.calls {
		if _, seen := by[c.Key]; !seen {
			keys = append(keys, c.Key)
		}
		by[c.Key] = c
	}
	out := []runturn.Call{}
	for _, k := range keys {
		out = append(out, by[k])
	}
	return out
}

func is(p *int64, want int64) bool { return p != nil && *p == want }

// Each thread/tokenUsage/updated ends a call with its last breakdown (input without the cached part, the cached part
// as cache reads, no cache writes) and the window; the first call starts when Codex says its turn started, the reasoning
// or the reply beginning is the first output (an empty item is none); the second call starts when the command's result
// came back, after the first call's usage. The times are checked against the message each should come from, as read by
// the client (each message has a time of its own).
func TestCallsFromTokenUsage(t *testing.T) {
	h := newHarness(t)
	clock := &runturntest.LineClock{}
	c := h.startWith(codexapp.Options{Clock: clock.Clock()})
	thread, err := c.StartThread(ctx(t), codexapp.ThreadOptions{Model: "gpt-test", Cwd: t.TempDir()})
	if err != nil {
		t.Fatal(err)
	}
	s := &callSink{}
	r, err := c.Turn(ctx(t), "fake:calls", codexapp.TurnOptions{ThreadID: thread, Model: "gpt-test", Effort: "high"}, s)
	if err != nil || r.Text != "called" {
		t.Fatalf("%+v %v", r, err)
	}
	calls := s.last()
	// The usage of another thread's call is not one of this turn's calls.
	if len(calls) != 2 {
		t.Fatalf("calls: %+v", calls)
	}
	first, second := calls[0], calls[1]
	sent := clock.Own(1)
	firstEnd := clock.Line(sent, `"thread/tokenUsage/updated"`)
	commandEnd := clock.Line(firstEnd, `"item/completed"`, `"commandExecution"`)
	clock.Expect(t, "first call's start (turn/started)", first.StartedAt, clock.Line(sent, `"turn/started"`))
	clock.Expect(t, "first call's first output (its first reasoning text; the empty reasoning item is none)", first.FirstTokenAt,
		clock.Line(sent, `"item/reasoning/summaryTextDelta"`))
	clock.Expect(t, "first call's end (its usage)", first.EndedAt, firstEnd)
	clock.Expect(t, "second call's start (the command's end)", second.StartedAt, commandEnd)
	clock.Expect(t, "second call's first output (its first reply text; the empty reply item is none)", second.FirstTokenAt,
		clock.Line(commandEnd, `"item/agentMessage/delta"`))
	clock.Expect(t, "second call's end (its usage)", second.EndedAt, clock.Line(commandEnd, `"thread/tokenUsage/updated"`))
	if t.Failed() {
		t.FailNow()
	}
	if !is(first.Input, 1000) || !is(first.CacheRead, 4000) || first.CacheWrite != nil || !is(first.Output, 60) || !is(first.Context, 5000) || !is(first.Window, 258400) {
		t.Fatalf("first call counts: in %v read %v write %v out %v context %v window %v", first.Input, first.CacheRead, first.CacheWrite, first.Output, first.Context, first.Window)
	}
	if !is(second.Input, 200) || !is(second.CacheRead, 5000) || !is(second.Output, 30) || !is(second.Context, 5200) {
		t.Fatalf("second call counts: %+v", second)
	}
}

// A count Codex leaves out stays unknown: with no cached part given, neither the cache reads nor the input without them
// are known; the context is its input count.
func TestCallsKeepMissingCountsUnknown(t *testing.T) {
	h := newHarness(t)
	c := h.start()
	thread, err := c.StartThread(ctx(t), codexapp.ThreadOptions{Model: "gpt-test", Cwd: t.TempDir()})
	if err != nil {
		t.Fatal(err)
	}
	s := &callSink{}
	if r, err := c.Turn(ctx(t), "fake:partialusage", codexapp.TurnOptions{ThreadID: thread, Model: "gpt-test"}, s); err != nil || r.Text != "partial" {
		t.Fatalf("%+v %v", r, err)
	}
	calls := s.last()
	if len(calls) != 1 {
		t.Fatalf("calls: %+v", calls)
	}
	got := calls[0]
	if got.Input != nil || got.CacheRead != nil || got.CacheWrite != nil || !is(got.Output, 23) || !is(got.Context, 999) || got.Window != nil {
		t.Fatalf("counts: in %v read %v write %v out %v context %v window %v", got.Input, got.CacheRead, got.CacheWrite, got.Output, got.Context, got.Window)
	}
}
