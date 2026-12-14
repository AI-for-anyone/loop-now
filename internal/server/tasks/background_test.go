package tasks

import (
	"context"
	"encoding/json"
	"errors"
	"sync"
	"testing"
	"time"

	"github.com/google/uuid"

	"loop-now/internal/server/apitypes"
	"loop-now/internal/server/apperr"
	"loop-now/internal/server/auth"
	"loop-now/internal/server/executor"
	"loop-now/internal/server/store"
	"loop-now/internal/server/taskmodel"
)

// nodeListEvents returns the node lists put on the task's event stream, in order.
func nodeListEvents(t *testing.T, st *store.Store, task uuid.UUID) []apitypes.TaskNodeBackgroundTasks {
	t.Helper()
	events, err := st.TaskEvents(context.Background(), &task, nil, 0, 1000)
	if err != nil {
		t.Fatal(err)
	}
	var out []apitypes.TaskNodeBackgroundTasks
	for _, e := range events {
		if e.Type != EventNodeBackgroundTasks {
			continue
		}
		var v apitypes.TaskNodeBackgroundTasks
		if err := json.Unmarshal(e.Data, &v); err != nil {
			t.Fatal(err)
		}
		out = append(out, v)
	}
	return out
}

// A background task of a task instance is kept on the task turn that started it, and the node's running list goes to
// the task's event stream on every change. At startup the tasks still recorded as running become unknown and the node
// gets an empty list.
func TestTaskBackgroundTasksOnNode(t *testing.T) {
	s, id, p := fixture(t, false)
	ctx := context.Background()
	tt := turn(t, s, id)
	obs := &Observer{Store: s.Store, Normal: executor.NopObserver{}, Timeout: 5 * time.Second}
	task := executor.BackgroundTask{Key: uuid.Must(uuid.NewV7()), ID: "b1", Runtime: "claude-code", Kind: "command", Label: "npm test", RunID: tt.ID,
		StartedAt: time.Now().UTC(), Status: "running"}
	obs.BackgroundTask(p.RuntimeID, task)
	running, err := s.Store.RunningNodeBackgroundTasks(ctx, tt.NodeRunID)
	if err != nil || len(running) != 1 || running[0].TaskTurnID == nil || *running[0].TaskTurnID != tt.ID || running[0].RunID != nil || running[0].AgentID != p.RuntimeID {
		t.Fatalf("kept on the task turn: %+v %v", running, err)
	}
	lists := nodeListEvents(t, s.Store, id)
	if len(lists) != 1 || lists[0].NodeRunID != tt.NodeRunID || lists[0].RuntimeID != p.RuntimeID || len(lists[0].Tasks) != 1 || lists[0].Tasks[0].ID != "b1" || lists[0].Tasks[0].RunID != tt.ID {
		t.Fatalf("the node's list on the task stream: %+v", lists)
	}
	if err := ReconcileBackgroundTasks(ctx, s.Store, time.Now().UTC()); err != nil {
		t.Fatal(err)
	}
	if running, _ := s.Store.RunningNodeBackgroundTasks(ctx, tt.NodeRunID); len(running) != 0 {
		t.Fatalf("nothing runs after a restart: %+v", running)
	}
	lists = nodeListEvents(t, s.Store, id)
	if len(lists) != 2 || len(lists[1].Tasks) != 0 {
		t.Fatalf("the node's list is emptied: %+v", lists)
	}
	ended, err := s.Store.TaskTurnBackgroundTasks(ctx, tt.ID)
	if err != nil || len(ended) != 1 || ended[0].Status != "unknown" || ended[0].EndedAt == nil {
		t.Fatalf("the turn keeps the task as unknown: %+v %v", ended, err)
	}
}

// stubStopper is an executor whose StopBackground ends the task the way the recorder keeps it.
type stubStopper struct {
	stubExecutor
	st      *store.Store
	running map[string]store.BackgroundTask
	agents  []uuid.UUID
}

func (s *stubStopper) StopBackground(ctx context.Context, agentID uuid.UUID, id, reason string) (executor.BackgroundTask, error) {
	t, ok := s.running[id]
	if !ok {
		return executor.BackgroundTask{}, executor.ErrBackgroundNotFound
	}
	s.agents = append(s.agents, agentID)
	now := time.Now().UTC()
	t.Status, t.EndedAt, t.StopReason = "stopped", &now, &reason
	if err := s.st.SaveBackgroundTask(ctx, t); err != nil {
		return executor.BackgroundTask{}, err
	}
	delete(s.running, id)
	return executor.BackgroundTask{Key: t.Key, ID: id, Status: "stopped"}, nil
}

// FollowedBackground: the tasks it runs are followed, by any instance.
func (s *stubStopper) FollowedBackground(uuid.UUID) map[uuid.UUID]bool {
	out := map[uuid.UUID]bool{}
	for _, t := range s.running {
		out[t.Key] = true
	}
	return out
}

func (s *stubStopper) StopAllBackground(ctx context.Context, agentID uuid.UUID, reason string) ([]executor.BackgroundTask, error) {
	return nil, errors.New("the node stops its own tasks one by one")
}

