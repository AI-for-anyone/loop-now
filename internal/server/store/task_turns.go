package store

import (
	"context"
	"encoding/json"
	"strconv"
	"time"

	"loop-now/internal/server/apperr"
	"loop-now/internal/server/reqid"
	"loop-now/internal/server/taskmodel"

	"github.com/google/uuid"

	"loop-now/internal/server/db"
)

type TaskTurn struct {
	ID, TaskID, RuntimeID, NodeRunID, UserMessageID, AssistantMessageID uuid.UUID
	ExecutionMode, Status, Origin, Text, Reply                          string
	Priority                                                            int
	QueueSeq                                                            int64
	ErrorCode, ErrorMessage                                             *string
	QueuedAt                                                            time.Time
	StartedAt, EndedAt                                                  *time.Time
	TriggerInboxID                                                      *uuid.UUID
	WakeSleepID                                                         *uuid.UUID
	RequestID                                                           *uuid.UUID
	VoidReason                                                          *string
}

// insertTaskTurn inserts a task turn and returns it: cols and vals do not include queue_seq; the queue number is taken
// from the sequence task_turns.queue_seq (formerly an identity column). args correspond in order to $1...$n in vals.
func insertTaskTurn(ctx context.Context, tx *db.Tx, cols, vals string, args ...any) (TaskTurn, error) {
	seq, err := tx.NextSeq(ctx, "task_turns.queue_seq")
	if err != nil {
		return TaskTurn{}, err
	}
	return scanTaskTurn(tx.QueryRow(ctx, `INSERT INTO task_turns(`+cols+`,queue_seq) VALUES(`+vals+`,$`+strconv.Itoa(len(args)+1)+`) RETURNING `+taskTurnColumns, append(args, seq)...))
}

const taskTurnColumns = `id,task_id,runtime_id,node_run_id,user_message_id,assistant_message_id,status,origin,priority,queue_seq,text,reply,error_code,error_message,queued_at,started_at,ended_at,trigger_inbox_message_id,request_id,wake_sleep_id,execution_mode,void_reason`

func scanTaskTurn(r db.Scanner) (TaskTurn, error) {
	var t TaskTurn
	var node *uuid.UUID
	e := r.Scan(&t.ID, &t.TaskID, &t.RuntimeID, &node, &t.UserMessageID, &t.AssistantMessageID, &t.Status, &t.Origin, &t.Priority, &t.QueueSeq, &t.Text, &t.Reply, &t.ErrorCode, &t.ErrorMessage, &t.QueuedAt, &t.StartedAt, &t.EndedAt, &t.TriggerInboxID, &t.RequestID, &t.WakeSleepID, &t.ExecutionMode, &t.VoidReason)
	if node != nil {
		t.NodeRunID = *node
	}
	return t, e
}

// EnqueueTaskTurn queues a turn for the task's current node (EnqueueTaskTurnFor with the one current node).
func (s *Store) EnqueueTaskTurn(ctx context.Context, m *TaskMutation, text, origin string, priority int, trigger *uuid.UUID) (TaskTurn, error) {
	return s.EnqueueTaskTurnFor(ctx, m, m.Record.Current(), text, origin, priority, trigger)
}

