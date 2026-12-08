package ccstream_test

import (
	"fmt"
	"sync"
	"testing"

	"loop-now/internal/server/executor/local/ccstream"
	"loop-now/internal/server/executor/local/runturn"
	"loop-now/internal/server/executor/local/runturn/runturntest"
)

// callSink is a sink that keeps the model calls reported to it.
type callSink struct {
	*sink
	mu    sync.Mutex
	calls []runturn.Call
}

func (s *callSink) ModelCall(c runturn.Call) {
	s.mu.Lock()
	s.calls = append(s.calls, c)
	s.mu.Unlock()
}

// last is the last report of each call, in the order the calls began.
func (s *callSink) last() []runturn.Call {
	s.mu.Lock()
	defer s.mu.Unlock()
	var keys []uint64
	by := map[uint64]runturn.Call{}
	for _, c := range s.calls {
		if _, seen := by[c.Key]; !seen {
			keys = append(keys, c.Key)
		}
		by[c.Key] = c
	}
	out := make([]runturn.Call, 0, len(keys))
	for _, k := range keys {
		out = append(out, by[k])
	}
	return out
}

func is(p *int64, want int64) bool { return p != nil && *p == want }

// Each API message of the session is a call: message_start gives its input and cache counts, its first content block
// with content its first output (thinking and text blocks start empty), message_delta its output and message_stop its
// end; the first call starts when the message was sent, the second when the tool result came back. The window comes
// from Claude Code's last report of the model, so only the second turn's calls have it. The times are checked against
// the line each should come from, as read by the client (each line has a time of its own).
func TestCallsFromStreamEvents(t *testing.T) {
	clock := &runturntest.LineClock{}
	c := start(t, ccstream.Options{Clock: clock.Clock()})
	for turn := 1; turn <= 2; turn++ {
		s := &callSink{sink: newSink()}
		res, err := c.Prompt(ctx(t), "fake:streamcalls", s)
		if err != nil || res.Text != "streamed" {
			t.Fatalf("turn %d: %+v %v", turn, res, err)
		}
		calls := s.last()
		if len(calls) != 2 {
			t.Fatalf("turn %d: calls = %+v", turn, calls)
		}
		first, second := calls[0], calls[1]
		sent := clock.Own(turn)
		firstEnd := clock.Line(sent, `"message_stop"`)
		toolResult := clock.Line(firstEnd, `"tool_result"`)
		name := func(what string) string { return fmt.Sprintf("turn %d: %s", turn, what) }
		clock.Expect(t, name("first call's start (the message sent)"), first.StartedAt, sent)
		clock.Expect(t, name("first call's first output (its first thinking; the empty thinking block is none)"), first.FirstTokenAt,
			clock.Line(sent, `"thinking_delta"`))
		clock.Expect(t, name("first call's end"), first.EndedAt, firstEnd)
		clock.Expect(t, name("second call's start (the tool result)"), second.StartedAt, toolResult)
		clock.Expect(t, name("second call's first output (its first text; the empty text block is none)"), second.FirstTokenAt,
			clock.Line(toolResult, `"text_delta"`))
		clock.Expect(t, name("second call's end"), second.EndedAt, clock.Line(toolResult, `"message_stop"`))
		if t.Failed() {
			t.FailNow()
		}
		if !is(first.Input, 120) || !is(first.CacheWrite, 800) || !is(first.CacheRead, 15000) || !is(first.Output, 42) || !is(first.Context, 15920) {
			t.Fatalf("turn %d: first call counts in %v write %v read %v out %v context %v", turn, first.Input, first.CacheWrite, first.CacheRead, first.Output, first.Context)
		}
		if !is(second.Output, 25) || !is(second.Context, 15980) {
			t.Fatalf("turn %d: second call counts out %v context %v", turn, second.Output, second.Context)
		}
		if turn == 1 && (first.Window != nil || second.Window != nil) {
			t.Fatalf("turn 1: no window known yet: %v %v", first.Window, second.Window)
		}
		if turn == 2 && (!is(first.Window, 200000) || !is(second.Window, 200000)) {
			t.Fatalf("turn 2: window %v %v, want 200000", first.Window, second.Window)
		}
	}
}

// A sink that keeps no calls gets the reply as before.
func TestCallsWithPlainSink(t *testing.T) {
	c := start(t, ccstream.Options{})
	res, err := c.Prompt(ctx(t), "fake:streamcalls", newSink())
	if err != nil || res.Text != "streamed" {
		t.Fatalf("%+v %v", res, err)
	}
}