// The node's chat lists the background tasks its turns started and stops one or all of them, for the instance the
// person sees; another target is a conflict, an ended task too, and a task of no turn of this node is not found.
func TestNodeBackgroundTasksStop(t *testing.T) {
	s, id, p := fixture(t, false)
	ctx := context.Background()
	tt := turn(t, s, id)
	keep := func(native, status string) store.BackgroundTask {
		turnID := tt.ID
		b := store.BackgroundTask{Key: uuid.Must(uuid.NewV7()), AgentID: p.RuntimeID, TaskTurnID: &turnID, NativeID: native, Runtime: "claude-code",
			Kind: "command", Label: "npm test", StartedAt: time.Now().UTC(), Status: "running"}
		if status != "running" {
			now := time.Now().UTC()
			b.Status, b.EndedAt = status, &now
		}
		if err := s.Store.SaveBackgroundTask(ctx, b); err != nil {
			t.Fatal(err)
		}
		return b
	}
	a, c := keep("a", "running"), keep("c", "running")
	keep("b", "completed")
	stopper := &stubStopper{st: s.Store, running: map[string]store.BackgroundTask{"a": a, "c": c}}
	s.Executor = stopper
	console := auth.Principal{Kind: auth.KindConsole}
	list, err := s.NodeBackgroundTasks(ctx, console, id, tt.NodeRunID)
	if err != nil || len(list.Tasks) != 2 || list.RuntimeID != p.RuntimeID {
		t.Fatalf("the node's list: %+v %v", list, err)
	}
	in := taskmodel.TaskNodeQueueActionInput{ActionID: uuid.New(), ExpectedAgentID: p.ID, ExpectedRuntimeID: p.RuntimeID}
	out, err := s.StopNodeBackgroundTask(ctx, console, id, tt.NodeRunID, "a", in)
	if err != nil {
		t.Fatal(err)
	}
	var got apitypes.BackgroundTask
	if err := json.Unmarshal(out, &got); err != nil || got.ID != "a" || got.Status != "stopped" || got.RunID != tt.ID {
		t.Fatalf("stopped: %s %v", out, err)
	}
	if again, err := s.StopNodeBackgroundTask(ctx, console, id, tt.NodeRunID, "a", in); err != nil || string(again) != string(out) {
		t.Fatalf("the same actionId answers the same: %s %v", again, err)
	}
	if len(stopper.agents) != 1 || stopper.agents[0] != p.RuntimeID {
		t.Fatalf("stopped on the node's instance, once: %v", stopper.agents)
	}
	wrong := in
	wrong.ActionID, wrong.ExpectedRuntimeID = uuid.New(), uuid.New()
	if _, err := s.StopNodeBackgroundTask(ctx, console, id, tt.NodeRunID, "c", wrong); !apperr.Is(err, apperr.CodeTaskConflict) {
		t.Fatalf("another instance is a conflict: %v", err)
	}
	in.ActionID = uuid.New()
	if _, err := s.StopNodeBackgroundTask(ctx, console, id, tt.NodeRunID, "b", in); !apperr.Is(err, apperr.CodeBackgroundTaskEnded) {
		t.Fatalf("an ended task: %v", err)
	}
	in.ActionID = uuid.New()
	if _, err := s.StopNodeBackgroundTask(ctx, console, id, tt.NodeRunID, "zzz", in); !apperr.Is(err, apperr.CodeBackgroundTaskNotFound) {
		t.Fatalf("an unknown task: %v", err)
	}
	in.ActionID = uuid.New()
	all, err := s.StopAllNodeBackgroundTasks(ctx, console, id, tt.NodeRunID, in)
	var stopped apitypes.BackgroundTaskList
	if err != nil || json.Unmarshal(all, &stopped) != nil || len(stopped.Tasks) != 1 || stopped.Tasks[0].ID != "c" || stopped.Tasks[0].Status != "stopped" {
		t.Fatalf("stop all: %s %v", all, err)
	}
	if _, err := s.NodeBackgroundTasks(ctx, p, id, tt.NodeRunID); !apperr.Is(err, apperr.CodeForbidden) {
		t.Fatalf("only the console: %v", err)
	}
}