// EnqueueTaskTurnFor queues a turn for node, which must be a current node of the task.
func (s *Store) EnqueueTaskTurnFor(ctx context.Context, m *TaskMutation, node *taskmodel.NodeRun, text, origin string, priority int, trigger *uuid.UUID) (TaskTurn, error) {
	if node == nil || m.Record.ActiveNode(node.ID) == nil || m.Record.Ended() {
		return TaskTurn{}, apperr.Conflict(apperr.CodeTaskConflict, "There is no current task node that can receive messages.")
	}
	if origin == "task_node" {
		if e := s.cancelUnboundInboxQueue(ctx, m, node.RuntimeID); e != nil {
			return TaskTurn{}, e
		}
	}
	if origin == "inbox_reminder" {
		if e := s.cancelUnboundInboxQueue(ctx, m, node.RuntimeID); e != nil {
			return TaskTurn{}, e
		}
		old, err := scanTaskTurn(m.Tx.QueryRow(ctx, `SELECT `+taskTurnColumns+` FROM task_turns WHERE runtime_id=$1 AND node_run_id=$2 AND status='queued' AND origin='inbox_reminder' AND inbox_scope_node_id IS NULL AND priority=$3`, node.RuntimeID, node.ID, priority))
		if err == nil {
			if err = s.WakeSleepForWorkTx(ctx, m.Tx, m, node.AgentID, node.RuntimeID, old.ID); err != nil {
				return old, err
			}
			return scanTaskTurn(m.Tx.QueryRow(ctx, `SELECT `+taskTurnColumns+` FROM task_turns WHERE id=$1`, old.ID))
		}
		if err != db.ErrNoRows {
			return TaskTurn{}, err
		}
	}
	id, user, assistant := uuid.Must(uuid.NewV7()), uuid.Must(uuid.NewV7()), uuid.Must(uuid.NewV7())
	t, err := insertTaskTurn(ctx, m.Tx, `id,task_id,runtime_id,node_run_id,user_message_id,assistant_message_id,status,origin,priority,text,trigger_inbox_message_id,request_id`, `$1,$2,$3,$4,$5,$6,'queued',$7,$8,$9,$10,$11`, id, m.Record.View.Task.ID, node.RuntimeID, node.ID, user, assistant, origin, priority, text, trigger, taskRequestID(ctx, m, node, origin))
	if err != nil {
		return t, err
	}
	if err = s.taskLifecycle(ctx, m.Tx, t, EventRunQueued, map[string]any{"origin": t.Origin}); err != nil {
		return t, err
	}
	if origin != "sleep_wake" {
		if err = s.WakeSleepForWorkTx(ctx, m.Tx, m, node.AgentID, node.RuntimeID, t.ID); err != nil {
			return t, err
		}
	}
	t, err = scanTaskTurn(m.Tx.QueryRow(ctx, `SELECT `+taskTurnColumns+` FROM task_turns WHERE id=$1`, t.ID))
	if err != nil {
		return t, err
	}
	node.RunIDs = append(node.RunIDs, t.ID)
	if err = m.Emit("message.created", taskMessage(t, false)); err != nil {
		return t, err
	}
	return t, nil
}
func taskMessage(t TaskTurn, assistant bool) taskmodel.Message {
	m := taskmodel.Message{ID: t.UserMessageID, RunID: t.ID, NodeRunID: t.NodeRunID, Role: "user", Text: t.Text, Origin: t.Origin, WakeSleepID: t.WakeSleepID, VoidReason: t.VoidReason, Status: t.Status, CreatedAt: t.QueuedAt}
	if assistant {
		m.ID = t.AssistantMessageID
		m.Role = "assistant"
		m.ErrorCode = t.ErrorCode
		m.ErrorMessage = taskmodel.PublicError(t.ErrorCode, t.ErrorMessage)
		m.Text = t.Reply
		if t.StartedAt != nil {
			m.CreatedAt = *t.StartedAt
		}
	}
	return m
}

