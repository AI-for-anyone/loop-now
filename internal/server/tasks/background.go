package tasks

import (
	"context"
	"encoding/json"
	"errors"
	"slices"
	"time"

	"github.com/google/uuid"

	"loop-now/internal/server/apitypes"
	"loop-now/internal/server/apperr"
	"loop-now/internal/server/auth"
	"loop-now/internal/server/executor"
	"loop-now/internal/server/runrecord"
	"loop-now/internal/server/store"
	"loop-now/internal/server/taskmodel"
)

// EventNodeBackgroundTasks replaces a node's running background tasks on the task's event stream.
const EventNodeBackgroundTasks = "task.node.background_tasks.updated"

var _ executor.BackgroundObserver = (*Observer)(nil)

// backgroundKeeper is a regular observer that says whether it kept a background task (runrecord.Recorder).
type backgroundKeeper interface {
	KeepBackgroundTask(agentID uuid.UUID, t executor.BackgroundTask) error
}

// backgroundRetries are the waits before each new try to keep a background task's state that could not be kept: a
// start, stop or end that is lost leaves the task recorded as running (until a list read finds no process follows
// it). Trying again with the same state is safe: only the first recorded end counts.
var backgroundRetries = []time.Duration{time.Second, 3 * time.Second, 10 * time.Second, 30 * time.Second}

// BackgroundTask implements executor.BackgroundObserver: a task of a task instance is kept on the task turn that
// started it, and the node's running list goes to the task's event stream; other tasks take the regular path. A state
// that could not be kept (the database did not answer in time) is tried again in the background (backgroundRetries).
func (o *Observer) BackgroundTask(runtime uuid.UUID, t executor.BackgroundTask) {
	err := o.keepBackgroundTask(runtime, t)
	if err == nil {
		return
	}
	o.failed(runtime, &t.RunID, err)
	retries := o.BackgroundRetries
	if retries == nil {
		retries = backgroundRetries
	}
	go func() {
		for i, wait := range retries {
			time.Sleep(wait)
			err := o.keepBackgroundTask(runtime, t)
			if err == nil {
				if o.Log != nil {
					o.Log.Info("kept the background task on a later try", "runtimeId", runtime, "taskId", t.ID, "status", t.Status, "try", i+2)
				}
				return
			}
			if i == len(retries)-1 && o.Log != nil {
				o.Log.Warn("gave up keeping the background task", "runtimeId", runtime, "taskId", t.ID, "status", t.Status, "err", err)
			}
		}
	}()
}

// keepBackgroundTask keeps the task's state once; an error says it was not kept.
func (o *Observer) keepBackgroundTask(runtime uuid.UUID, t executor.BackgroundTask) error {
	ctx, cancel := context.WithTimeout(context.Background(), o.Timeout)
	defer cancel()
	_, err := o.Store.TaskInstance(ctx, runtime)
	if store.IsNotFound(err) {
		switch b := o.Normal.(type) {
		case backgroundKeeper:
			return b.KeepBackgroundTask(runtime, t)
		case executor.BackgroundObserver:
			b.BackgroundTask(runtime, t)
		}
		return nil
	}
	if err != nil {
		return err
	}
	turn, err := o.Store.TaskTurn(ctx, t.RunID)
	if err == nil && turn.RuntimeID != runtime {
		err = errors.New("the task turn does not match the runtime instance")
	}
	if err != nil {
		return err
	}
	stored := runrecord.StoredBackgroundTask(runtime, t)
	stored.TaskTurnID = &turn.ID
	if err := o.Store.SaveBackgroundTask(ctx, stored); err != nil {
		return err
	}
	return EmitNodeBackgroundTasks(ctx, o.Store, turn)
}

var _ executor.CallObserver = (*Observer)(nil)

// ModelCall implements executor.CallObserver: a call of a task instance's turn is kept on the turn and goes to the
// task's event stream; other calls take the regular path.
func (o *Observer) ModelCall(runtime, run uuid.UUID, c executor.ModelCall) {
	ctx, cancel := context.WithTimeout(context.Background(), o.Timeout)
	defer cancel()
	inst, err := o.Store.TaskInstance(ctx, runtime)
	if store.IsNotFound(err) {
		if co, ok := o.Normal.(executor.CallObserver); ok {
			co.ModelCall(runtime, run, c)
		}
		return
	}
	if err != nil {
		o.failed(runtime, &run, err)
		return
	}
	turn, err := o.Store.TaskTurn(ctx, run)
	if err == nil && turn.RuntimeID != runtime {
		err = errors.New("the task turn does not match the runtime instance")
	}
	if err != nil {
		o.failed(runtime, &run, err)
		return
	}
	call := runrecord.StoredModelCall(inst.AgentID, turn.ID, c)
	if err := o.Store.SaveModelCall(ctx, call, true); err != nil {
		o.failed(runtime, &run, err)
		return
	}
	if turn.NodeRunID == uuid.Nil {
		return
	}
	ev := apitypes.TaskNodeCallUpdated{TaskID: turn.TaskID, NodeRunID: turn.NodeRunID, RunID: turn.ID, Call: apitypes.FromModelCall(call)}
	if err := o.Store.AppendTaskEvent(ctx, turn.TaskID, apitypes.EventNodeCall, ev); err != nil {
		o.failed(runtime, &run, err)
	}
}

