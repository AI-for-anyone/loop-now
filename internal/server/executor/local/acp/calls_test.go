package acp_test

import (
	"sync"
	"testing"
	"time"

	"loop-now/internal/server/executor/local/acp"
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

// testCounts maps a prompt's usage as is (the executor's flavors map what the input includes), leaving out what the
// agent did not give.
func testCounts(u acp.Usage) runturn.CallCounts {
	given := func(v int64, ok bool) *int64 {
		if !ok {
			return nil
		}
		return &v
	}
	return runturn.CallCounts{Input: given(u.Input, u.Given.Input), CacheRead: given(u.CacheRead, u.Given.CacheRead), CacheWrite: given(u.CacheWrite, u.Given.CacheWrite),
		Output: given(u.Output, u.Given.Output)}
}

// Each usage_update ends a call with the context and window it gives; a thought or text is a call's first output and a
// tool's end starts the next call. A prompt with more than one call keeps its counts to itself.
func TestCallsFromUsageUpdates(t *testing.T) {
	h := newHarness(t, "agy")
	c, _ := h.start(acp.Options{CallCounts: testCounts})
	s := &callSink{}
	r, err := c.Prompt(ctx(t), newSession(t, c, h), "fake:calls", s)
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
	if !is(first.Context, 12000) || !is(first.Window, 1048576) || first.Input != nil || first.Output != nil {
		t.Fatalf("first call counts: %+v", first)
	}
	if second.StartedAt == nil || second.StartedAt.Sub(*first.EndedAt) < 60*time.Millisecond || !is(second.Context, 12500) || second.Output != nil {
		t.Fatalf("second call: %+v (first ended %v)", second, first.EndedAt)
	}
}

// A prompt that made one call gives it the prompt's counts: agy's after its one usage_update (the context then is the
// input with the cache), Grok's when it says modelCalls 1 and sends no usage_update (the call ends at the result).
func TestOneCallTakesThePromptsCounts(t *testing.T) {
	for _, tc := range []struct {
		flavor                       string
		input, read, output, context int64
		window                       bool
	}{{"agy", 1200, 800, 30, 2000, true}, {"grok", 1931, 217, 31, 2148, false}} {
		h := newHarness(t, tc.flavor)
		c, _ := h.start(acp.Options{CallCounts: testCounts})
		s := &callSink{}
		r, err := c.Prompt(ctx(t), newSession(t, c, h), "hello", s)
		if err != nil || r.Text != "echo: hello" {
			t.Fatalf("%s: %+v %v", tc.flavor, r, err)
		}
		calls := s.last()
		if len(calls) != 1 {
			t.Fatalf("%s: calls %+v", tc.flavor, calls)
		}
		got := calls[0]
		if !is(got.Input, tc.input) || !is(got.CacheRead, tc.read) || !is(got.Output, tc.output) || !is(got.Context, tc.context) || got.EndedAt == nil || got.FirstTokenAt == nil {
			t.Fatalf("%s: call %+v in %v read %v out %v context %v", tc.flavor, got, got.Input, got.CacheRead, got.Output, got.Context)
		}
		if (got.Window != nil) != tc.window {
			t.Fatalf("%s: window %v", tc.flavor, got.Window)
		}
	}
}

// A prompt that says it made several calls and ended none of them with usage_update leaves no call: its output alone
// is not a call that ended (Grok's modelCalls with no per-call figures).
func TestSeveralCallsWithoutUsageUpdatesLeaveNone(t *testing.T) {
	for _, flavor := range []string{"grok", "agy"} {
		h := newHarness(t, flavor)
		c, _ := h.start(acp.Options{CallCounts: testCounts})
		s := &callSink{}
		r, err := c.Prompt(ctx(t), newSession(t, c, h), "fake:multicall", s)
		if err != nil || r.Text != "called" {
			t.Fatalf("%s: %+v %v", flavor, r, err)
		}
		if calls := s.last(); len(calls) != 0 {
			t.Fatalf("%s: calls %+v", flavor, calls)
		}
	}
}

// Counts the agent leaves out of a one-call prompt stay unknown; the context is then usage_update's.
func TestOneCallKeepsMissingCountsUnknown(t *testing.T) {
	h := newHarness(t, "agy")
	c, _ := h.start(acp.Options{CallCounts: testCounts})
	s := &callSink{}
	if r, err := c.Prompt(ctx(t), newSession(t, c, h), "fake:partialusage", s); err != nil || r.Text != "partial" {
		t.Fatalf("%+v %v", r, err)
	}
	calls := s.last()
	if len(calls) != 1 {
		t.Fatalf("calls: %+v", calls)
	}
	got := calls[0]
	if !is(got.Input, 999) || !is(got.Output, 23) || got.CacheRead != nil || got.CacheWrite != nil || !is(got.Context, 1022) || !is(got.Window, 1048576) {
		t.Fatalf("counts: in %v out %v read %v write %v context %v window %v", got.Input, got.Output, got.CacheRead, got.CacheWrite, got.Context, got.Window)
	}
	if got.FirstTokenAt == nil {
		t.Fatal("no first output")
	}
}
