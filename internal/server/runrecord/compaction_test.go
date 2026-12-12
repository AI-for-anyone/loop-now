package runrecord

import (
	"context"
	"log/slog"
	"testing"
	"time"

	"github.com/google/uuid"

	"loop-now/internal/server/executor"
	"loop-now/internal/server/store"
	"loop-now/internal/testutil/sqlitetest"
)

// The recorder keeps a compaction of the Agent's context in its run record, then says so with the counts the CLI gave,
// at the time it kept; a compaction that failed, and other events, are kept and not said.
func TestRecorderAnnouncesCompactions(t *testing.T) {
	st := sqlitetest.NewStore(t)
	ctx := context.Background()
	dc, err := st.EnsureDefaults(ctx, "o", "p")
	if err != nil {
		t.Fatal(err)
	}
	a, err := st.CreateAgent(ctx, store.ProjectScope(dc.Project.ID), "a", "anthropic", "m", "")
	if err != nil {
		t.Fatal(err)
	}
	type said struct {
		agent uuid.UUID
		run   *uuid.UUID
		c     store.ContextCompaction
	}
	var got []said
	r := &Recorder{Store: st, Log: slog.New(slog.DiscardHandler), Compacted: func(agent uuid.UUID, run *uuid.UUID, c store.ContextCompaction) {
		got = append(got, said{agent, run, c})
	}}
	run := uuid.Must(uuid.NewV7())
	at := time.Date(2026, 12, 11, 10, 0, 0, 0, time.UTC)
	r.Event(a.ID, &run, executor.Event{Type: store.EventContextCompaction, At: at, Data: map[string]any{"reason": "auto", "result": "succeeded",
		"tokensBefore": int64(160000), "estimatedTokensAfter": int64(15000), "runtime": "claude-code"}})
	r.Event(a.ID, nil, executor.Event{Type: store.EventContextCompaction, At: at, Data: map[string]any{"reason": "manual", "result": "failed"}})
	r.Event(a.ID, nil, executor.Event{Type: store.EventModelRetryStarted, At: at, Data: map[string]any{}})
	before := time.Now()
	r.Event(a.ID, nil, executor.Event{Type: store.EventContextCompaction, Data: map[string]any{"reason": "manual", "result": "succeeded"}})
	if len(got) != 2 {
		t.Fatalf("two compactions said: %+v", got)
	}
	first, second := got[0], got[1]
	if first.agent != a.ID || first.run == nil || *first.run != run || !first.c.At.Equal(at) || first.c.Reason != "auto" ||
		first.c.TokensBefore == nil || *first.c.TokensBefore != 160000 || first.c.TokensAfter == nil || *first.c.TokensAfter != 15000 {
		t.Fatalf("first: %+v", first)
	}
	if second.run != nil || second.c.Reason != "manual" || second.c.TokensBefore != nil || second.c.TokensAfter != nil || second.c.At.Before(before) {
		t.Fatalf("second: %+v", second)
	}
	events, err := st.AgentEvents(ctx, a.ID)
	if err != nil || len(events) != 4 {
		t.Fatalf("every event is kept: %d %v", len(events), err)
	}
	if !events[3].At.Equal(second.c.At) {
		t.Fatalf("said at the time kept: %v vs %v", events[3].At, second.c.At)
	}
}