// NodeCallStats are the call figures of a node's conversation (its turns), for the console.
func (s *Service) NodeCallStats(ctx context.Context, p auth.Principal, task, node uuid.UUID) (apitypes.CallStats, error) {
	if p.Kind != auth.KindConsole {
		return apitypes.CallStats{}, apperr.Forbidden("Only the console can read a node's call figures.")
	}
	record, err := s.Store.GetTask(ctx, task)
	if err != nil {
		return apitypes.CallStats{}, err
	}
	if !slices.ContainsFunc(record.View.Nodes, func(n taskmodel.NodeRun) bool { return n.ID == node }) {
		return apitypes.CallStats{}, apperr.NotFound("Task node")
	}
	stats, err := s.Store.NodeCallStats(ctx, node)
	if err != nil {
		return apitypes.CallStats{}, err
	}
	return apitypes.FromCallStats(stats), nil
}

// NodeBackgroundTasks is the running list of a node: the tasks its turns started that still run.
func NodeBackgroundTasks(ctx context.Context, st *store.Store, taskID, nodeRunID, runtimeID uuid.UUID) (apitypes.TaskNodeBackgroundTasks, error) {
	running, err := st.RunningNodeBackgroundTasks(ctx, nodeRunID)
	if err != nil {
		return apitypes.TaskNodeBackgroundTasks{}, err
	}
	return apitypes.TaskNodeBackgroundTasks{TaskID: taskID, NodeRunID: nodeRunID, RuntimeID: runtimeID, Tasks: apitypes.FromBackgroundTasks(running)}, nil
}

// EmitNodeBackgroundTasks puts the running list of the turn's node on the task's event stream.
func EmitNodeBackgroundTasks(ctx context.Context, st *store.Store, turn store.TaskTurn) error {
	if turn.NodeRunID == uuid.Nil {
		return nil
	}
	list, err := NodeBackgroundTasks(ctx, st, turn.TaskID, turn.NodeRunID, turn.RuntimeID)
	if err != nil {
		return err
	}
	return st.AppendTaskEvent(ctx, turn.TaskID, EventNodeBackgroundTasks, list)
}

// ReconcileBackgroundTasks runs at server startup, before any runtime process starts: the tasks still recorded as
// running belong to processes of an earlier server and are no longer followed, so they become unknown (ended at at),
// and each node that had some gets its emptied list on the task's event stream (which outlives restarts).
func ReconcileBackgroundTasks(ctx context.Context, st *store.Store, at time.Time) error {
	marked, err := st.MarkBackgroundTasksUnknown(ctx, at)
	if err != nil {
		return err
	}
	done := map[uuid.UUID]bool{}
	for _, t := range marked {
		if t.TaskTurnID == nil {
			continue
		}
		turn, err := st.TaskTurn(ctx, *t.TaskTurnID)
		if err != nil {
			return err
		}
		if done[turn.NodeRunID] {
			continue
		}
		done[turn.NodeRunID] = true
		if err := EmitNodeBackgroundTasks(ctx, st, turn); err != nil {
			return err
		}
	}
	return nil
}

// NodeBackgroundTasks is the console's list of the background tasks a node's turns started that still run.
func (s *Service) NodeBackgroundTasks(ctx context.Context, p auth.Principal, task, node uuid.UUID) (apitypes.TaskNodeBackgroundTasks, error) {
	if p.Kind != auth.KindConsole {
		return apitypes.TaskNodeBackgroundTasks{}, apperr.Forbidden("Only the console can read a node's background tasks.")
	}
	target, err := s.nodeTarget(ctx, task, node)
	if err != nil {
		return apitypes.TaskNodeBackgroundTasks{}, err
	}
	running, err := s.Store.RunningNodeBackgroundTasks(ctx, node)
	if err != nil {
		return apitypes.TaskNodeBackgroundTasks{}, err
	}
	// Those no runtime process follows any more (their process went away without their end being recorded) end now as
	// unknown.
	kept, ended, err := runrecord.SettleUnfollowed(ctx, s.Store, s.Executor, running, executor.BackgroundUnknown, nil, false)
	if err != nil {
		return apitypes.TaskNodeBackgroundTasks{}, err
	}
	out := apitypes.TaskNodeBackgroundTasks{TaskID: task, NodeRunID: node, RuntimeID: target.RuntimeID, Tasks: apitypes.FromBackgroundTasks(kept)}
	if len(ended) > 0 {
		if err := s.Store.AppendTaskEvent(ctx, task, EventNodeBackgroundTasks, out); err != nil {
			return apitypes.TaskNodeBackgroundTasks{}, err
		}
	}
	return out, nil
}