// A node's task recorded as running that no runtime process follows any more (its process went away and its end was
// never recorded) ends as unknown when the node's list is read, and the emptied list goes to the task's event stream;
// one a person stops ends at once as stopped by the person, alone or with the others.
func TestNodeUnfollowedBackgroundTasksAreSettled(t *testing.T) {
	s, id, p := fixture(t, false)
	ctx := context.Background()
	tt := turn(t, s, id)
	keep := func(native string) store.BackgroundTask {
		turnID := tt.ID
		b := store.BackgroundTask{Key: uuid.Must(uuid.NewV7()), AgentID: p.RuntimeID, TaskTurnID: &turnID, NativeID: native, Runtime: "claude-code",
			Kind: "command", Label: "npm test", StartedAt: time.Now().UTC(), Status: "running"}
		if err := s.Store.SaveBackgroundTask(ctx, b); err != nil {
			t.Fatal(err)
		}
		return b
	}
	live, lost := keep("live"), keep("lost")
	stopper := &stubStopper{st: s.Store, running: map[string]store.BackgroundTask{"live": live}}
	s.Executor = stopper
	console := auth.Principal{Kind: auth.KindConsole}
	list, err := s.NodeBackgroundTasks(ctx, console, id, tt.NodeRunID)
	if err != nil || len(list.Tasks) != 1 || list.Tasks[0].ID != "live" {
		t.Fatalf("only the followed task is listed: %+v %v", list, err)
	}
	if got, err := s.Store.BackgroundTaskByKey(ctx, lost.Key); err != nil || got.Status != "unknown" || got.EndedAt == nil {
		t.Fatalf("the unfollowed task ended as unknown: %+v %v", got, err)
	}
	if lists := nodeListEvents(t, s.Store, id); len(lists) == 0 || len(lists[len(lists)-1].Tasks) != 1 || lists[len(lists)-1].Tasks[0].ID != "live" {
		t.Fatalf("the node's list goes to the task's stream: %+v", lists)
	}
	keep("one")
	in := taskmodel.TaskNodeQueueActionInput{ActionID: uuid.New(), ExpectedAgentID: p.ID, ExpectedRuntimeID: p.RuntimeID}
	out, err := s.StopNodeBackgroundTask(ctx, console, id, tt.NodeRunID, "one", in)
	var got apitypes.BackgroundTask
	if err != nil || json.Unmarshal(out, &got) != nil || got.Status != "stopped" || got.StopReason == nil || *got.StopReason != "person" || got.StopRequestedAt == nil {
		t.Fatalf("a stop of an unfollowed task ends it as stopped: %s %v", out, err)
	}
	if lists := nodeListEvents(t, s.Store, id); len(lists[len(lists)-1].Tasks) != 1 {
		t.Fatalf("the node's list without it: %+v", lists[len(lists)-1])
	}
	keep("two")
	in.ActionID = uuid.New()
	all, err := s.StopAllNodeBackgroundTasks(ctx, console, id, tt.NodeRunID, in)
	var stopped apitypes.BackgroundTaskList
	if err != nil || json.Unmarshal(all, &stopped) != nil || len(stopped.Tasks) != 2 {
		t.Fatalf("stop all: %s %v", all, err)
	}
	for _, task := range stopped.Tasks {
		if task.Status != "stopped" {
			t.Fatalf("both end as stopped: %s", all)
		}
	}
}

// flakyKeeper is a regular observer whose database does not answer in time for the first fails tries.
type flakyKeeper struct {
	executor.NopObserver
	mu    sync.Mutex
	fails int
	tries []string
}

func (k *flakyKeeper) KeepBackgroundTask(_ uuid.UUID, t executor.BackgroundTask) error {
	k.mu.Lock()
	defer k.mu.Unlock()
	k.tries = append(k.tries, t.Status)
	if len(k.tries) <= k.fails {
		return context.DeadlineExceeded
	}
	return nil
}

func (k *flakyKeeper) BackgroundTask(uuid.UUID, executor.BackgroundTask) {
	panic("the observer asks the keeper, which says whether it kept the task")
}

func (k *flakyKeeper) triesNow() []string {
	k.mu.Lock()
	defer k.mu.Unlock()
	return append([]string(nil), k.tries...)
}

// A background task's state that could not be kept (the database did not answer in time) is tried again in the
// background until it is kept, and not after; one that never can be is given up after the last try.
func TestBackgroundTaskStateIsTriedAgain(t *testing.T) {
	s, _, _ := fixture(t, false)
	for _, c := range []struct {
		name  string
		fails int
		want  int
	}{{"kept on the third try", 2, 3}, {"given up", 9, 4}} {
		t.Run(c.name, func(t *testing.T) {
			keeper := &flakyKeeper{fails: c.fails}
			obs := &Observer{Store: s.Store, Normal: keeper, Timeout: 5 * time.Second, BackgroundRetries: []time.Duration{10 * time.Millisecond, 10 * time.Millisecond, 10 * time.Millisecond}}
			task := executor.BackgroundTask{Key: uuid.Must(uuid.NewV7()), ID: "b1", Runtime: "claude-code", Kind: "command", Label: "sleep 60", RunID: uuid.Must(uuid.NewV7()),
				StartedAt: time.Now().UTC(), Status: "completed"}
			obs.BackgroundTask(uuid.New(), task) // not a task instance: the regular path
			deadline := time.Now().Add(5 * time.Second)
			for len(keeper.triesNow()) < c.want && time.Now().Before(deadline) {
				time.Sleep(10 * time.Millisecond)
			}
			time.Sleep(100 * time.Millisecond)
			if got := keeper.triesNow(); len(got) != c.want || got[len(got)-1] != "completed" {
				t.Fatalf("tries: %v, want %d", got, c.want)
			}
		})
	}
}
