package conversation

import (
	"context"
	"encoding/json"
	"github.com/google/uuid"
	"loop-now/internal/server/sleepmodel"
	"time"
)

// recentSleepEnd is the margin before the start of the previous pass from which the sleep scheduler still kicks the
// owners of ended sleeps, so an owner's status is pushed after the sleep ended, however long the passes take.
const recentSleepEnd = 10 * time.Second

// StartSleepMaintenance starts only after normal and task restart recovery.
func (s *Service) StartSleepMaintenance(interval time.Duration, batch int, kickTask func(uuid.UUID)) {
	if interval <= 0 {
		interval = time.Second
	}
	if batch <= 0 {
		batch = 100
	}
	s.wg.Go(func() {
		tick := time.NewTicker(interval)
		defer tick.Stop()
		// The zero time makes the first pass after a start kick the owners of every sleep once.
		var since time.Time
		for {
			since = s.sleepPass(since, batch, kickTask)
			select {
			case <-s.ctx.Done():
				return
			case <-tick.C:
			}
		}
	})
}

// sleepPass wakes or cancels the due sleeps, then kicks the owners of live sleeps, of sleeps whose wake run is still
// queued and of sleeps that ended at or after since. It returns the since of the next pass: recentSleepEnd before this
// pass started, so a sleep that ends during a slow pass or between passes is kicked by the next one. When the owners
// cannot be read it returns since unchanged, so the next pass covers this one too.
func (s *Service) sleepPass(since time.Time, batch int, kickTask func(uuid.UUID)) time.Time {
	start := time.Now()
	if err := s.st.ReconcileSleeps(s.ctx, batch); err != nil {
		s.log.Warn("sleep reconciliation failed", "code", "sleep_reconcile_failed")
	}
	owners, err := s.st.SleepOwnersToKick(s.ctx, since)
	if err != nil {
		return since
	}
	for _, o := range owners {
		if o.TaskID == nil {
			s.EmitAgentStatus(o.AgentID)
			s.kick(s.ctx, o.AgentID)
		} else if kickTask != nil {
			kickTask(*o.TaskID)
		}
	}
	return start.Add(-recentSleepEnd)
}
func (s *Service) emitSleep(ctx context.Context, agent uuid.UUID) {
	var raw []byte
	// Read the latest state and its revision together, including a terminal reference.
	err := s.st.Pool.QueryRow(ctx, `SELECT json_object('scopeKind',z.scope_kind,'agentId',z.agent_id,'taskId',z.task_id,'runtimeId',z.runtime_id,'nodeRunId',z.node_run_id,'sleepRevision',a.sleep_revision,'sleep',NULL,'endedSleepId',CASE WHEN z.state IN ('woken','cancelled') THEN z.id ELSE NULL END) FROM agent_sessions a JOIN agent_sleeps z ON z.id=(SELECT id FROM agent_sleeps WHERE agent_id=a.agent_id AND task_id IS NULL ORDER BY revision DESC LIMIT 1) WHERE a.agent_id=$1`, agent).Scan(&raw)
	if err != nil {
		return
	}
	var event sleepmodel.Updated
	if json.Unmarshal(raw, &event) != nil {
		return
	}
	if old, ok := s.sleepRevisions.Load(agent); ok && old.(int64) >= event.SleepRevision {
		return
	}
	rec, revision, err := s.st.ActiveSleepProjection(ctx, agent, uuid.Nil)
	if err != nil || revision != event.SleepRevision {
		return
	}
	event.Sleep = rec
	if s.emit(ctx, agent, "sleep.updated", event) {
		s.sleepRevisions.Store(agent, event.SleepRevision)
	}
}
