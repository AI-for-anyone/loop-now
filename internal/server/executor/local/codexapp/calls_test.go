package codexapp_test

import (
	"sync"
	"testing"
	"time"

	"loop-now/internal/server/executor/local/codexapp"
	"loop-now/internal/server/executor/local/runturn"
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
// as cache reads, no cache writes) and the window; the reasoning or the reply beginning is the first output; the second
// call starts when the command's result came back, after the first call's usage.
func TestCallsFromTokenUsage(t *testing.T) {
	h := newHarness(t)
	c := h.start()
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
	if len(calls) != 2 {
		t.Fatalf("calls: %+v", calls)
	}
	first, second := calls[0], calls[1]
	if first.StartedAt == nil || first.FirstTokenAt == nil || first.EndedAt == nil || first.FirstTokenAt.Sub(*first.StartedAt) < 40*time.Millisecond ||
		first.EndedAt.Sub(*first.FirstTokenAt) < 80*time.Millisecond {
		t.Fatalf("first call times: %+v", first)
	}
	if !is(first.Input, 1000) || !is(first.CacheRead, 4000) || first.CacheWrite != nil || !is(first.Output, 60) || !is(first.Context, 5000) || !is(first.Window, 258400) {
		t.Fatalf("first call counts: in %v read %v write %v out %v context %v window %v", first.Input, first.CacheRead, first.CacheWrite, first.Output, first.Context, first.Window)
	}
	if second.StartedAt == nil || second.StartedAt.Sub(*first.EndedAt) < 60*time.Millisecond || second.FirstTokenAt == nil ||
		second.FirstTokenAt.Sub(*second.StartedAt) < 40*time.Millisecond || second.EndedAt == nil {
		t.Fatalf("second call times: %+v (first ended %v)", second, first.EndedAt)
	}
	if !is(second.Input, 200) || !is(second.CacheRead, 5000) || !is(second.Output, 30) || !is(second.Context, 5200) {
		t.Fatalf("second call counts: %+v", second)
	}
}