// StopNodeBackgroundTask stops one background task a node's turns started, for a person; the node's turn goes on.
func (s *Service) StopNodeBackgroundTask(ctx context.Context, p auth.Principal, task, node uuid.UUID, id string, in taskmodel.TaskNodeQueueActionInput) (json.RawMessage, error) {
	return s.nodeBackgroundAction(ctx, p, task, node, id, in, func(target store.TaskConsoleLineage, running []store.BackgroundTask) (any, error) {
		for _, t := range running {
			if t.NativeID == id {
				return s.stopNodeTask(ctx, target, t)
			}
		}
		ended, err := s.Store.TaskTurnBackgroundTasksOfNode(ctx, node, id)
		if err != nil {
			return nil, err
		}
		if len(ended) == 0 {
			return nil, apperr.NotFoundCode(apperr.CodeBackgroundTaskNotFound, "This node has no background task "+id+".")
		}
		e := apperr.Conflict(apperr.CodeBackgroundTaskEnded, "Background task "+id+" has already ended.")
		e.Details = apitypes.BackgroundTaskEndedDetails{Task: apitypes.FromBackgroundTask(ended[len(ended)-1])}
		return nil, e
	})
}

// StopAllNodeBackgroundTasks stops every background task a node's turns started that still runs, for a person.
func (s *Service) StopAllNodeBackgroundTasks(ctx context.Context, p auth.Principal, task, node uuid.UUID, in taskmodel.TaskNodeQueueActionInput) (json.RawMessage, error) {
	return s.nodeBackgroundAction(ctx, p, task, node, "", in, func(target store.TaskConsoleLineage, running []store.BackgroundTask) (any, error) {
		out := apitypes.BackgroundTaskList{Tasks: []apitypes.BackgroundTask{}}
		for _, t := range running {
			v, err := s.stopNodeTask(ctx, target, t)
			if err != nil {
				return nil, err
			}
			out.Tasks = append(out.Tasks, v)
		}
		return out, nil
	})
}

// stopNodeTask asks the executor to stop a task on the node's instance and answers it as its record keeps it then; a
// task that ended meanwhile answers its end. One that no runtime process follows any more ends at once, as stopped by
// the person, and the node's list goes to the task's event stream.
func (s *Service) stopNodeTask(ctx context.Context, target store.TaskConsoleLineage, t store.BackgroundTask) (apitypes.BackgroundTask, error) {
	if stopper, ok := s.Executor.(executor.BackgroundStopper); ok {
		_, err := stopper.StopBackground(ctx, target.RuntimeID, t.NativeID, executor.StopByPerson)
		if err != nil && !errors.Is(err, executor.ErrBackgroundNotFound) {
			return apitypes.BackgroundTask{}, err
		}
		if err != nil {
			reason := executor.StopByPerson
			_, ended, err := runrecord.SettleUnfollowed(ctx, s.Store, s.Executor, []store.BackgroundTask{t}, executor.BackgroundStopped, &reason, true)
			if err != nil {
				return apitypes.BackgroundTask{}, err
			}
			if len(ended) > 0 && t.TaskTurnID != nil {
				turn, err := s.Store.TaskTurn(ctx, *t.TaskTurnID)
				if err == nil {
					err = EmitNodeBackgroundTasks(ctx, s.Store, turn)
				}
				if err != nil {
					return apitypes.BackgroundTask{}, err
				}
			}
		}
	}
	stored, err := s.Store.BackgroundTaskByKey(ctx, t.Key)
	if err != nil {
		return apitypes.BackgroundTask{}, err
	}
	return apitypes.FromBackgroundTask(stored), nil
}

// nodeTarget is the node's Agent and task instance, as the console sees it.
func (s *Service) nodeTarget(ctx context.Context, task, node uuid.UUID) (store.TaskConsoleLineage, error) {
	var target store.TaskConsoleLineage
	_, err := s.Store.MutateTask(ctx, task, nil, func(m *store.TaskMutation) (any, error) {
		m.Unchanged()
		var e error
		target, e = consoleNodeTarget(m, node)
		return nil, e
	})
	return target, err
}

