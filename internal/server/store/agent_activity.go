package store

import (
	"context"
	"slices"
	"sync"
	"time"

	"github.com/google/uuid"

	"loop-now/internal/server/agentactivity"
	"loop-now/internal/server/db"
	"loop-now/internal/server/taskmodel"
)

// restartedText is why a reply that a server restart cut off failed; such a run has no error message. Migration 34
// writes the same words.
const restartedText = "The server restarted before the reply ended."

// activityTextRunes is how much of a reply or an error agent_activity keeps, for the one line made from it.
const activityTextRunes = 2000

// saveLastReplyTx keeps the reply that just ended as the Agent's last one (agent_activity): reply is what it said last,
// seq its place in the conversation. A turn that never ran is no reply.
func saveLastReplyTx(ctx context.Context, tx *db.Tx, run Run, reply string, seq int64) error {
	if run.EndReason == "no_pending_messages" || run.EndReason == "merged_into_reply" {
		return nil
	}
	state, text := agentactivity.StateDone, reply
	if run.Status == "failed" {
		state, text = agentactivity.StateFailed, run.ErrorMessage
	} else if run.EndReason == "server_restart" {
		state, text = agentactivity.StateFailed, restartedText
	}
	_, err := tx.Exec(ctx, `INSERT INTO agent_activity (agent_id, run_id, state, ended_at, text, reply_seq) VALUES ($1, $2, $3, $4, $5, $6)
		ON CONFLICT (agent_id) DO UPDATE SET run_id = excluded.run_id, state = excluded.state, ended_at = excluded.ended_at,
			text = excluded.text, reply_seq = excluded.reply_seq`,
		run.AgentID, run.ID, state, run.EndedAt, clipRunes(text, activityTextRunes), seq)
	return err
}

// MarkAgentSeen keeps that the person has seen the Agent's conversation up to a run of it: that run, and every reply
// that ended before it began. What a run that has not ended says later is not seen. It only moves forward. Returns
// not_found when the Agent does not exist or the run is not in its conversation.
func (s *Store) MarkAgentSeen(ctx context.Context, agent, run uuid.UUID) error {
	var seen, stored int64
	err := s.Pool.ReadTx(ctx, func(tx *db.Tx) error {
		if err := tx.QueryRow(ctx, `SELECT 1 FROM agents WHERE id = $1 AND deleted_at IS NULL`, agent).Scan(new(int)); err != nil {
			return notFoundIfNoRows(err, "Agent")
		}
		var began time.Time
		if err := tx.QueryRow(ctx, `SELECT coalesce(r.started_at, r.queued_at), max(
				coalesce((SELECT m.seq FROM conversation_messages m WHERE m.id = r.user_message_id), 0),
				coalesce((SELECT m.seq FROM conversation_messages m WHERE m.run_id = r.id AND m.role = 'assistant'), 0))
			FROM runs r WHERE r.id = $1 AND r.agent_id = $2`, run, agent).Scan(&began, &seen); err != nil {
			return notFoundIfNoRows(err, "Run")
		}
		var ended *time.Time
		var reply int64
		err := tx.QueryRow(ctx, `SELECT ended_at, reply_seq, seen_seq FROM agent_activity WHERE agent_id = $1`, agent).Scan(&ended, &reply, &stored)
		if db.IsNoRows(err) {
			return nil
		}
		if err == nil && ended != nil && !ended.After(began) {
			seen = max(seen, reply)
		}
		return err
	})
	if err != nil || seen <= stored {
		return err
	}
	_, err = s.Pool.Exec(ctx, `INSERT INTO agent_activity (agent_id, seen_seq) VALUES ($1, $2)
		ON CONFLICT (agent_id) DO UPDATE SET seen_seq = max(seen_seq, excluded.seen_seq)`, agent, seen)
	return err
}

// SetAskingRunTx keeps which run asked a question: the one the asking Agent, or its instance in a task, works on now;
// none when it works on none, or when no Agent asked.
func SetAskingRunTx(ctx context.Context, tx *db.Tx, question uuid.UUID, from Party) error {
	if from.Kind != "agent" {
		return nil
	}
	active, asker := `SELECT id FROM runs WHERE agent_id = $2`, from.ID
	if from.RuntimeID != uuid.Nil {
		active, asker = `SELECT id FROM task_turns WHERE runtime_id = $2`, from.RuntimeID
	}
	_, err := tx.Exec(ctx, `UPDATE inbox_questions SET asked_run_id = (`+active+` AND status IN `+activeRunStatuses+`) WHERE message_id = $1`, question, asker)
	return err
}

