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

var placeholder = regexp.MustCompile(`\$(\d+)`)

// assertIndexed runs EXPLAIN QUERY PLAN on each statement and fails on a full scan. The statements checked read only
// tables that grow with every reply; a plan line "SCAN <table or alias>" (with or without an index) reads one of them
// from end to end, which gets slower as history grows.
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

// Every open console reads the lists of Agents every few seconds: what the Agents do is read from the small indexes
// over what is open or active now and from one row per Agent, never by walking runs, turns, messages or instances, and
// a task's document is read once, not at every read.
func TestAgentActivitiesReadOnlyWhatIsOpen(t *testing.T) {
	e := newRecEnv(t)
	e.turn("go", "completed", "One")
	_, _, agent, _ := taskConsoleRecord(t, e.s)
	var taskID uuid.UUID
	if err := e.s.Pool.QueryRow(e.ctx, `SELECT task_id FROM task_instances WHERE agent_id = $1`, agent).Scan(&taskID); err != nil {
		t.Fatal(err)
	}
	mustExec(t, e.s, `UPDATE task_turns SET status = 'running', started_at = now()`)
	read := func() []string {
		return captureQueries(t, e.s, func() {
			_, got, err := e.s.AgentActivities(e.ctx, []uuid.UUID{e.agent, agent})
			if err != nil || len(got[agent]) != 1 || got[agent][0].TaskID != taskID {
				t.Fatalf("%+v %v", got, err)
			}
		})
	}
	read()
	// The partial indexes over what is open now, which stay small however long the history is.
	small := regexp.MustCompile(`^SCAN (json_each|q USING INDEX inbox_questions_expiry|t USING INDEX task_turns_one_active|agent_sleeps USING INDEX agent_sleeps_due)\b`)
	for _, q := range read() {
		if strings.Contains(q, "task_records") {
			t.Errorf("a known task is read again: %s", q)
		}
		rows, err := e.s.Pool.Query(e.ctx, `EXPLAIN QUERY PLAN `+q, `["`+agent.String()+`"]`)
		if err != nil {
			t.Fatal(err)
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
			if strings.HasPrefix(line, "SCAN ") && !small.MatchString(line) {
				t.Errorf("%s reads a whole table or index:\n%s", q, strings.Join(plan, "\n"))
			}
		}
		t.Log(strings.Join(plan, " | "))
	}
}
