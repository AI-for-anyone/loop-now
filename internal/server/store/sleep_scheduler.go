package store

import (
	"context"
	"errors"
	"github.com/google/uuid"
	"loop-now/internal/server/taskmodel"
	"sync"
	"time"

	"loop-now/internal/server/db"
)

// The cursor is process-local enumeration progress, never persisted sleep state.
// A fixed high-water ID bounds each round, so new arrivals cannot indefinitely
// postpone retrying owners earlier in the round. IDs never change with wakeAt.
type sleepScanProgress struct {
	mu             sync.Mutex
	after, through uuid.UUID
}

const sleepCandidatePredicate = `(state='requested' AND NOT EXISTS(SELECT 1 FROM runs WHERE id=agent_sleeps.source_run_id AND status IN ('starting','running','aborting')) AND NOT EXISTS(SELECT 1 FROM task_turns WHERE id=agent_sleeps.source_run_id AND status IN ('starting','running','aborting'))) OR (state='sleeping' AND wake_at<=now())`

// sleepCandidates returns at most batch rows, including at a round boundary.
// Selection takes no row locks; owner transactions still recheck eligibility.
func (s *Store) sleepCandidates(ctx context.Context, batch int) ([]Sleep, error) {
	for pass := 0; pass < 2; pass++ {
		if s.sleepScan.through == uuid.Nil {
			e := s.Pool.QueryRow(ctx, `SELECT id FROM agent_sleeps WHERE `+sleepCandidatePredicate+` ORDER BY id DESC LIMIT 1`).Scan(&s.sleepScan.through)
			if errors.Is(e, db.ErrNoRows) {
				return nil, nil
			}
			if e != nil {
				return nil, e
			}
		}
		rows, e := s.Pool.Query(ctx, `SELECT `+sleepColumns+` FROM agent_sleeps WHERE (`+sleepCandidatePredicate+`) AND id>$2 AND id<=$3 ORDER BY id LIMIT $1`, batch, s.sleepScan.after, s.sleepScan.through)
		if e != nil {
			return nil, e
		}
		records, e := db.CollectRows(rows, func(row db.CollectableRow) (Sleep, error) { return scanSleep(row) })
		if e != nil {
			return nil, e
		}
		if len(records) > 0 {
			return records, nil
		}
		s.sleepScan.after, s.sleepScan.through = uuid.Nil, uuid.Nil
	}
	return nil, nil
}

