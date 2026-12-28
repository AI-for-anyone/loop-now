package tasks

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"sync"
	"time"

	"github.com/google/uuid"
	"loop-now/internal/server/apitypes"
	"loop-now/internal/server/db"
	"loop-now/internal/server/executor"
	"loop-now/internal/server/store"
)

// Observer links instance process records to the real Agent and task turn; regular records keep their original path.
//
// Every record first asks whether its runtime is a task instance and which turn it belongs to. Both answers never
// change, so they are read with small queries (not the instance's snapshot or the turn's text) and remembered. A record
// that could not be written because the database did not answer in time is written again in the background
// (Retries); one that can never be written (its turn belongs to another runtime) is not.
type Observer struct {
	Store   *store.Store
	Normal  executor.Observer
	Timeout time.Duration
	Log     *slog.Logger
	// Retries are the waits before each new try to keep a record (event, usage, model call or background task state)
	// that could not be kept; nil means recordRetries.
	Retries []time.Duration

	mu        sync.Mutex
	instances map[uuid.UUID]*instanceRef
	turns     map[uuid.UUID]turnRef
}

// recordRetries are the waits before each new try to keep a record that could not be kept: a lost record leaves a run
// without its tool steps, usage or calls, and a background task recorded as running. Trying again is safe: each record
// is written under the ID it got on its first try, and a write that did commit before is not repeated.
var recordRetries = []time.Duration{time.Second, 3 * time.Second, 10 * time.Second, 30 * time.Second}

// rememberedRefs bounds the remembered instances and turns; past it they are forgotten and read again.
const rememberedRefs = 4096

// instanceRef is a task instance's Agent and task.
type instanceRef struct{ agent, task uuid.UUID }

// turnRef is what records need of a task turn; none of it changes after the turn is queued.
type turnRef struct {
	turn store.TaskTurn
}

// errTurnMismatch is a record whose turn belongs to another runtime: it can never be written.
var errTurnMismatch = errors.New("the task turn belongs to another runtime instance")

// instance returns the runtime's task instance, or nil when the runtime is not one (a regular Agent).
func (o *Observer) instance(ctx context.Context, runtime uuid.UUID) (*instanceRef, error) {
	o.mu.Lock()
	ref, ok := o.instances[runtime]
	o.mu.Unlock()
	if ok {
		return ref, nil
	}
	var r instanceRef
	err := o.Store.Pool.QueryRow(ctx, `SELECT agent_id,task_id FROM task_instances WHERE id=$1`, runtime).Scan(&r.agent, &r.task)
	switch {
	case db.IsNoRows(err):
		ref = nil
	case err != nil:
		return nil, fmt.Errorf("read the task instance: %w", err)
	default:
		ref = &r
	}
	o.mu.Lock()
	if o.instances == nil || len(o.instances) >= rememberedRefs {
		o.instances = map[uuid.UUID]*instanceRef{}
	}
	o.instances[runtime] = ref
	o.mu.Unlock()
	return ref, nil
}

// turn returns the task turn run of runtime; errTurnMismatch when it belongs to another runtime.
func (o *Observer) turn(ctx context.Context, runtime, run uuid.UUID) (store.TaskTurn, error) {
	o.mu.Lock()
	ref, ok := o.turns[run]
	o.mu.Unlock()
	if !ok {
		t := store.TaskTurn{ID: run}
		var node *uuid.UUID
		err := o.Store.Pool.QueryRow(ctx, `SELECT task_id,runtime_id,node_run_id,trigger_inbox_message_id,request_id FROM task_turns WHERE id=$1`, run).
			Scan(&t.TaskID, &t.RuntimeID, &node, &t.TriggerInboxID, &t.RequestID)
		if node != nil {
			t.NodeRunID = *node
		}
		if db.IsNoRows(err) {
			return store.TaskTurn{}, fmt.Errorf("%w: turn %s is not recorded", errTurnMismatch, run)
		}
		if err != nil {
			return store.TaskTurn{}, fmt.Errorf("read the task turn: %w", err)
		}
		ref = turnRef{turn: t}
		o.mu.Lock()
		if o.turns == nil || len(o.turns) >= rememberedRefs {
			o.turns = map[uuid.UUID]turnRef{}
		}
		o.turns[run] = ref
		o.mu.Unlock()
	}
	if ref.turn.RuntimeID != runtime {
		return store.TaskTurn{}, errTurnMismatch
	}
	return ref.turn, nil
}

// keep writes a record of a task instance once and, when that failed for a reason that can pass, again in the
// background after each of the Retries. what names the record in the logs.
func (o *Observer) keep(runtime uuid.UUID, run *uuid.UUID, what string, write func(context.Context) error) {
	try := func() error {
		ctx, cancel := context.WithTimeout(context.Background(), o.Timeout)
		defer cancel()
		return write(ctx)
	}
	err := try()
	if err == nil {
		return
	}
	retry := !errors.Is(err, errTurnMismatch)
	o.failed(runtime, run, err, "record", what, "willRetry", retry)
	if !retry {
		return
	}
	retries := o.Retries
	if retries == nil {
		retries = recordRetries
	}
	go func() {
		for i, wait := range retries {
			time.Sleep(wait)
			err := try()
			if err == nil {
				if o.Log != nil {
					o.Log.Info("kept the task run record on a later try", "record", what, "runtimeId", runtime, "runId", run, "try", i+2)
				}
				return
			}
			if errors.Is(err, errTurnMismatch) || i == len(retries)-1 {
				if o.Log != nil {
					o.Log.Warn("gave up writing the task run record", "record", what, "runtimeId", runtime, "runId", run, "tries", i+2, "error", err)
				}
				return
			}
		}
	}()
}

