package store

import "context"

// WorkInProgress is the work a restart of the server would cut off now (GET /work-in-progress).
type WorkInProgress struct {
	// Agents replying in their own conversation, or running a background task one of their replies started.
	Agents int `json:"agents"`
	// TaskSteps of tasks not ended, replying or running a background task one of their turns started.
	TaskSteps int `json:"taskSteps"`
}

// WorkInProgress counts what a restart would interrupt. Queued messages and turns, sleeps and idle steps are left out:
// they carry on after a restart.
func (s *Store) WorkInProgress(ctx context.Context) (WorkInProgress, error) {
	var w WorkInProgress
	err := s.Pool.QueryRow(ctx, `SELECT
		(SELECT count(*) FROM agents a WHERE a.deleted_at IS NULL AND (
			EXISTS (SELECT 1 FROM runs r WHERE r.agent_id = a.id AND r.status IN `+activeRunStatuses+`)
			OR EXISTS (SELECT 1 FROM background_tasks b JOIN runs r ON r.id = b.run_id WHERE r.agent_id = a.id AND b.status = 'running'))),
		(SELECT count(DISTINCT coalesce(t.node_run_id, t.id)) FROM task_turns t JOIN task_records k ON k.id = t.task_id
			WHERE k.ended_at IS NULL AND (t.status IN ('starting', 'running', 'aborting')
				OR EXISTS (SELECT 1 FROM background_tasks b WHERE b.task_turn_id = t.id AND b.status = 'running')))`).Scan(&w.Agents, &w.TaskSteps)
	return w, err
}
