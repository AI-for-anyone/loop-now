package store_test

import (
	"testing"
	"time"

	"loop-now/internal/server/store"
)

func count(v int64) *int64 { return &v }

// A call is kept when it starts giving output and again when it ends; the later report adds what it has and keeps
// what it lacks. The conversation's figures are about its latest reply that reached the runtime, whether or not it has
// calls kept, with the latest call that gave its context and the totals over the current session's replies; a new
// session starts from nothing.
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
	// reply sends a message whose run reached the runtime.
	reply := func() store.Run {
		t.Helper()
		r := e.send(true, "")
		if err := e.s.SetRunRunningWith(e.ctx, r.ID, 1, store.RunStart{}); err != nil {
			t.Fatal(err)
		}
		return r
	}
	finish := func(r store.Run) {
		t.Helper()
		if _, _, _, err := e.s.FinishRun(e.ctx, r.ID, store.RunEnd{Status: "completed", Text: "done"}); err != nil {
			t.Fatal(err)
		}
	}
	reported := func(r store.Run, calls int64) {
		t.Helper()
		if err := e.s.AddUsage(e.ctx, store.UsageRecord{AgentID: e.agent, RunID: &r.ID, Kind: store.UsageAssistant, Input: 10, Calls: count(calls), CallContext: count(10)}); err != nil {
			t.Fatal(err)
		}
	}

	empty, err := e.s.AgentCallStats(e.ctx, e.agent)
	if err != nil || empty.RunID != nil || len(empty.Calls) != 0 || empty.Totals.Calls != 0 || empty.Totals.DurationMs != nil || empty.LastContextCall != nil {
		t.Fatalf("no calls: %+v %v", empty, err)
	}

	first := reply()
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
	finish(first)

	second := reply()
	save(store.ModelCall{RunOrTurn: second.ID, Seq: 1, StartedAt: ts(5000), FirstTokenAt: ts(5500), EndedAt: ts(6000), Context: count(1500), Output: count(10)})
	save(store.ModelCall{RunOrTurn: second.ID, Seq: 2, StartedAt: nil, FirstTokenAt: ts(7000), EndedAt: ts(8000), Context: count(1700), CacheRead: count(1500), Output: count(30)})
	reported(second, 2)
	got, err := e.s.AgentCallStats(e.ctx, e.agent)
	if err != nil || got.RunID == nil || *got.RunID != second.ID || len(got.Calls) != 2 || got.Calls[1].Seq != 2 || got.ReportedCalls == nil || *got.ReportedCalls != 2 {
		t.Fatalf("latest reply: %+v %v", got, err)
	}
	tot := got.Totals
	// Durations: 3000 ms + 1000 ms (the call with no start is left out); context and cache reads over the two calls
	// that have both.
	if tot.Replies != 2 || tot.Calls != 3 || tot.DurationMs == nil || *tot.DurationMs != 4000 || *tot.Context != 2700 || *tot.CacheRead != 2400 {
		t.Fatalf("totals: replies %d calls %d duration %v context %v cacheRead %v", tot.Replies, tot.Calls, tot.DurationMs, tot.Context, tot.CacheRead)
	}
	finish(second)

	// A reply whose runtime reported 3 calls and gave no per-call figures is still the latest; the context comes from
	// the latest call that gave one.
	third := reply()
	reported(third, 3)
	got, err = e.s.AgentCallStats(e.ctx, e.agent)
	if err != nil || got.RunID == nil || *got.RunID != third.ID || len(got.Calls) != 0 || got.ReportedCalls == nil || *got.ReportedCalls != 3 {
		t.Fatalf("a reply with no calls kept: %+v %v", got, err)
	}
	if c := got.LastContextCall; c == nil || c.RunOrTurn != second.ID || c.Seq != 2 || *c.Context != 1700 {
		t.Fatalf("last context: %+v", got.LastContextCall)
	}
	if got.Totals.Replies != 3 || got.Totals.Calls != 6 {
		t.Fatalf("totals count the reported calls: %+v", got.Totals)
	}
	finish(third)

	if _, err := e.s.ResetSession(e.ctx, e.agent); err != nil {
		t.Fatal(err)
	}
	fresh, err := e.s.AgentCallStats(e.ctx, e.agent)
	if err != nil || fresh.RunID != nil || fresh.Totals.Calls != 0 || fresh.LastContextCall != nil {
		t.Fatalf("a new session starts from nothing: %+v %v", fresh, err)
	}
	// A message that has not reached the runtime is no reply yet.
	e.send(false, "queue")
	if queued, err := e.s.AgentCallStats(e.ctx, e.agent); err != nil || queued.RunID != nil || queued.Totals.Replies != 0 {
		t.Fatalf("a queued message: %+v %v", queued, err)
	}
}

// A reply still going counts the calls kept that its runtime has not reported yet; the calls' time is summed before it
// is rounded; a call keeps the model its reply was sent with.
func TestModelCallTotalsWhileReplying(t *testing.T) {
	e := newRecEnv(t)
	base := time.Date(2026, 12, 8, 10, 0, 0, 0, time.UTC)
	us := func(v int) *time.Time { x := base.Add(time.Duration(v) * time.Microsecond); return &x }
	r := e.send(true, "")
	if err := e.s.SetRunRunningWith(e.ctx, r.ID, 1, store.RunStart{}); err != nil {
		t.Fatal(err)
	}
	for _, c := range []store.ModelCall{
		{Seq: 1, Provider: "pi", ModelID: "fake-model", StartedAt: us(0), FirstTokenAt: us(100), EndedAt: us(355), Context: count(10)},
		{Seq: 2, Provider: "pi", ModelID: "fake-model", StartedAt: us(1000), FirstTokenAt: us(1100), EndedAt: us(1905)},
	} {
		c.AgentID, c.RunOrTurn = e.agent, r.ID
		if err := e.s.SaveModelCall(e.ctx, c, false); err != nil {
			t.Fatal(err)
		}
	}
	// The runtime has reported its first call only.
	if err := e.s.AddUsage(e.ctx, store.UsageRecord{AgentID: e.agent, RunID: &r.ID, Kind: store.UsageAssistant, Input: 10, Calls: count(1), CallContext: count(10)}); err != nil {
		t.Fatal(err)
	}
	got, err := e.s.AgentCallStats(e.ctx, e.agent)
	if err != nil || got.Totals.Calls != 2 || got.ReportedCalls == nil || *got.ReportedCalls != 1 {
		t.Fatalf("calls while replying: %+v %v", got, err)
	}
	// 355 µs + 905 µs = 1.26 ms.
	if got.Totals.DurationMs == nil || *got.Totals.DurationMs != 1 {
		t.Fatalf("duration: %v", got.Totals.DurationMs)
	}
	if c := got.Calls[1]; c.Provider != "pi" || c.ModelID != "fake-model" {
		t.Fatalf("model: %+v", c)
	}
}