func (o *Observer) Event(runtime uuid.UUID, run *uuid.UUID, e executor.Event) {
	ctx, cancel := context.WithTimeout(context.Background(), o.Timeout)
	inst, err := o.instance(ctx, runtime)
	cancel()
	if err == nil && inst == nil {
		o.Normal.Event(runtime, run, e)
		return
	}
	// Kept in microseconds: what the task's stream says is what call-stats read back.
	at := e.At
	if at.IsZero() {
		at = time.Now().UTC()
	}
	at = at.Truncate(time.Microsecond)
	data := e.Data
	if data == nil {
		data = map[string]any{}
	}
	encoded, encodeErr := json.Marshal(data)
	if encodeErr != nil {
		o.failed(runtime, run, encodeErr, "record", e.Type)
		return
	}
	if run != nil {
		o.Store.Work.Detail(*run, e.Type, data)
	}
	id := uuid.Must(uuid.NewV7())
	o.keep(runtime, run, e.Type, func(ctx context.Context) error {
		inst, err := o.instance(ctx, runtime)
		if err != nil {
			return err
		}
		if inst == nil {
			o.Normal.Event(runtime, run, e)
			return nil
		}
		var node *string
		var trigger *uuid.UUID
		var turn store.TaskTurn
		if run != nil {
			if turn, err = o.turn(ctx, runtime, *run); err != nil {
				return err
			}
			if turn.NodeRunID != uuid.Nil {
				value := turn.NodeRunID.String()
				node = &value
			}
			trigger = turn.TriggerInboxID
		}
		tag, err := o.Store.Pool.Exec(ctx, `INSERT INTO lifecycle_events(id,at,agent_id,type,data,instance_id,task_id,workflow_node,task_turn_id,inbox_message_id) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) ON CONFLICT(id) DO NOTHING`, id, at, inst.agent, e.Type, json.RawMessage(encoded), o.Store.InstanceID, inst.task, node, run, trigger)
		if err != nil {
			return err
		}
		// A compaction of a node's context in one of its turns is said on the task's stream: the node's call figures
		// change. A later try that finds the event already written does not say it again.
		if tag.RowsAffected() == 0 || e.Type != store.EventContextCompaction || node == nil {
			return nil
		}
		if c, ok := store.ContextCompactionOf(at, data); ok {
			ev := apitypes.TaskNodeContextCompacted{TaskID: turn.TaskID, NodeRunID: turn.NodeRunID, RunID: turn.ID, Compaction: apitypes.FromContextCompaction(c)}
			if err := o.Store.AppendTaskEvent(ctx, turn.TaskID, apitypes.EventNodeContextCompacted, ev); err != nil {
				o.failed(runtime, run, err, "record", apitypes.EventNodeContextCompacted)
			}
		}
		return nil
	})
}

func (o *Observer) Usage(runtime uuid.UUID, run *uuid.UUID, u executor.Usage) {
	ctx, cancel := context.WithTimeout(context.Background(), o.Timeout)
	inst, err := o.instance(ctx, runtime)
	cancel()
	if err == nil && inst == nil {
		o.Normal.Usage(runtime, run, u)
		return
	}
	nullable := func(v string) *string {
		if v == "" {
			return nil
		}
		return &v
	}
	id, at := uuid.Must(uuid.NewV7()), time.Now().UTC().Truncate(time.Microsecond)
	o.keep(runtime, run, "usage", func(ctx context.Context) error {
		inst, err := o.instance(ctx, runtime)
		if err != nil {
			return err
		}
		if inst == nil {
			o.Normal.Usage(runtime, run, u)
			return nil
		}
		if run != nil {
			if _, err := o.turn(ctx, runtime, *run); err != nil {
				return err
			}
		}
		_, err = o.Store.Pool.Exec(ctx, `INSERT INTO usage_records(id,at,agent_id,task_id,task_turn_id,kind,provider,model,response_model,stop_reason,input,output,cache_read,cache_write,reasoning,duration_ms,calls,call_context) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18) ON CONFLICT(id) DO NOTHING`, id, at, inst.agent, inst.task, run, u.Kind, nullable(u.Provider), nullable(u.Model), nullable(u.ResponseModel), nullable(u.StopReason), u.Input, u.Output, u.CacheRead, u.CacheWrite, u.Reasoning, u.DurationMs, u.Calls, u.Context)
		return err
	})
}

func (o *Observer) ProcessChanged(runtime uuid.UUID) {
	ctx, cancel := context.WithTimeout(context.Background(), o.Timeout)
	defer cancel()
	inst, err := o.instance(ctx, runtime)
	if err != nil {
		o.failed(runtime, nil, err, "record", "process")
		return
	}
	if inst == nil {
		o.Normal.ProcessChanged(runtime)
		return
	}
	o.Normal.ProcessChanged(inst.agent)
}

// failed logs a record that could not be written, with the real error. It reads nothing more from the database (the
// database is often why the record failed): what it adds comes from what the observer already knows.
func (o *Observer) failed(runtime uuid.UUID, run *uuid.UUID, err error, attrs ...any) {
	if err == nil || o.Log == nil {
		return
	}
	attrs = append(attrs, "runtimeId", runtime, "runId", run, "instanceId", o.Store.InstanceID, "error", err)
	o.mu.Lock()
	if inst := o.instances[runtime]; inst != nil {
		attrs = append(attrs, "agentId", inst.agent, "taskId", inst.task)
	}
	if run != nil {
		if t, ok := o.turns[*run]; ok {
			attrs = append(attrs, "nodeRunId", taskNodeRef(t.turn.NodeRunID), "inboxMessageId", t.turn.TriggerInboxID, "requestId", t.turn.RequestID)
		}
	}
	o.mu.Unlock()
	o.Log.Warn("failed to write the task run record", attrs...)
}

var _ executor.Observer = (*Observer)(nil)