func (s *Store) ClaimTaskTurn(ctx context.Context, taskID, runtimeID uuid.UUID) (TaskTurn, bool, error) {
	var turn TaskTurn
	found := false
	_, err := s.MutateTask(ctx, taskID, nil, func(m *TaskMutation) (any, error) {
		m.Unchanged()
		if fenced, e := s.TaskLarkRuntimeFencedTx(ctx, m, runtimeID); e != nil || fenced {
			return nil, e
		}
		if e := s.ExpireTaskConsoleTurnsTx(ctx, m, runtimeID); e != nil {
			return nil, e
		}
		if m.Record.Ended() {
			return nil, nil
		}
		node := m.Record.ActiveFor(runtimeID)
		if node == nil || node.Status == "blocked" {
			return nil, nil
		}
		var active bool
		if e := m.Tx.QueryRow(ctx, `SELECT EXISTS(SELECT 1 FROM task_turns WHERE runtime_id=$1 AND status IN ('starting','running','aborting'))`, runtimeID).Scan(&active); e != nil {
			return nil, e
		}
		if active {
			return nil, nil
		}
		var t TaskTurn
		var e error
		// When a reminder turn is claimed and no longer has pending messages, void it and claim the next turn.
		for {
			t, e = scanTaskTurn(m.Tx.QueryRow(ctx, `SELECT `+taskTurnColumns+` FROM task_turns WHERE runtime_id=$1 AND node_run_id=$2 AND status='queued' AND (origin<>'sleep_wake' OR EXISTS(SELECT 1 FROM agent_sleeps z WHERE z.id=task_turns.wake_sleep_id AND z.wake_run_id=task_turns.id AND z.state='woken' AND z.mode='task_node')) ORDER BY priority,queue_seq LIMIT 1`, runtimeID, node.ID))
			if e == db.ErrNoRows {
				return nil, nil
			}
			if e != nil {
				return nil, e
			}
			strict, valid, e := s.GuardTaskConsoleTurnTx(ctx, m, t)
			if e != nil {
				return nil, e
			}
			if !valid || strict && t.ExecutionMode != "task_node" {
				return nil, nil
			}
			skip, e := s.prepareTaskReminderClaimTx(ctx, m, &t)
			if e != nil {
				return nil, e
			}
			if !skip {
				break
			}
		}
		now := time.Now().UTC()
		if e := s.BindTaskNodeInboxBatchTx(ctx, m, t); e != nil {
			return nil, e
		}
		if e := s.BindTaskLarkTurnTx(ctx, m, t); e != nil {
			return nil, e
		}
		t.Status = "starting"
		t.ExecutionMode = "task_node"
		t.StartedAt = &now
		if _, e = m.Tx.Exec(ctx, `UPDATE task_turns SET status='starting',started_at=$2,execution_mode='task_node' WHERE id=$1`, t.ID, now); e != nil {
			return nil, e
		}
		if e = s.taskLifecycle(ctx, m.Tx, t, EventRunDispatched, nil); e != nil {
			return nil, e
		}
		if node.StartedAt == nil {
			node.StartedAt = &now
		}
		if node.Output == nil {
			node.Status = "running"
		}
		m.Record.View.Task.Status = "running"
		m.Record.View.Task.ClearReason()
		turn, found = t, true
		m.Changed()
		if e = m.Emit("node.updated", map[string]any{"node": node}); e != nil {
			return nil, e
		}
		return nil, m.Emit("message.created", taskMessage(t, false))
	})
	return turn, found, err
}

// UpdateTaskTurn records the current turn's text and status; whether the node advances is decided by the coordinator
// once the turn has fully ended.
func (s *Store) UpdateTaskTurn(ctx context.Context, taskID, turnID uuid.UUID, status, reply string, errorCode, errorMessage *string) (TaskTurn, error) {
	var turn TaskTurn
	_, err := s.MutateTask(ctx, taskID, nil, func(m *TaskMutation) (any, error) {
		var err error
		turn, err = s.UpdateTaskTurnTx(ctx, m, turnID, status, reply, errorCode, errorMessage)
		return nil, err
	})
	return turn, err
}
func (s *Store) UpdateTaskTurnTx(ctx context.Context, m *TaskMutation, turnID uuid.UUID, status, reply string, errorCode, errorMessage *string) (TaskTurn, error) {
	t, e := scanTaskTurn(m.Tx.QueryRow(ctx, `SELECT `+taskTurnColumns+` FROM task_turns WHERE id=$1 AND task_id=$2`, turnID, m.Record.View.Task.ID))
	if e != nil {
		return TaskTurn{}, notFoundIfNoRows(e, "Task turn")
	}
	if t.Status == "completed" || t.Status == "failed" || t.Status == "interrupted" {
		m.Unchanged()
		return t, nil
	}
	if m.Record.Ended() {
		status = "interrupted"
	}
	// Text callbacks cannot change starting/aborting state; Running owns that transition.
	if status == "running" && t.Status != "running" {
		status = t.Status
	}
	t.Status, t.Reply, t.ErrorCode, t.ErrorMessage = status, reply, errorCode, errorMessage
	if status == "completed" || status == "failed" || status == "interrupted" {
		now := time.Now().UTC()
		t.EndedAt = &now
	}
	_, e = m.Tx.Exec(ctx, `UPDATE task_turns SET status=$2,reply=$3,error_code=$4,error_message=$5,ended_at=$6 WHERE id=$1`, t.ID, t.Status, t.Reply, errorCode, errorMessage, t.EndedAt)
	if e != nil {
		return TaskTurn{}, e
	}
	if t.EndedAt != nil {
		s.Work.End(t.ID)
		if e = s.taskEndedEvent(ctx, m, t); e != nil {
			return TaskTurn{}, e
		}
	}
	if t.NodeRunID == uuid.Nil {
		return t, nil
	}
	if e = m.Emit("message.created", taskMessage(t, false)); e != nil {
		return TaskTurn{}, e
	}
	return t, m.Emit("message.created", taskMessage(t, true))
}

