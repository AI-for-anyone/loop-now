package pirpc

import (
	"sync"
	"testing"

	"loop-now/internal/server/executor/local/runturn"
	"loop-now/internal/server/executor/local/runturn/runturntest"
)

type callRecorder struct {
	*recorder
	cmu   sync.Mutex
	calls []runturn.Call
}

func (r *callRecorder) ModelCall(c runturn.Call) {
	r.cmu.Lock()
	r.calls = append(r.calls, c)
	r.cmu.Unlock()
}

func (r *callRecorder) last() []runturn.Call {
	r.cmu.Lock()
	defer r.cmu.Unlock()
	var keys []uint64
	by := map[uint64]runturn.Call{}
	for _, c := range r.calls {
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

// Each assistant message of a turn is a call: Pi's turn_start begins it, its first tool call or text is its first
// output and its message_end ends it with its usage (every count; no window). The times are checked against the line
// each should come from, as read by the client (each line has a time of its own).
func TestCallsFromAssistantMessages(t *testing.T) {
	clock := &runturntest.LineClock{}
	p := startFakeWith(t, clock.Clock(), nil)
	rec := &callRecorder{recorder: newRecorder()}
	res, err := p.Prompt(testCtx(t), "!tool=read !usage=100,20,900,50 hello", rec)
	if err != nil || res.Outcome != runturn.OutcomeCompleted {
		t.Fatalf("%+v %v", res, err)
	}
	calls := rec.last()
	if len(calls) != 2 {
		t.Fatalf("calls: %+v", calls)
	}
	for i, c := range calls {
		if !is(c.Input, 100) || !is(c.Output, 20) || !is(c.CacheRead, 900) || !is(c.CacheWrite, 50) || !is(c.Context, 1050) || c.Window != nil {
			t.Fatalf("call %d counts: %+v", i+1, c)
		}
	}
	sent := clock.Own(1)
	firstEnd := clock.Line(sent, `"message_end"`, `"role":"assistant"`)
	secondStart := clock.Line(firstEnd, `"turn_start"`)
	clock.Expect(t, "first call's start (Pi's first turn_start)", calls[0].StartedAt, clock.Line(sent, `"turn_start"`))
	clock.Expect(t, "first call's first output (its tool call)", calls[0].FirstTokenAt, clock.Line(sent, `"toolcall_start"`))
	clock.Expect(t, "first call's end (its message_end)", calls[0].EndedAt, firstEnd)
	clock.Expect(t, "second call's start (Pi's next turn_start, after the tool ended)", calls[1].StartedAt, secondStart)
	clock.Expect(t, "second call's first output (the first of the reply's 3 parts)", calls[1].FirstTokenAt, clock.Line(secondStart, `"text_delta"`))
	clock.Expect(t, "second call's end (its message_end)", calls[1].EndedAt, clock.Line(secondStart, `"message_end"`, `"role":"assistant"`))
}

// A count Pi leaves out of a message's usage stays unknown (and so does the context it needs); blocks that start empty
// (thinking, text, a tool call with no name yet) are no output: the call's first output is its first text.
func TestCallsKeepMissingCountsAndWaitForText(t *testing.T) {
	clock := &runturntest.LineClock{}
	f := newPipeFakeWith(t, clock.Clock())
	rec := &callRecorder{recorder: newRecorder()}
	ch := goPrompt(testCtx(t), f.c, "hi", rec)
	id := f.expect("prompt")
	assistant := func(content []any) map[string]any {
		return map[string]any{"role": "assistant", "content": content, "provider": "anthropic", "model": "m", "stopReason": "stop",
			"usage": map[string]any{"input": 999, "output": 23}}
	}
	f.send(okResp(id, "prompt", map[string]any{"disposition": "started"}),
		`{"type":"turn_start"}`,
		jsonLine(map[string]any{"type": "message_start", "message": assistant(nil)}),
		jsonLine(map[string]any{"type": "message_update", "assistantMessageEvent": map[string]any{"type": "thinking_start", "contentIndex": 0}}),
		jsonLine(map[string]any{"type": "message_update", "assistantMessageEvent": map[string]any{"type": "thinking_delta", "contentIndex": 0, "delta": ""}}),
		jsonLine(map[string]any{"type": "message_update", "assistantMessageEvent": map[string]any{"type": "toolcall_start", "contentIndex": 1,
			"partial": map[string]any{"role": "assistant", "content": []any{map[string]any{"type": "thinking", "thinking": ""}, map[string]any{"type": "toolCall", "id": "c1", "name": ""}}}}}),
		jsonLine(map[string]any{"type": "message_update", "assistantMessageEvent": map[string]any{"type": "text_start", "contentIndex": 2}}),
		jsonLine(map[string]any{"type": "message_update", "assistantMessageEvent": map[string]any{"type": "text_delta", "contentIndex": 0, "delta": "ok"}}),
		jsonLine(map[string]any{"type": "message_end", "message": assistant([]any{map[string]any{"type": "text", "text": "ok"}})}),
		evSettled(false))
	if out := recvPrompt(t, ch); out.err != nil || out.res.Outcome != OutcomeCompleted {
		t.Fatalf("%+v %v", out.res, out.err)
	}
	calls := rec.last()
	if len(calls) != 1 {
		t.Fatalf("calls: %+v", calls)
	}
	c := calls[0]
	if !is(c.Input, 999) || !is(c.Output, 23) || c.CacheRead != nil || c.CacheWrite != nil || c.Context != nil {
		t.Fatalf("counts: in %v out %v read %v write %v context %v", c.Input, c.Output, c.CacheRead, c.CacheWrite, c.Context)
	}
	sent := clock.Own(1)
	clock.Expect(t, "the call's start (Pi's turn_start)", c.StartedAt, clock.Line(sent, `"turn_start"`))
	clock.Expect(t, "the call's first output (its first text; the empty blocks are none)", c.FirstTokenAt, clock.Line(sent, `"text_delta"`))
	clock.Expect(t, "the call's end (its message_end)", c.EndedAt, clock.Line(sent, `"message_end"`))
}