// The queries of AgentActivities. Lists run them every few seconds for every open console: each reads only an index
// over what is open or active now, or one small row per Agent; never run records, messages of the conversation or the
// documents of tasks (activityTasks remembers what it needs of those).
const (
	activityApprovals = `SELECT agent_id, created_at, kind, title, coalesce(substr(detail, 1, 4096), ''), coalesce(run_id, task_turn_id), task_id, node_run_id
		FROM permission_requests WHERE state = 'pending' AND agent_id IN (SELECT value FROM json_each($1)) ORDER BY created_at, id`
	// An approval's own Inbox message is left out: the approval itself is there.
	activityQuestions = `SELECT m.from_agent_id, m.created_at, substr(m.text, 1, 2000), q.asked_run_id, tq.task_id, tq.node_run_id
		FROM inbox_questions q CROSS JOIN inbox_messages m ON m.id = q.message_id LEFT JOIN task_questions tq ON tq.question_message_id = q.message_id
		WHERE q.state = 'open' AND q.expires_at > now() AND m.from_kind = 'agent' AND m.to_kind = 'console'
			AND m.from_agent_id IN (SELECT value FROM json_each($1))
			AND NOT EXISTS (SELECT 1 FROM permission_requests p WHERE p.question_message_id = q.message_id)
		ORDER BY m.created_at, m.id`
	activityRuns = `SELECT agent_id, id, coalesce(started_at, queued_at) FROM runs
		WHERE status IN ` + activeRunStatuses + ` AND agent_id IN (SELECT value FROM json_each($1))`
	activityTurns = `SELECT i.agent_id, t.id, coalesce(t.started_at, t.queued_at) AS at, t.task_id, coalesce(t.node_run_id, t.inbox_scope_node_id)
		FROM task_turns t CROSS JOIN task_instances i ON i.id = t.runtime_id
		WHERE t.status IN ` + activeRunStatuses + ` AND i.agent_id IN (SELECT value FROM json_each($1)) ORDER BY at, t.id`
	activityReplies = `SELECT agent_id, run_id, state, ended_at, coalesce(text, ''), reply_seq > seen_seq FROM agent_activity
		WHERE run_id IS NOT NULL AND agent_id IN (SELECT value FROM json_each($1))`
)

