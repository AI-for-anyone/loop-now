package store_test

import (
	"context"
	"regexp"
	"strings"
	"sync"
	"testing"

	"github.com/google/uuid"

	"loop-now/internal/server/db"
	"loop-now/internal/server/store"
	"loop-now/internal/testutil/sqlitetest"
)

// The statements checked here read only tables that grow with every reply; a plan line "SCAN <table or alias>" (with
// or without an index) reads one of them from end to end, which gets slower as history grows.
var placeholder = regexp.MustCompile(`\$(\d+)`)

// assertIndexed runs EXPLAIN QUERY PLAN on each captured statement and fails on a full scan of a hot table.
func assertIndexed(t *testing.T, s *store.Store, queries []string) {
	t.Helper()
	if len(queries) == 0 {
		t.Fatal("no statement was captured")
	}
	for _, q := range queries {
		n := 0
		for _, m := range placeholder.FindAllStringSubmatch(q, -1) {
			var k int
			for _, c := range m[1] {
				k = k*10 + int(c-'0')
			}
			n = max(n, k)
		}
		args := make([]any, n)
		for i := range args {
			args[i] = uuid.NewString()
		}
		rows, err := s.Pool.Query(context.Background(), `EXPLAIN QUERY PLAN `+q, args...)
		if err != nil {
			t.Fatalf("explain %s: %v", q, err)
		}
		var plan []string
		for rows.Next() {
			var id, parent, unused int64
			var detail string
			if err := rows.Scan(&id, &parent, &unused, &detail); err != nil {
				t.Fatal(err)
			}
			plan = append(plan, detail)
		}
		rows.Close()
		for _, line := range plan {
			if strings.HasPrefix(line, "SCAN ") && line != "SCAN CONSTANT ROW" {
				t.Errorf("%s reads a whole table or index:\n%s", q, strings.Join(plan, "\n"))
			}
		}
	}
}

// captureQueries records the statements run while fn runs.
func captureQueries(t *testing.T, s *store.Store, fn func()) []string {
	t.Helper()
	var mu sync.Mutex
	var out []string
	s.Pool.SetQueryHook(func(_ context.Context, q string) {
		mu.Lock()
		out = append(out, q)
		mu.Unlock()
	})
	fn()
	s.Pool.SetQueryHook(nil)
	return out
}

// The live task streams poll every 100 ms: each shape reads its own index from the position on, not every later
// event of every task.
func TestTaskEventReadsUseIndexes(t *testing.T) {
	s := sqlitetest.NewStore(t)
	ctx := context.Background()
	task, project := uuid.New(), uuid.New()
	queries := captureQueries(t, s, func() {
		for _, ids := range [][2]*uuid.UUID{{&task, nil}, {nil, &project}, {&task, &project}, {nil, nil}} {
			if _, err := s.TaskEvents(ctx, ids[0], ids[1], 10, 100); err != nil {
				t.Fatal(err)
			}
			if _, err := s.TaskEventPosition(ctx, ids[0], ids[1]); err != nil {
				t.Fatal(err)
			}
		}
	})
	assertIndexed(t, s, queries)
}

// Looking up whether a person stopped a turn runs inside task write transactions: it reads the turn's own events.
func TestTaskTurnStoppedUsesIndex(t *testing.T) {
	s := sqlitetest.NewStore(t)
	ctx := context.Background()
	queries := captureQueries(t, s, func() {
		if err := s.Pool.ReadTx(ctx, func(tx *db.Tx) error {
			_, err := store.TaskTurnStoppedTx(ctx, tx, uuid.New())
			return err
		}); err != nil {
			t.Fatal(err)
		}
	})
	assertIndexed(t, s, queries)
}

// The sums and lookups by task turn that run when a reply ends, and the daily log pruning, read indexes.
func TestTurnUsageAndLogPruneUseIndexes(t *testing.T) {
	s := sqlitetest.NewStore(t)
	assertIndexed(t, s, []string{
		`SELECT coalesce(sum(input),0) FROM usage_records WHERE task_turn_id=$1`,
		`SELECT id FROM task_turns WHERE task_id=$1 AND status='aborting'`,
		`SELECT 1 FROM lifecycle_events e WHERE e.task_turn_id=$1 AND e.type='run.running'`,
		`SELECT rowid FROM lifecycle_events WHERE at < $1 LIMIT 10`,
		`SELECT rowid FROM run_tool_events WHERE at < $1 LIMIT 10`,
	})
}
