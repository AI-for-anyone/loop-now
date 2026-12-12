package httpapi_test

import (
	"context"
	"testing"
	"time"

	"loop-now/internal/server/apitypes"
	"loop-now/internal/server/store"
)

// The Agent's call figures and the run timeline's calls conform to the contract: the latest reply's calls in order,
// a figure the CLI did not give as null, and the totals.
func TestAgentCallStatsContract(t *testing.T) {
	e := newEnv(t)
	ctx := context.Background()
	agent, a := e.newAgent("calls")
	empty := decode[apitypes.CallStats](t, e.expect(200, "GET", a+"/call-stats", nil))
	if empty.RunID != nil || len(empty.Calls) != 0 || empty.Totals.Calls != 0 || empty.ReportedCalls != nil || empty.LastContextCall != nil {
		t.Fatalf("no calls yet: %+v", empty)
	}
	e.expect(202, "POST", a+"/messages", map[string]any{"text": "Hello"})
	waitIdle(t, e, a)
	runID := e.lastReply(a).Run.ID
	start := time.Now().UTC().Truncate(time.Millisecond)
	first, end := start.Add(1500*time.Millisecond), start.Add(3*time.Second)
	n := func(v int64) *int64 { return &v }
	for _, c := range []store.ModelCall{
		{Seq: 2, StartedAt: &end, FirstTokenAt: nil, Context: n(18000)},
		{Seq: 1, StartedAt: &start, FirstTokenAt: &first, EndedAt: &end, Input: n(52), CacheRead: n(17000), CacheWrite: n(0), Output: n(421), Context: n(17052), Window: n(512000)},
	} {
		c.AgentID, c.RunOrTurn = agent.ID, runID
		if err := e.st.SaveModelCall(ctx, c, false); err != nil {
			t.Fatal(err)
		}
	}
	stats := decode[apitypes.CallStats](t, e.expect(200, "GET", a+"/call-stats", nil))
	if stats.RunID == nil || *stats.RunID != runID || len(stats.Calls) != 2 || stats.Calls[0].Seq != 1 || stats.Calls[1].EndedAt != nil ||
		stats.Totals.Replies != 1 || stats.Totals.DurationMs == nil || *stats.Totals.DurationMs != 3000 {
		t.Fatalf("call figures: %+v", stats)
	}
	if c := stats.LastContextCall; c == nil || c.Seq != 2 || *c.Context != 18000 {
		t.Fatalf("last context call: %+v", stats.LastContextCall)
	}
	if stats.Compaction != nil {
		t.Fatalf("no compaction yet: %+v", stats.Compaction)
	}

	// /compact after that reply: the Agent's stream says so, and the figures say the context after it.
	ch, stop := readSSE(t, e, a, "")
	next(t, ch)
	after := end.Add(time.Second)
	if err := e.st.AddEvent(ctx, store.LifecycleEvent{AgentID: agent.ID, Type: store.EventContextCompaction, At: after,
		Data: map[string]any{"reason": "manual", "result": "succeeded", "tokensBefore": 18000, "estimatedTokensAfter": 2100}}); err != nil {
		t.Fatal(err)
	}
	c, _ := store.ContextCompactionOf(after, map[string]any{"reason": "manual", "result": "succeeded", "tokensBefore": int64(18000), "estimatedTokensAfter": int64(2100)})
	e.conv.Compacted(agent.ID, nil, c)
	ev := next(t, ch)
	stop()
	e.v.ValidateSSE(ev.event, []byte(ev.data))
	if said := decode[apitypes.SseContextCompacted](t, []byte(ev.data)); ev.event != apitypes.EventContextCompacted || said.RunID != nil ||
		said.Compaction.Reason != "manual" || *said.Compaction.TokensAfter != 2100 {
		t.Fatalf("compaction event: %+v", ev)
	}
	stats = decode[apitypes.CallStats](t, e.expect(200, "GET", a+"/call-stats", nil))
	if c := stats.Compaction; c == nil || !c.At.Equal(after) || c.Reason != "manual" || *c.TokensBefore != 18000 || *c.TokensAfter != 2100 {
		t.Fatalf("compaction: %+v", stats.Compaction)
	}

	tl := decode[apitypes.RunTimeline](t, e.expect(200, "GET", a+"/runs/"+runID.String()+"/timeline", nil))
	if len(tl.Calls) != 2 || *tl.Calls[0].Output != 421 {
		t.Fatalf("timeline calls: %+v", tl.Calls)
	}
	e.expect(404, "GET", "/agents/"+start.Format("20060102")+"/call-stats", nil)
}
