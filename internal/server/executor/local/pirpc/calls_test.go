package pirpc

import (
	"sync"
	"testing"
	"time"

	"loop-now/internal/server/executor/local/runturn"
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
// output and its message_end ends it with its usage (every count; no window).
func TestCallsFromAssistantMessages(t *testing.T) {
	p := startFake(t, nil)
	rec := &callRecorder{recorder: newRecorder()}
	res, err := p.Prompt(testCtx(t), "!tool=read !usage=100,20,900,50 !sleep=40ms hello", rec)
	if err != nil || res.Outcome != runturn.OutcomeCompleted {
		t.Fatalf("%+v %v", res, err)
	}
	calls := rec.last()
	if len(calls) != 2 {
		t.Fatalf("calls: %+v", calls)
	}
	for i, c := range calls {
		if c.StartedAt == nil || c.FirstTokenAt == nil || c.EndedAt == nil || c.FirstTokenAt.Before(*c.StartedAt) || c.EndedAt.Before(*c.FirstTokenAt) {
			t.Fatalf("call %d times: %+v", i+1, c)
		}
		if !is(c.Input, 100) || !is(c.Output, 20) || !is(c.CacheRead, 900) || !is(c.CacheWrite, 50) || !is(c.Context, 1050) || c.Window != nil {
			t.Fatalf("call %d counts: %+v", i+1, c)
		}
	}
	if calls[1].StartedAt.Before(*calls[0].EndedAt) {
		t.Fatalf("the second call starts after the first ended: %v %v", calls[1].StartedAt, calls[0].EndedAt)
	}
	if gen := calls[1].EndedAt.Sub(*calls[1].FirstTokenAt); gen < 80*time.Millisecond {
		t.Fatalf("the reply streams in 3 parts 40ms apart: %v", gen)
	}
}
