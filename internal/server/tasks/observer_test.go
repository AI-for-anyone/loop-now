package tasks

import (
	"context"
	"log/slog"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/google/uuid"

	"loop-now/internal/server/agentactivity"
	"loop-now/internal/server/db"
	"loop-now/internal/server/executor"
	"loop-now/internal/server/store"
)

// holdWriter keeps the single write connection busy until the returned release is called, as a long write elsewhere
// in the server would.
func holdWriter(t *testing.T, s *Service) (release func()) {
	t.Helper()
	held, done := make(chan struct{}), make(chan struct{})
	finished := make(chan struct{})
	go func() {
		defer close(finished)
		_ = s.Store.Pool.InTx(context.Background(), func(*db.Tx) error {
			close(held)
			<-done
			return nil
		})
	}()
	<-held
	var once sync.Once
	return func() {
		once.Do(func() {
			close(done)
			<-finished
		})
	}
}

// A run record of a task instance that could not be written because the database did not answer in time (the write
// connection was held) is written again in the background, once, with the real reason in the log; it is not dropped.
func TestObserverWritesRecordsAgainAfterATimeout(t *testing.T) {
	s, id, p := fixture(t, false)
	ctx := context.Background()
	tt := turn(t, s, id)
	logs := &syncBuffer{}
	obs := &Observer{Store: s.Store, Normal: executor.NopObserver{}, Timeout: 50 * time.Millisecond, Log: slog.New(slog.NewTextHandler(logs, nil)),
		Retries: []time.Duration{100 * time.Millisecond, 100 * time.Millisecond, 200 * time.Millisecond, time.Second}}
	// The lookups are remembered: the records below read the instance and the turn once, before the database is busy.
	obs.Event(p.RuntimeID, &tt.ID, executor.Event{Type: "tool.changed", Data: map[string]any{"state": "started"}})
	release := holdWriter(t, s)
	defer release()
	obs.Event(p.RuntimeID, &tt.ID, executor.Event{Type: "tool.changed", Data: map[string]any{"state": "succeeded"}})
	obs.Usage(p.RuntimeID, &tt.ID, executor.Usage{Kind: "assistant", Input: 10, Output: 5})
	n := func(v int64) *int64 { return &v }
	obs.ModelCall(p.RuntimeID, tt.ID, executor.ModelCall{Seq: 1, Input: n(10), Output: n(5)})
	time.Sleep(150 * time.Millisecond)
	release()
	count := func(query string) int {
		t.Helper()
		var c int
		if err := s.Store.Pool.QueryRow(ctx, query, tt.ID).Scan(&c); err != nil {
			t.Fatal(err)
		}
		return c
	}
	eventually(t, func() bool {
		return count(`SELECT count(*) FROM lifecycle_events WHERE task_turn_id=$1 AND type='tool.changed'`) == 2 &&
			count(`SELECT count(*) FROM usage_records WHERE task_turn_id=$1`) == 1 &&
			count(`SELECT count(*) FROM model_calls WHERE task_turn_id=$1`) == 1
	})
	time.Sleep(1500 * time.Millisecond)
	if events, usage := count(`SELECT count(*) FROM lifecycle_events WHERE task_turn_id=$1 AND type='tool.changed'`), count(`SELECT count(*) FROM usage_records WHERE task_turn_id=$1`); events != 2 || usage != 1 {
		t.Fatalf("records written more than once: %d events, %d usage", events, usage)
	}
	out := logs.String()
	if !strings.Contains(out, "deadline exceeded") || strings.Contains(out, "does not match") || !strings.Contains(out, "kept the task run record on a later try") {
		t.Fatalf("the log should give the real reason and the later try:\n%s", out)
	}
	if !strings.Contains(out, "agentId="+p.ID.String()) || !strings.Contains(out, "nodeRunId="+tt.NodeRunID.String()) {
		t.Fatalf("the log should name the Agent and node it already knew:\n%s", out)
	}
}