// errFresh tells a replay lookup that the action has not been done yet.
var errFresh = errors.New("the action has not been done yet")

// nodeBackgroundAction does a stop of a node's background tasks once per actionId, for the node's Agent and instance as
// the person expects them (another is a task_conflict); a replay answers what the first call answered.
func (s *Service) nodeBackgroundAction(ctx context.Context, p auth.Principal, task, node uuid.UUID, id string, in taskmodel.TaskNodeQueueActionInput,
	do func(target store.TaskConsoleLineage, running []store.BackgroundTask) (any, error)) (json.RawMessage, error) {
	if p.Kind != auth.KindConsole {
		return nil, apperr.Forbidden("Only the console can stop a node's background tasks.")
	}
	if task == uuid.Nil || node == uuid.Nil || in.ActionID == uuid.Nil || in.ExpectedAgentID == uuid.Nil || in.ExpectedRuntimeID == uuid.Nil {
		return nil, apperr.Invalid("body", "actionId, expectedAgentId and expectedRuntimeId must be non-zero UUIDs.")
	}
	op := "stopAllTaskNodeBackgroundTasks"
	if id != "" {
		op = "stopTaskNodeBackgroundTask"
	}
	action := bodyAction(p, in.ActionID, op, struct {
		NodeID uuid.UUID
		Task   string
		Input  taskmodel.TaskNodeQueueActionInput
	}{node, id, in})
	expected := store.TaskConsoleLineage{TaskID: task, NodeRunID: node, AgentID: in.ExpectedAgentID, RuntimeID: in.ExpectedRuntimeID}
	action.Authorize = func(m *store.TaskMutation) error {
		target, e := consoleNodeTarget(m, node)
		if e != nil {
			return e
		}
		if target != expected {
			return store.TaskConsoleConflict(m, expected, "target_mismatch")
		}
		return nil
	}
	out, err := s.Store.MutateTask(ctx, task, action, func(*store.TaskMutation) (any, error) { return nil, errFresh })
	if err == nil {
		return out, nil
	}
	if !errors.Is(err, errFresh) {
		return nil, err
	}
	running, err := s.Store.RunningNodeBackgroundTasks(ctx, node)
	if err != nil {
		return nil, err
	}
	value, err := do(expected, running)
	if err != nil {
		return nil, err
	}
	return s.Store.MutateTask(ctx, task, action, func(m *store.TaskMutation) (any, error) {
		m.Unchanged()
		return value, nil
	})
}

// EventNodePermissionRequests replaces a node's pending permission requests on the task's event stream.
const EventNodePermissionRequests = "task.node.permission_requests.updated"

// NodePermissionRequests is the pending list of a node: the requests of its turns still waiting for a person.
func NodePermissionRequests(ctx context.Context, st *store.Store, taskID, nodeRunID, runtimeID uuid.UUID) (apitypes.TaskNodePermissionRequests, error) {
	pending, err := st.NodePendingPermissionRequests(ctx, nodeRunID)
	if err != nil {
		return apitypes.TaskNodePermissionRequests{}, err
	}
	return apitypes.TaskNodePermissionRequests{TaskID: taskID, NodeRunID: nodeRunID, RuntimeID: runtimeID, Requests: apitypes.FromPermissionRequests(pending)}, nil
}

// EmitNodePermissionRequests puts the pending list of the node of a task turn on the task's event stream.
func EmitNodePermissionRequests(ctx context.Context, st *store.Store, turnID uuid.UUID) error {
	turn, err := st.TaskTurn(ctx, turnID)
	if err != nil || turn.NodeRunID == uuid.Nil {
		return err
	}
	list, err := NodePermissionRequests(ctx, st, turn.TaskID, turn.NodeRunID, turn.RuntimeID)
	if err != nil {
		return err
	}
	return st.AppendTaskEvent(ctx, turn.TaskID, EventNodePermissionRequests, list)
}

// NodePermissionRequests is a node's pending permission requests, for the console.
func (s *Service) NodePermissionRequests(ctx context.Context, p auth.Principal, task, node uuid.UUID) (apitypes.TaskNodePermissionRequests, error) {
	if p.Kind != auth.KindConsole {
		return apitypes.TaskNodePermissionRequests{}, apperr.Forbidden("Only the console can read a node's permission requests.")
	}
	target, err := s.nodeTarget(ctx, task, node)
	if err != nil {
		return apitypes.TaskNodePermissionRequests{}, err
	}
	return NodePermissionRequests(ctx, s.Store, task, node, target.RuntimeID)
}