// ReconcileSleeps enumerates without a sleep lock, then rechecks each owner in
// the same lock order as messages. Failed attempts advance enumeration too.
func (s *Store) ReconcileSleeps(ctx context.Context, batch int) error {
	// Serialize only scheduler calls, not message/owner transactions. No other
	// Store path acquires this mutex, so it does not add a reverse owner lock.
	s.sleepScan.mu.Lock()
	defer s.sleepScan.mu.Unlock()
	records, e := s.sleepCandidates(ctx, batch)
	if e != nil {
		return e
	}
	var errs []error
	for _, candidate := range records {
		plan := InboxLockPlan{Parties: []Party{{Kind: "agent", ID: candidate.AgentID}}}
		if candidate.TaskID != nil {
			plan.Parties[0].RuntimeID = *candidate.RuntimeID
		}
		e = s.InboxTransaction(ctx, plan, func(scope *InboxTransaction) error {
			r, err := scanSleep(scope.Tx.QueryRow(ctx, `SELECT `+sleepColumns+` FROM agent_sleeps WHERE id=$1`, candidate.ID))
			if err != nil {
				return err
			}
			if r.State != "sleeping" && r.State != "requested" {
				return nil
			}
			var m *TaskMutation
			if r.TaskID != nil {
				m = scope.Tasks[*r.TaskID]
			}
			if m != nil && r.RuntimeID != nil {
				if fenced, e := s.TaskLarkRuntimeFencedTx(ctx, m, *r.RuntimeID); e != nil || fenced {
					return e
				}
			}
			strict := false
			var active bool
			var valid bool
			if m == nil {
				if err = scope.Tx.QueryRow(ctx, `SELECT epoch=$2 AND (state='active' AND session_file IS NOT NULL OR handoff IS NOT NULL) FROM agent_sessions WHERE agent_id=$1`, r.AgentID, r.Epoch).Scan(&valid); err != nil {
					return err
				}
				if err = scope.Tx.QueryRow(ctx, `SELECT EXISTS(SELECT 1 FROM runs WHERE agent_id=$1 AND status IN ('starting','running','aborting'))`, r.AgentID).Scan(&active); err != nil {
					return err
				}
			} else {
				if m.Record.Ended() {
					return s.cancelSleepTx(ctx, scope.Tx, m, &r, "task_ended")
				}
				if err = scope.Tx.QueryRow(ctx, `SELECT prepared AND NOT retired AND session_state='active' AND session_file IS NOT NULL FROM task_instances WHERE id=$1`, r.RuntimeID).Scan(&valid); err != nil {
					return err
				}
				var strictValid bool
				strict, strictValid, err = s.TaskConsoleSleepValidTx(ctx, scope.Tx, m, r)
				if err != nil {
					return err
				}
				if strict && !strictValid {
					return s.cancelSleepTx(ctx, scope.Tx, m, &r, "node_changed")
				}
				if err = s.ExpireTaskConsoleTurnsTx(ctx, m, valueUUID(r.RuntimeID)); err != nil {
					return err
				}
				n := sleepNode(m, r)
				if r.Mode == "task_node" && (n == nil || n.Status == "blocked" || n.Output != nil) {
					return s.cancelSleepTx(ctx, scope.Tx, m, &r, "node_changed")
				}
				if err = scope.Tx.QueryRow(ctx, `SELECT EXISTS(SELECT 1 FROM task_turns WHERE runtime_id=$1 AND status IN ('starting','running','aborting'))`, r.RuntimeID).Scan(&active); err != nil {
					return err
				}
			}
			if r.State == "requested" {
				if active {
					return nil
				}
				return s.cancelSleepTx(ctx, scope.Tx, m, &r, "interrupted")
			}
			if !valid {
				return s.cancelSleepTx(ctx, scope.Tx, m, &r, "session_reopened")
			}
			if active || r.WakeAt == nil || r.WakeAt.After(time.Now()) {
				return nil
			}
			var work uuid.UUID
			if m == nil {
				err = scope.Tx.QueryRow(ctx, `SELECT id FROM runs WHERE agent_id=$1 AND status='queued' AND origin<>'sleep_wake' ORDER BY priority,queue_seq LIMIT 1`, r.AgentID).Scan(&work)
			} else {
				err = scope.Tx.QueryRow(ctx, `SELECT id FROM task_turns WHERE runtime_id=$1 AND status='queued' AND origin<>'sleep_wake' ORDER BY priority,queue_seq LIMIT 1`, r.RuntimeID).Scan(&work)
			}
			if err == nil {
				return s.WakeSleepForWorkTx(ctx, scope.Tx, m, r.AgentID, valueUUID(r.RuntimeID), work)
			}
			if !errors.Is(err, db.ErrNoRows) {
				return err
			}
			text := "Platform notice: your sleep is due; continue in the original conversation. sleepId=" + r.ID.String()
			if r.Reason != nil {
				text += "; note: " + *r.Reason
			}
			if m == nil {
				_, _, err = s.insertMessageAndRunTx(ctx, scope.Tx, NewRun{AgentID: r.AgentID, RunID: r.TimerRunID, Text: text, Origin: "sleep_wake", WakeSleepID: &r.ID})
			} else {
				node := r.NodeRunID
				// Conversation mode remains unbound even when the original blocked Inbox had a node ID.
				if r.Mode == "task_conversation" && !strict {
					node = nil
				}
				var turn TaskTurn
				turn, err = insertTaskTurn(ctx, scope.Tx, `id,task_id,runtime_id,node_run_id,user_message_id,assistant_message_id,status,origin,priority,text,wake_sleep_id,execution_mode`, `$1,$2,$3,$4,$5,$6,'queued','sleep_wake',1,$7,$8,$9`, r.TimerRunID, r.TaskID, r.RuntimeID, node, uuid.Must(uuid.NewV7()), uuid.Must(uuid.NewV7()), text, r.ID, r.Mode)
				if err == nil {
					err = s.taskLifecycle(ctx, scope.Tx, turn, EventRunQueued, map[string]any{"origin": "sleep_wake"})
				}
				if err == nil {
					_, err = s.InheritTaskConsoleLineageTx(ctx, m, r.SourceRunID, turn)
				}
				if bound := (*taskmodel.NodeRun)(nil); err == nil && node != nil {
					if bound = m.Record.Node(*node); bound != nil {
						bound.RunIDs = append(bound.RunIDs, turn.ID)
					}
					err = m.Emit("message.created", taskMessage(turn, false))
				}
			}
			if err != nil {
				return err
			}
			now := time.Now().UTC()
			why := "deadline"
			r.State = "woken"
			r.EndedAt = &now
			r.EndReason = &why
			r.WakeRunID = &r.TimerRunID
			return s.saveSleepTx(ctx, scope.Tx, m, &r)
		})
		// Advance after every attempted owner, including rollback/failure.
		// Restart may repeat a bounded round; database rechecks and stable timer IDs
		// remain the authority, so resetting this cursor cannot duplicate work.
		s.sleepScan.after = candidate.ID
		if e != nil {
			errs = append(errs, e)
		}
	}
	return errors.Join(errs...)
}
func valueUUID(id *uuid.UUID) uuid.UUID {
	if id == nil {
		return uuid.Nil
	}
	return *id
}

// SleepOwner is an Agent with a sleep, and the task for a task sleep.
type SleepOwner struct {
	AgentID uuid.UUID
	TaskID  *uuid.UUID
}

// SleepOwnersToKick returns the owners the sleep scheduler kicks after a pass: those with a sleep that is requested or
// sleeping, a sleep whose wake run is still queued, or a sleep that ended at or after since (so the owner's status is
// pushed once more). A sleep that ended earlier leaves nothing to start; kicking the owners of every sleep ever made
// the server's CPU grow with each task and Agent that had slept.
func (s *Store) SleepOwnersToKick(ctx context.Context, since time.Time) ([]SleepOwner, error) {
	rows, err := s.Pool.Query(ctx, `SELECT DISTINCT agent_id,task_id FROM agent_sleeps WHERE state IN ('requested','sleeping') OR ended_at>=$1 OR EXISTS(SELECT 1 FROM runs WHERE id=agent_sleeps.wake_run_id AND status='queued') OR EXISTS(SELECT 1 FROM task_turns WHERE id=agent_sleeps.wake_run_id AND status='queued')`, since)
	if err != nil {
		return nil, err
	}
	return db.CollectRows(rows, func(r db.CollectableRow) (SleepOwner, error) {
		var o SleepOwner
		err := r.Scan(&o.AgentID, &o.TaskID)
		return o, err
	})
}