// SaveTaskTurnText keeps the text a starting or running task turn has streamed so far, and tells the task's live
// streams with one message.created event for its reply that takes the place of the turn's previous one (replaced, 0
// for none, removed in any case): an event carries the whole text, so only the newest is worth reading, and however
// long a reply streams it leaves one such row behind, not one per chunk. It reads and writes only the turn and its
// events, never the task's document, so it does not change the task's version. It returns the new event's position, or
// 0 when no event was written: the turn or its task has ended (the turn's end writes its final text), or the turn
// belongs to no node.
func (s *Store) SaveTaskTurnText(ctx context.Context, taskID, turnID uuid.UUID, text string, replaced int64) (int64, error) {
	var event int64
	err := s.inTx(ctx, func(tx *db.Tx) error {
		event = 0
		if replaced != 0 {
			if _, err := tx.Exec(ctx, `DELETE FROM task_events WHERE id=$1 AND task_id=$2 AND type='message.created'`, replaced, taskID); err != nil {
				return err
			}
		}
		t, err := scanTaskTurn(tx.QueryRow(ctx, `UPDATE task_turns SET reply=$3 WHERE id=$1 AND task_id=$2 AND status IN ('starting','running','aborting')
 AND NOT EXISTS(SELECT 1 FROM task_records r WHERE r.id=$2 AND r.ended_at IS NOT NULL) RETURNING `+taskTurnColumns, turnID, taskID, text))
		if db.IsNoRows(err) {
			return nil
		}
		if err != nil {
			return err
		}
		if t.NodeRunID == uuid.Nil {
			return nil
		}
		data, err := json.Marshal(taskMessage(t, true))
		if err != nil {
			return err
		}
		return tx.QueryRow(ctx, `INSERT INTO task_events(task_id,project_id,type,data) SELECT id,project_id,'message.created',$2 FROM task_records WHERE id=$1 RETURNING id`, taskID, json.RawMessage(data)).Scan(&event)
	})
	return event, err
}

// TouchTask records that the task changed now (its version and update time, with a task.updated event), unless it
// has ended. A reply that keeps streaming text does so now and then (tasks.Options.TaskTouchInterval): the text is not
// part of the task's document, but the task list sorts by the time of the last change and shows it.
func (s *Store) TouchTask(ctx context.Context, id uuid.UUID) error {
	_, err := s.MutateTask(ctx, id, nil, func(m *TaskMutation) (any, error) {
		if m.Record.Ended() {
			m.Unchanged()
		}
		return nil, nil
	})
	return err
}

// DropTaskTurnTextEvent removes the last event SaveTaskTurnText wrote for a turn once the turn's end has written its
// final text.
func (s *Store) DropTaskTurnTextEvent(ctx context.Context, taskID uuid.UUID, event int64) error {
	_, err := s.Pool.Exec(ctx, `DELETE FROM task_events WHERE id=$1 AND task_id=$2 AND type='message.created'`, event, taskID)
	return err
}

