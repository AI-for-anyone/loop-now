package store_test

import (
	"fmt"
	"testing"
	"time"

	"github.com/google/uuid"

	"loop-now/internal/server/store"
)

func count(v int64) *int64 { return &v }

// A CLI can complete a reply without reporting its context, then give the first context figure at /compact.
func TestCallStatsFirstContextFromManualCompaction(t *testing.T) {
	e := newRecEnv(t)
	reply := e.send(true, "")
	if err := e.s.SetRunRunningWith(e.ctx, reply.ID, 1, store.RunStart{}); err != nil {
		t.Fatal(err)
	}
	if err := e.s.RecordSessionFile(e.ctx, e.agent, "test-session"); err != nil {
		t.Fatal(err)
	}
	if _, _, _, err := e.s.FinishRun(e.ctx, reply.ID, store.RunEnd{Status: "completed", Text: "hello"}); err != nil {
		t.Fatal(err)
	}
	run, err := e.s.InsertConsoleCompactRun(e.ctx, e.agent, uuid.Must(uuid.NewV7()), *e.s.InstanceID, "")
	if err != nil {
		t.Fatal(err)
	}
	if err := e.s.AddEvent(e.ctx, store.LifecycleEvent{
		AgentID: e.agent, RunID: &run.ID, Type: store.EventContextCompaction,
		Data: map[string]any{"reason": "manual", "result": "succeeded", "tokensBefore": 9000, "estimatedTokensAfter": 1200},
	}); err != nil {
		t.Fatal(err)
	}
	stats, err := e.s.AgentCallStats(e.ctx, e.agent)
	if err != nil {
		t.Fatal(err)
	}
	if c := stats.Compaction; c == nil || c.TokensAfter == nil || *c.TokensAfter != 1200 {
		t.Fatalf("expected the first context estimate of 1200 after compaction, got %+v", c)
	}
}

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