// A record whose turn belongs to another runtime can never be written: it is logged once with that reason and not
// tried again.
func TestObserverDoesNotRetryAMismatchedTurn(t *testing.T) {
	s, id, _ := fixture(t, false)
	tt := turn(t, s, id)
	logs := &syncBuffer{}
	obs := &Observer{Store: s.Store, Normal: executor.NopObserver{}, Timeout: time.Second, Log: slog.New(slog.NewTextHandler(logs, nil)),
		Retries: []time.Duration{10 * time.Millisecond}}
	ctx := context.Background()
	agent, err := s.Store.CreateAgent(ctx, store.ProjectScope(current(t, s, id).View.Task.ProjectID), "Collaborator", "example", "model", "")
	if err != nil {
		t.Fatal(err)
	}
	other := uuid.New()
	if _, err := s.Store.Pool.Exec(ctx, `INSERT INTO task_instances(id,task_id,agent_id,agent_name,snapshot,snapshot_sha,prepared) VALUES($1,$2,$3,$4,$5,$6,true)`, other, id, agent.ID, agent.Name, []byte("fixture"), sha256Hex([]byte("fixture"))); err != nil {
		t.Fatal(err)
	}
	obs.Usage(other, &tt.ID, executor.Usage{Kind: "assistant", Input: 1})
	time.Sleep(100 * time.Millisecond)
	out := logs.String()
	if strings.Count(out, "failed to write the task run record") != 1 || !strings.Contains(out, "belongs to another runtime") || strings.Contains(out, "later try") || strings.Contains(out, "gave up") {
		t.Fatalf("log:\n%s", out)
	}
}

// The observer reads a runtime's task instance and a turn once, with small queries (not the instance's snapshot or
// the turn's text), however many records they get.
func TestObserverRemembersInstancesAndTurns(t *testing.T) {
	s, id, p := fixture(t, false)
	tt := turn(t, s, id)
	obs := &Observer{Store: s.Store, Normal: executor.NopObserver{}, Timeout: time.Second}
	var mu sync.Mutex
	var reads []string
	s.Store.Pool.SetQueryHook(func(_ context.Context, q string) {
		if strings.Contains(q, "FROM task_instances") || strings.Contains(q, "FROM task_turns") {
			mu.Lock()
			reads = append(reads, q)
			mu.Unlock()
		}
	})
	for range 20 {
		obs.Event(p.RuntimeID, &tt.ID, executor.Event{Type: "tool.changed", Data: map[string]any{}})
		obs.Usage(p.RuntimeID, &tt.ID, executor.Usage{Kind: "assistant", Input: 1})
	}
	normal := uuid.New()
	for range 5 {
		obs.Event(normal, nil, executor.Event{Type: "pi.started"})
	}
	s.Store.Pool.SetQueryHook(nil)
	mu.Lock()
	defer mu.Unlock()
	if len(reads) != 3 {
		t.Fatalf("lookups: %d, want 3 (the instance, the turn, the regular Agent):\n%s", len(reads), strings.Join(reads, "\n"))
	}
	for _, q := range reads {
		if strings.Contains(q, "snapshot") || strings.Contains(q, "reply") {
			t.Fatalf("a lookup reads large columns: %s", q)
		}
	}
}

// What a step's tool works on is known at once (Store.Work), whether or not its record could be written.
func TestObserverSaysWhatAStepsToolWorksOn(t *testing.T) {
	s, id, p := fixture(t, false)
	tt := turn(t, s, id)
	obs := &Observer{Store: s.Store, Normal: executor.NopObserver{}, Timeout: 50 * time.Millisecond, Retries: []time.Duration{}}
	s.Store.Work.Begin(tt.ID)
	s.Store.Work.Tool(tt.ID, "1", "shell", executor.ToolStarted)
	obs.Event(p.RuntimeID, nil, executor.Event{Type: "pi.started"})
	release := holdWriter(t, s)
	defer release()
	obs.Event(p.RuntimeID, &tt.ID, executor.Event{Type: agentactivity.EventCommand, Data: map[string]any{"toolCallId": "1", "toolName": "shell", "command": "make test"}})
	if kind, text := s.Store.Work.Now(tt.ID); kind != agentactivity.KindCommand || text != "make test" {
		t.Fatalf("%q %q", kind, text)
	}
}
