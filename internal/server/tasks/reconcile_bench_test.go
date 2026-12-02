//go:build unix

package tasks

import (
	"context"
	"fmt"
	"io"
	"log/slog"
	"strings"
	"syscall"
	"testing"
	"time"

	"github.com/google/uuid"
	"loop-now/internal/server/db"
	"loop-now/internal/server/store"
	"loop-now/internal/server/taskmodel"
	"loop-now/internal/server/workflow"
	"loop-now/internal/testutil/sqlitetest"
)

// seedTasks creates ended and running tasks shaped like real ones: four steps done by three Agents (one instance
// each), several visits with outputs of a few KiB.
func seedTasks(tb testing.TB, st *store.Store, ended, running int) *Service {
	tb.Helper()
	ctx := context.Background()
	dc, e := st.EnsureDefaults(ctx, "Acme", "Website redesign")
	if e != nil {
		tb.Fatal(e)
	}
	agents := make([]store.Agent, 3)
	for i := range agents {
		if agents[i], e = st.CreateAgent(ctx, store.ProjectScope(dc.Project.ID), fmt.Sprintf("Worker %d", i), "example", "model", ""); e != nil {
			tb.Fatal(e)
		}
	}
	if _, e = st.SetProjectManager(ctx, dc.Project.ID, agents[0].ID); e != nil {
		tb.Fatal(e)
	}
	text := strings.Repeat("The change keeps the old behaviour and adds a check for the new case. ", 40)
	field := []workflow.Field{{Name: "summary", Type: "string", Required: true}}
	def := workflow.Definition{StartStepID: "implement", Steps: []workflow.Step{
		{ID: "implement", Title: "Implement", AgentID: agents[0].ID, InputFields: []workflow.Field{}, OutputFields: field, Inputs: map[string]workflow.Source{}},
		{ID: "verify", Title: "Verify", AgentID: agents[1].ID, InputFields: []workflow.Field{}, OutputFields: field, Inputs: map[string]workflow.Source{}},
		{ID: "pr", Title: "Pull request", AgentID: agents[0].ID, InputFields: []workflow.Field{}, OutputFields: field, Inputs: map[string]workflow.Source{}},
		{ID: "finish", Title: "Finish", AgentID: agents[2].ID, InputFields: []workflow.Field{}, OutputFields: field, Inputs: map[string]workflow.Source{}},
	}, Edges: []workflow.Edge{}}
	for i := 0; i < ended+running; i++ {
		id := uuid.New()
		now := time.Now().UTC()
		instances := make([]store.TaskInstance, len(agents))
		for j, a := range agents {
			instances[j] = store.TaskInstance{ID: uuid.New(), TaskID: id, AgentID: a.ID, AgentName: a.Name, Snapshot: []byte("fixture"), Sources: []store.TaskFrozenSource{}}
		}
		nodes := []taskmodel.NodeRun{}
		for visit, step := range []int{0, 1, 0, 1, 2, 3} {
			n := freshNode(def, id, def.Steps[step], instances[step%len(instances)], visit+1, 1)
			n.Status = "completed"
			n.Inputs = map[string]any{"summary": text}
			n.Output = map[string]any{"summary": text}
			nodes = append(nodes, n)
		}
		first := freshNode(def, id, def.Steps[0], instances[0], 1, 1)
		record := taskmodel.Record{View: taskmodel.Detail{Task: taskmodel.Summary{ID: id, ProjectID: dc.Project.ID, Title: "Task", Status: "preparing", CreatedAt: now, UpdatedAt: now, Version: 1}, Request: map[string]any{"goal": text}, Workflow: def, Nodes: []taskmodel.NodeRun{first}, Artifacts: []taskmodel.Artifact{}, Cleanup: "none"}, EdgeCounts: map[string]int{}}
		record.SetCurrent(first)
		if _, e = st.CreateTask(ctx, dc.Project.ID, agents[0].ID, store.TaskAction{ActorKey: "fixture", ID: uuid.New(), Operation: "create", Body: []byte(`{}`)}, func(*db.Tx) (taskmodel.Record, []store.TaskInstance, error) {
			return record, instances, nil
		}); e != nil {
			tb.Fatal(e)
		}
		done := i < ended
		if _, e = st.MutateTask(ctx, id, nil, func(m *store.TaskMutation) (any, error) {
			m.Record.View.Nodes = nodes
			m.Record.SetCurrent(nodes[len(nodes)-1])
			m.Record.View.Task.Status = "running"
			if done {
				m.Record.View.Task.Status = "completed"
				m.Record.View.Task.EndedAt = &now
				m.Record.View.Cleanup = "done"
			}
			return nil, nil
		}); e != nil {
			tb.Fatal(e)
		}
	}
	if _, e = st.Pool.Exec(ctx, `UPDATE task_instances SET prepared=true`); e != nil {
		tb.Fatal(e)
	}
	s := New(st, nil, &stubExecutor{}, Options{MaxVisits: 20, ReconcileInterval: time.Hour}, slog.New(slog.NewTextHandler(io.Discard, nil)))
	s.mu.Lock()
	s.started = true
	s.mu.Unlock()
	tb.Cleanup(func() { _ = s.Stop(context.Background()) })
	return s
}

// reconcileOnce runs one reconcile pass and waits for the drivers it kicked.
func reconcileOnce(s *Service) {
	s.reconcile()
	for {
		s.mu.Lock()
		busy := len(s.drivers) + len(s.inboxDrivers)
		s.mu.Unlock()
		if busy == 0 {
			return
		}
		time.Sleep(50 * time.Microsecond)
	}
}

// cpuTime is the CPU time this process has used, user and system.
func cpuTime() time.Duration {
	var u syscall.Rusage
	_ = syscall.Getrusage(syscall.RUSAGE_SELF, &u)
	return time.Duration(u.Utime.Nano() + u.Stime.Nano())
}

// BenchmarkReconcile measures one reconcile pass, which the server runs every LOOP_NOW_TASK_RECONCILE_INTERVAL (1 s
// by default), over a history of ended tasks and a few running ones.
func BenchmarkReconcile(b *testing.B) {
	for _, c := range []struct{ ended, running int }{{0, 5}, {100, 5}, {300, 5}} {
		b.Run(fmt.Sprintf("ended=%d/running=%d", c.ended, c.running), func(b *testing.B) {
			s := seedTasks(b, sqlitetest.NewStore(b), c.ended, c.running)
			reconcileOnce(s)
			before := cpuTime()
			b.ResetTimer()
			for b.Loop() {
				reconcileOnce(s)
			}
			b.ReportMetric(float64((cpuTime()-before).Milliseconds())/float64(b.N), "cpu-ms/op")
		})
	}
}
