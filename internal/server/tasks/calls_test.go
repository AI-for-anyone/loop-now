package tasks

import (
	"context"
	"encoding/json"
	"testing"
	"time"

	"github.com/google/uuid"

	"loop-now/internal/server/apitypes"
	"loop-now/internal/server/auth"
	"loop-now/internal/server/executor"
	"loop-now/internal/server/store"
)

// A model call of a task instance's turn is kept on the turn and goes to the task's event stream; the node's call
// figures give the turn's calls and totals, for the console only and for a node of the task only.
func TestTaskNodeCalls(t *testing.T) {
	s, id, p := fixture(t, false)
	ctx := context.Background()
	tt := turn(t, s, id)
	obs := &Observer{Store: s.Store, Normal: executor.NopObserver{}, Timeout: 5 * time.Second}
	start := time.Now().UTC().Truncate(time.Millisecond)
	first, end := start.Add(900*time.Millisecond), start.Add(2*time.Second)
	n := func(v int64) *int64 { return &v }
	obs.ModelCall(p.RuntimeID, tt.ID, executor.ModelCall{Seq: 1, StartedAt: &start, FirstTokenAt: &first, Context: n(4000)})
	obs.ModelCall(p.RuntimeID, tt.ID, executor.ModelCall{Seq: 1, StartedAt: &start, FirstTokenAt: &first, EndedAt: &end, Input: n(100), CacheRead: n(3900),
		CacheWrite: n(0), Output: n(50), Context: n(4000), Window: n(200000)})

	events, err := s.Store.TaskEvents(ctx, &id, nil, 0, 1000)
	if err != nil {
		t.Fatal(err)
	}
	var updates []apitypes.TaskNodeCallUpdated
	for _, e := range events {
		if e.Type == apitypes.EventNodeCall {
			var v apitypes.TaskNodeCallUpdated
			if err := json.Unmarshal(e.Data, &v); err != nil {
				t.Fatal(err)
			}
			updates = append(updates, v)
		}
	}
	if len(updates) != 2 || updates[0].NodeRunID != tt.NodeRunID || updates[0].RunID != tt.ID || updates[0].Call.EndedAt != nil ||
		updates[1].Call.EndedAt == nil || *updates[1].Call.Output != 50 {
		t.Fatalf("call events: %+v", updates)
	}

	console := auth.Principal{Kind: auth.KindConsole}
	stats, err := s.NodeCallStats(ctx, console, id, tt.NodeRunID)
	if err != nil || stats.RunID == nil || *stats.RunID != tt.ID || len(stats.Calls) != 1 || stats.Totals.Calls != 1 || stats.Totals.DurationMs == nil ||
		*stats.Totals.DurationMs != 2000 || *stats.Calls[0].ContextWindow != 200000 {
		t.Fatalf("node call figures: %+v %v", stats, err)
	}
	if _, err := s.NodeCallStats(ctx, console, id, uuid.Must(uuid.NewV7())); err == nil {
		t.Fatal("a node of no task is not found")
	}
	if _, err := s.NodeCallStats(ctx, auth.Principal{Kind: auth.KindAgent}, id, tt.NodeRunID); err == nil {
		t.Fatal("only the console reads a node's call figures")
	}
	if stats.Compaction != nil {
		t.Fatalf("no compaction yet: %+v", stats.Compaction)
	}

	// The CLI compacts the context by itself after that call: the task's stream says so and the node's figures say
	// the context after it; a compaction that failed is not said.
	compactedAt := end.Add(time.Second)
	obs.Event(p.RuntimeID, &tt.ID, executor.Event{Type: store.EventContextCompaction, At: compactedAt, Data: map[string]any{"reason": "auto", "result": "failed"}})
	obs.Event(p.RuntimeID, &tt.ID, executor.Event{Type: store.EventContextCompaction, At: compactedAt, Data: map[string]any{"reason": "auto", "result": "succeeded",
		"tokensBefore": int64(4000), "estimatedTokensAfter": int64(600)}})
	if events, err = s.Store.TaskEvents(ctx, &id, nil, 0, 1000); err != nil {
		t.Fatal(err)
	}
	var compactions []apitypes.TaskNodeContextCompacted
	for _, e := range events {
		if e.Type == apitypes.EventNodeContextCompacted {
			var v apitypes.TaskNodeContextCompacted
			if err := json.Unmarshal(e.Data, &v); err != nil {
				t.Fatal(err)
			}
			compactions = append(compactions, v)
		}
	}
	if len(compactions) != 1 || compactions[0].TaskID != id || compactions[0].NodeRunID != tt.NodeRunID || compactions[0].RunID != tt.ID ||
		!compactions[0].Compaction.At.Equal(compactedAt) || *compactions[0].Compaction.TokensAfter != 600 {
		t.Fatalf("compaction events: %+v", compactions)
	}
	stats, err = s.NodeCallStats(ctx, console, id, tt.NodeRunID)
	if c := stats.Compaction; err != nil || c == nil || c.Reason != "auto" || !c.At.Equal(compactedAt) || *c.TokensBefore != 4000 || *c.TokensAfter != 600 {
		t.Fatalf("node compaction: %+v %v", stats.Compaction, err)
	}
}