// AgentActivities says what each of the Agents does now or did last (AgentActivity in api/openapi.yaml): what waits for
// the person, the one asked first; its conversation at work; a task's step at work; how the last reply ended; or none.
func (s *Store) AgentActivities(ctx context.Context, agents []uuid.UUID) (map[uuid.UUID]agentactivity.Activity, error) {
	out := make(map[uuid.UUID]agentactivity.Activity, len(agents))
	if len(agents) == 0 {
		return out, nil
	}
	// set keeps what comes first: the queries go from what matters most to what matters least.
	set := func(agent uuid.UUID, a agentactivity.Activity) {
		if _, ok := out[agent]; !ok {
			out[agent] = a
		}
	}
	err := s.Pool.ReadTx(ctx, func(tx *db.Tx) error {
		each := func(sql string, row func(db.CollectableRow) error) error {
			rows, err := tx.Query(ctx, sql, agents)
			if err != nil {
				return err
			}
			defer rows.Close()
			for rows.Next() {
				if err := row(rows); err != nil {
					return err
				}
			}
			return rows.Err()
		}
		type found struct {
			agent      uuid.UUID
			activity   agentactivity.Activity
			task, node *uuid.UUID
		}
		var waiting, working []found
		if err := each(activityApprovals, func(row db.CollectableRow) error {
			var f found
			var kind, title, detail string
			if err := row.Scan(&f.agent, &f.activity.At, &kind, &title, &detail, &f.activity.RunID, &f.task, &f.node); err != nil {
				return err
			}
			f.activity.State, f.activity.Kind = agentactivity.StateWaiting, agentactivity.KindApproval
			f.activity.Text = agentactivity.ApprovalLine(kind, title, detail)
			waiting = append(waiting, f)
			return nil
		}); err != nil {
			return err
		}
		if err := each(activityQuestions, func(row db.CollectableRow) error {
			var f found
			var text string
			if err := row.Scan(&f.agent, &f.activity.At, &text, &f.activity.RunID, &f.task, &f.node); err != nil {
				return err
			}
			f.activity.State, f.activity.Kind, f.activity.Text = agentactivity.StateWaiting, agentactivity.KindQuestion, agentactivity.ReplyLine(text)
			waiting = append(waiting, f)
			return nil
		}); err != nil {
			return err
		}
		slices.SortStableFunc(waiting, func(a, b found) int { return a.activity.At.Compare(*b.activity.At) })
		busy := func(f found) {
			f.activity.State = agentactivity.StateBusy
			f.activity.Kind, f.activity.Text = s.Work.Now(*f.activity.RunID)
			working = append(working, f)
		}
		if err := each(activityRuns, func(row db.CollectableRow) error {
			var f found
			err := row.Scan(&f.agent, &f.activity.RunID, &f.activity.At)
			if err == nil {
				busy(f)
			}
			return err
		}); err != nil {
			return err
		}
		if err := each(activityTurns, func(row db.CollectableRow) error {
			var f found
			err := row.Scan(&f.agent, &f.activity.RunID, &f.activity.At, &f.task, &f.node)
			if err == nil {
				busy(f)
			}
			return err
		}); err != nil {
			return err
		}
		for _, f := range slices.Concat(waiting, working) {
			if _, ok := out[f.agent]; ok {
				continue
			}
			if f.task != nil {
				task, err := s.activityTasks.of(ctx, tx, *f.task, f.node, f.activity.RunID)
				if err != nil {
					return err
				}
				f.activity.Task = &task
			}
			set(f.agent, f.activity)
		}
		return each(activityReplies, func(row db.CollectableRow) error {
			var agent uuid.UUID
			var a agentactivity.Activity
			var text string
			if err := row.Scan(&agent, &a.RunID, &a.State, &a.At, &text, &a.Unseen); err != nil {
				return err
			}
			if a.State == agentactivity.StateFailed {
				a.Text = agentactivity.PlainLine(text)
			} else {
				a.Text = agentactivity.ReplyLine(text)
			}
			set(agent, a)
			return nil
		})
	})
	if err != nil {
		return nil, err
	}
	for _, id := range agents {
		set(id, agentactivity.Activity{State: agentactivity.StateNone})
	}
	return out, nil
}

// activityTasks remembers the number and titles of the tasks and steps shown as an activity, which never change, so a
// task's document is read once and not at every read of a list.
type activityTasks struct {
	mu    sync.Mutex
	known map[[2]uuid.UUID]agentactivity.Task
}

// activityTasksKept is how many are remembered before starting over.
const activityTasksKept = 1000

// of is the task and the step of one of its nodes; for a turn outside every step (no node), the step the task was at when
// the turn was first seen.
func (c *activityTasks) of(ctx context.Context, tx *db.Tx, task uuid.UUID, node, run *uuid.UUID) (agentactivity.Task, error) {
	key := [2]uuid.UUID{task}
	if node != nil {
		key[1] = *node
	} else if run != nil {
		key[1] = *run
	}
	c.mu.Lock()
	known, ok := c.known[key]
	c.mu.Unlock()
	if ok {
		return known, nil
	}
	var raw []byte
	if err := tx.QueryRow(ctx, `SELECT document FROM task_records WHERE id = $1`, task).Scan(&raw); err != nil {
		return agentactivity.Task{}, notFoundIfNoRows(err, "Task")
	}
	var r taskmodel.Record
	if err := decodeTaskJSON(raw, &r); err != nil {
		return agentactivity.Task{}, err
	}
	out := agentactivity.Task{ID: task, Number: r.View.Task.Number, Title: r.View.Task.Title}
	var at *taskmodel.NodeRun
	if node != nil {
		at = r.Node(*node)
	} else if active := r.Active(); len(active) > 0 {
		at = active[0]
	}
	if at != nil {
		out.StepTitle = at.StepID
		if step, ok := r.View.Workflow.Step(at.StepID); ok {
			out.StepTitle = step.Title
		}
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.known == nil || len(c.known) >= activityTasksKept {
		c.known = map[[2]uuid.UUID]agentactivity.Task{}
	}
	c.known[key] = out
	return out, nil
}
