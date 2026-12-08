package store_test

import (
	"testing"
	"time"

	"loop-now/internal/server/store"
)

func count(v int64) *int64 { return &v }

// A call is kept when it starts giving output and again when it ends; the later report adds what it has and keeps
// what it lacks. The conversation's figures are the latest reply's calls and the totals over the current session's
// replies; a new session starts from nothing.
func TestModelCallsKeptAndSummed(t *testing.T) {
	e := newRecEnv(t)
	base := time.Date(2026, 12, 8, 10, 0, 0, 0, time.UTC)
	ts := func(ms int) *time.Time { v := base.Add(time.Duration(ms) * time.Millisecond); return &v }
	save := func(c store.ModelCall) {
		t.Helper()
		c.AgentID = e.agent
		if err := e.s.SaveModelCall(e.ctx, c, false); err != nil {
			t.Fatal(err)
		}
	}

	empty, err := e.s.AgentCallStats(e.ctx, e.agent)
	if err != nil || empty.RunID != nil || len(empty.Calls) != 0 || empty.Totals.Calls != 0 || empty.Totals.DurationMs != nil {
		t.Fatalf("no calls: %+v %v", empty, err)
	}

	first := e.send(true, "")
	save(store.ModelCall{RunOrTurn: first.ID, Seq: 1, StartedAt: ts(0), FirstTokenAt: ts(1000), Input: count(100), CacheRead: count(900),
		CacheWrite: count(0), Context: count(1000)})
	save(store.ModelCall{RunOrTurn: first.ID, Seq: 1, FirstTokenAt: ts(1000), EndedAt: ts(3000), Output: count(200)})
	calls, err := e.s.ModelCalls(e.ctx, first.ID)
	if err != nil || len(calls) != 1 {
		t.Fatalf("calls: %+v %v", calls, err)
	}
	if c := calls[0]; c.StartedAt == nil || !c.StartedAt.Equal(base) || c.EndedAt == nil || *c.Input != 100 || *c.Output != 200 || *c.Context != 1000 || c.Window != nil {
		t.Fatalf("merged call: %+v", c)
	}

	if _, _, _, err := e.s.FinishRun(e.ctx, first.ID, store.RunEnd{Status: "completed", Text: "done"}); err != nil {
		t.Fatal(err)
	}
	second := e.send(true, "")
	save(store.ModelCall{RunOrTurn: second.ID, Seq: 1, StartedAt: ts(5000), FirstTokenAt: ts(5500), EndedAt: ts(6000), Context: count(1500), Output: count(10)})
	save(store.ModelCall{RunOrTurn: second.ID, Seq: 2, StartedAt: nil, FirstTokenAt: ts(7000), EndedAt: ts(8000), Context: count(1700), CacheRead: count(1500), Output: count(30)})

	got, err := e.s.AgentCallStats(e.ctx, e.agent)
	if err != nil || got.RunID == nil || *got.RunID != second.ID || len(got.Calls) != 2 || got.Calls[1].Seq != 2 {
		t.Fatalf("latest reply: %+v %v", got, err)
	}
	tot := got.Totals
	// Durations: 3000 ms + 1000 ms (the call with no start is left out); context and cache reads over the two calls
	// that have both.
	if tot.Replies != 2 || tot.Calls != 3 || tot.DurationMs == nil || *tot.DurationMs != 4000 || *tot.Context != 2700 || *tot.CacheRead != 2400 {
		t.Fatalf("totals: replies %d calls %d duration %v context %v cacheRead %v", tot.Replies, tot.Calls, tot.DurationMs, tot.Context, tot.CacheRead)
	}

	if _, _, _, err := e.s.FinishRun(e.ctx, second.ID, store.RunEnd{Status: "completed", Text: "done"}); err != nil {
		t.Fatal(err)
	}
	if _, err := e.s.ResetSession(e.ctx, e.agent); err != nil {
		t.Fatal(err)
	}
	fresh, err := e.s.AgentCallStats(e.ctx, e.agent)
	if err != nil || fresh.RunID != nil || fresh.Totals.Calls != 0 {
		t.Fatalf("a new session starts from nothing: %+v %v", fresh, err)
	}
}
