package store_test

import (
	"context"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"

	"loop-now/internal/server/db"
	"loop-now/internal/server/store"
	"loop-now/internal/server/taskmodel"
)

// Pruning deletes the task events older than the cut, oldest first and in short transactions however large the rows
// are, keeps every newer one, and FirstTaskEvent then names the oldest kept event.
func TestPruneTaskEventsDeletesOnlyOldRowsInShortTransactions(t *testing.T) {
	s, p, m, _, r, instances := taskFixture(t)
	ctx := context.Background()
	action := store.TaskAction{ActorKey: m.ID.String(), ID: uuid.New(), Operation: "createTask", Body: []byte(`{}`)}
	if _, err := s.CreateTask(ctx, p.ID, m.ID, action, func(*db.Tx) (taskmodel.Record, []store.TaskInstance, error) { return r, instances, nil }); err != nil {
		t.Fatal(err)
	}
	if _, err := s.Pool.Exec(ctx, `DELETE FROM task_events`); err != nil {
		t.Fatal(err)
	}
	now := time.Now().UTC()
	big := `{"text":"` + strings.Repeat("x", 256<<10) + `"}`
	insert := func(at time.Time, data string) {
		t.Helper()
		if _, err := s.Pool.Exec(ctx, `INSERT INTO task_events(task_id,project_id,type,data,created_at) VALUES($1,$2,'message.created',$3,$4)`, r.View.Task.ID, p.ID, data, at); err != nil {
			t.Fatal(err)
		}
	}
	for i := range 60 {
		data := `{}`
		if i%3 == 0 {
			data = big
		}
		insert(now.Add(-48*time.Hour+time.Duration(i)*time.Second), data)
	}
	for i := range 5 {
		insert(now.Add(-time.Hour+time.Duration(i)*time.Second), `{}`)
	}
	var keptFrom int64
	if err := s.Pool.QueryRow(ctx, `SELECT min(id) FROM task_events WHERE created_at >= $1`, now.Add(-store.TaskEventKeep)).Scan(&keptFrom); err != nil {
		t.Fatal(err)
	}
	deletes := 0
	s.Pool.SetQueryHook(func(_ context.Context, q string) {
		if strings.HasPrefix(q, "DELETE FROM task_events") {
			deletes++
		}
	})
	n, err := s.PruneTaskEvents(ctx, now.Add(-store.TaskEventKeep), store.PruneTaskEventsOptions{Batch: 4, MaxTx: time.Second, Pause: time.Millisecond})
	s.Pool.SetQueryHook(nil)
	if err != nil || n != 60 {
		t.Fatalf("pruned %d %v, want the 60 old rows", n, err)
	}
	if deletes < 3 {
		t.Fatalf("60 rows were deleted in %d transactions, want batches", deletes)
	}
	var left int
	if err := s.Pool.QueryRow(ctx, `SELECT count(*) FROM task_events`).Scan(&left); err != nil || left != 5 {
		t.Fatalf("left %d %v, want the 5 recent rows", left, err)
	}
	if first, err := s.FirstTaskEvent(ctx); err != nil || first != keptFrom {
		t.Fatalf("first kept event %d %v, want %d", first, err, keptFrom)
	}
	if n, err := s.PruneTaskEvents(ctx, now.Add(-store.TaskEventKeep), store.PruneTaskEventsOptions{}); err != nil || n != 0 {
		t.Fatalf("a second pass pruned %d %v", n, err)
	}
	if _, err := s.Pool.Exec(ctx, `DELETE FROM task_events`); err != nil {
		t.Fatal(err)
	}
	if first, err := s.FirstTaskEvent(ctx); err != nil || first != 0 {
		t.Fatalf("no events: first %d %v", first, err)
	}
}