// A compaction of the conversation's context that succeeded after its latest call that gave a context, or while no call
// has given one, is said with the call figures (the latest of them, with the counts the CLI gave); one before that
// call, one that failed, a task's and one of an earlier session are not.
func TestCallStatsCompactionAfterLastContext(t *testing.T) {
	e := newRecEnv(t)
	base := time.Date(2026, 12, 11, 10, 0, 0, 0, time.UTC)
	ts := func(ms int) *time.Time { v := base.Add(time.Duration(ms) * time.Millisecond); return &v }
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
	save := func(c store.ModelCall) {
		t.Helper()
		c.AgentID = e.agent
		if err := e.s.SaveModelCall(e.ctx, c, false); err != nil {
			t.Fatal(err)
		}
	}
	compacted := func(run *uuid.UUID, ms int, data map[string]any) {
		t.Helper()
		if err := e.s.AddEvent(e.ctx, store.LifecycleEvent{AgentID: e.agent, RunID: run, Type: store.EventContextCompaction, At: *ts(ms), Data: data}); err != nil {
			t.Fatal(err)
		}
	}
	compaction := func(want string) {
		t.Helper()
		got, err := e.s.AgentCallStats(e.ctx, e.agent)
		if err != nil {
			t.Fatal(err)
		}
		s := "none"
		if c := got.Compaction; c != nil {
			n := func(v *int64) string {
				if v == nil {
					return "-"
				}
				return fmt.Sprint(*v)
			}
			s = fmt.Sprintf("%s %d %s>%s", c.Reason, c.At.Sub(base).Milliseconds(), n(c.TokensBefore), n(c.TokensAfter))
		}
		if s != want {
			t.Fatalf("compaction: got %q, want %q", s, want)
		}
	}

	// No call has given a context yet, and no reply has reached the runtime (a session just imported): a compaction
	// is still the latest word on the context.
	compacted(nil, 0, map[string]any{"reason": "manual", "result": "succeeded", "tokensBefore": 5000, "estimatedTokensAfter": 700})
	compaction("manual 0 5000>700")

	first := reply()
	save(store.ModelCall{RunOrTurn: first.ID, Seq: 1, StartedAt: ts(1000), FirstTokenAt: ts(1500), EndedAt: ts(2000), Context: count(150000)})
	finish(first)
	compaction("none")

	// /compact between replies, with the counts Claude Code gives; a later one that failed and other events are not.
	compacted(nil, 3000, map[string]any{"reason": "manual", "result": "succeeded", "tokensBefore": 150000, "estimatedTokensAfter": 12000})
	compacted(nil, 3500, map[string]any{"reason": "manual", "result": "failed"})
	if err := e.s.AddEvent(e.ctx, store.LifecycleEvent{AgentID: e.agent, Type: store.EventModelRetryStarted, At: *ts(3600), Data: map[string]any{}}); err != nil {
		t.Fatal(err)
	}
	compaction("manual 3000 150000>12000")

	// A compaction in a turn of a task the Agent works in is that task node's, not the Agent's conversation's.
	if _, err := e.s.Pool.Exec(e.ctx, `INSERT INTO lifecycle_events (id, at, agent_id, type, data, task_id, task_turn_id) VALUES ($1, $2, $3, $4, $5, $6, $7)`,
		uuid.Must(uuid.NewV7()), *ts(3700), e.agent, store.EventContextCompaction, `{"reason":"auto","result":"succeeded"}`, uuid.Must(uuid.NewV7()), uuid.Must(uuid.NewV7())); err != nil {
		t.Fatal(err)
	}
	compaction("manual 3000 150000>12000")

	// The next reply's call gives the context after it: the compaction is behind it. A call's mark is its first output,
	// else its end: its start may come before the compaction (the tool result it follows).
	second := reply()
	save(store.ModelCall{RunOrTurn: second.ID, Seq: 1, StartedAt: ts(2500), FirstTokenAt: ts(4000), Context: count(13000)})
	compaction("none")
	save(store.ModelCall{RunOrTurn: second.ID, Seq: 2, StartedAt: ts(5000), EndedAt: ts(6000), Context: count(140000)})
	compaction("none")

	// The CLI compacts by itself in the middle of the reply (Codex: no counts), then the next call has given no
	// context yet; when it gives one, the compaction is behind it.
	compacted(&second.ID, 6500, map[string]any{"reason": "auto", "result": "succeeded"})
	save(store.ModelCall{RunOrTurn: second.ID, Seq: 3, StartedAt: ts(6000), FirstTokenAt: ts(7000)})
	compaction("auto 6500 ->-")
	save(store.ModelCall{RunOrTurn: second.ID, Seq: 3, EndedAt: ts(7200), Context: count(9500)})
	compaction("none")
	finish(second)

	// Of two compactions after the last context figure, the later one is said (Pi names its own reasons).
	compacted(nil, 7500, map[string]any{"reason": "threshold", "result": "succeeded", "tokensBefore": 141000, "estimatedTokensAfter": 9000})
	compaction("threshold 7500 141000>9000")
	compacted(nil, 9000, map[string]any{"reason": "manual", "result": "succeeded"})
	compaction("manual 9000 ->-")

	// A new session starts with no context figure, whatever was compacted before; a compaction in it is said, though
	// none of its replies has given a context.
	if _, err := e.s.ResetSession(e.ctx, e.agent); err != nil {
		t.Fatal(err)
	}
	compaction("none")
	third := reply()
	save(store.ModelCall{RunOrTurn: third.ID, Seq: 1, StartedAt: ts(10000), FirstTokenAt: ts(10500), EndedAt: ts(11000)})
	finish(third)
	compaction("none")
	compacted(nil, int(time.Since(base).Milliseconds())+1000, map[string]any{"reason": "manual", "result": "succeeded"})
	if got, err := e.s.AgentCallStats(e.ctx, e.agent); err != nil || got.Compaction == nil || got.Compaction.Reason != "manual" || got.LastContextCall != nil {
		t.Fatalf("a compaction of the new session: %+v %v", got, err)
	}
}