func (s *Store) TaskTurn(ctx context.Context, id uuid.UUID) (TaskTurn, error) {
	t, err := scanTaskTurn(s.Pool.QueryRow(ctx, `SELECT `+taskTurnColumns+` FROM task_turns WHERE id=$1`, id))
	return t, notFoundIfNoRows(err, "Task turn")
}
func (s *Store) TaskNodeMessages(ctx context.Context, taskID, nodeID uuid.UUID, cursor string, limit int) (taskmodel.MessagePage, error) {
	if limit <= 0 {
		limit = 20
	}
	if limit > 100 {
		limit = 100
	}
	var at *time.Time
	var after *uuid.UUID
	if cursor != "" {
		t, id, err := parseTaskCursor(cursor)
		if err != nil {
			return taskmodel.MessagePage{}, err
		}
		at, after = &t, &id
	}
	rows, err := s.Pool.Query(ctx, `SELECT id,run_id,node_run_id,role,text,origin,status,created_at,error_code,error_message,wake_sleep_id,void_reason FROM (
	 SELECT user_message_id AS id,id AS run_id,node_run_id,'user' AS role,text,origin,status,queued_at AS created_at,NULL AS error_code,NULL AS error_message,wake_sleep_id,void_reason FROM task_turns WHERE task_id=$1 AND node_run_id=$2
	 UNION ALL SELECT assistant_message_id,id,node_run_id,'assistant',reply,origin,status,coalesce(started_at,queued_at),error_code,error_message,wake_sleep_id,void_reason FROM task_turns WHERE task_id=$1 AND node_run_id=$2 AND status<>'queued'
	) m WHERE ($3 IS NULL OR (created_at,id)>($3,$4)) ORDER BY created_at,id LIMIT $5`, taskID, nodeID, at, after, limit+1)
	if err != nil {
		return taskmodel.MessagePage{}, err
	}
	items, err := db.CollectRows(rows, func(r db.CollectableRow) (taskmodel.Message, error) {
		var m taskmodel.Message
		e := r.Scan(&m.ID, &m.RunID, &m.NodeRunID, &m.Role, &m.Text, &m.Origin, &m.Status, &m.CreatedAt, &m.ErrorCode, &m.ErrorMessage, &m.WakeSleepID, &m.VoidReason)
		m.ErrorMessage = taskmodel.PublicError(m.ErrorCode, m.ErrorMessage)
		return m, e
	})
	if err != nil {
		return taskmodel.MessagePage{}, err
	}
	out := taskmodel.MessagePage{Messages: items}
	if out.Messages == nil {
		out.Messages = []taskmodel.Message{}
	}
	if len(items) > limit {
		out.Messages = items[:limit]
		last := out.Messages[len(out.Messages)-1]
		c := taskCursor(last.CreatedAt, last.ID)
		out.NextCursor = &c
	}
	return out, nil
}

func (s *Store) InterruptTaskTurns(ctx context.Context, m *TaskMutation, nodeRunID uuid.UUID) error {
	rows, err := m.Tx.Query(ctx, `UPDATE task_turns SET error_code=CASE WHEN status='queued' AND EXISTS(SELECT 1 FROM task_console_message_lineage l WHERE l.run_id=task_turns.id) THEN 'task_conflict' ELSE error_code END,error_message=CASE WHEN status='queued' AND EXISTS(SELECT 1 FROM task_console_message_lineage l WHERE l.run_id=task_turns.id) THEN 'The original node has ended or is no longer valid. This message was not run.' ELSE error_message END,status=CASE WHEN status='queued' THEN 'interrupted' ELSE 'aborting' END,ended_at=CASE WHEN status='queued' THEN now() ELSE ended_at END WHERE task_id=$1 AND node_run_id=$2 AND status IN ('queued','starting','running') RETURNING `+taskTurnColumns, m.Record.View.Task.ID, nodeRunID)
	if err != nil {
		return err
	}
	turns, err := db.CollectRows(rows, func(r db.CollectableRow) (TaskTurn, error) { return scanTaskTurn(r) })
	if err != nil {
		return err
	}
	for _, turn := range turns {
		if err = s.taskAbortEvent(ctx, m, turn); err != nil {
			return err
		}
		if turn.NodeRunID == uuid.Nil {
			continue
		}
		if err = m.Emit("message.created", taskMessage(turn, false)); err != nil {
			return err
		}
		if turn.StartedAt != nil {
			if err = m.Emit("message.created", taskMessage(turn, true)); err != nil {
				return err
			}
		}
	}
	return nil
}

// taskRequestID is the request a turn for node n belongs to: the one in progress, else, for the first message of the
// start step, the request that created the task.
func taskRequestID(ctx context.Context, m *TaskMutation, n *taskmodel.NodeRun, origin string) *uuid.UUID {
	if id, e := uuid.Parse(reqid.From(ctx)); e == nil {
		return &id
	}
	if origin == "task_node" && n != nil && n.StepID == m.Record.View.Workflow.StartStepID && n.Visit == 1 && n.Attempt == 1 {
		return m.Record.CreationRequestID
	}
	return nil
}
