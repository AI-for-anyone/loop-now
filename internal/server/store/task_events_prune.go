package store

import (
	"context"
	"time"
)

// TaskEventKeep is how long task events are kept. Task events only feed the live task streams: a stream starts from
// the task's snapshot and reads the events after it, and a reader that comes back resumes after the last event it saw.
// Nothing reads older events, so after a day they are deleted; a reader that comes back with an older position gets a
// new snapshot instead (FirstTaskEvent).
const TaskEventKeep = 24 * time.Hour

// PruneTaskEventsOptions bounds one pruning pass so it never holds the single write connection for long.
type PruneTaskEventsOptions struct {
	// Batch is the number of rows the first delete transaction removes, default 100; each next one doubles it when a
	// transaction took under a quarter of MaxTx and halves it when it took longer than MaxTx (1 to 2000).
	Batch int
	// MaxTx is how long one delete transaction should take, default 100 ms. Old events can be megabytes each, so the
	// batch follows the time it takes, not a fixed count.
	MaxTx time.Duration
	// Pause is the wait between two transactions, default 20 ms, so other writers get the connection.
	Pause time.Duration
}

// PruneTaskEvents deletes the task events created before before, oldest first, in short transactions (see
// PruneTaskEventsOptions), and returns how many it deleted. Positions only grow with creation time, so each
// transaction looks only at the oldest rows left and the pass stops at the first one that is new enough; it does not
// read the rest of the table. It stops early, without an error, when ctx ends.
func (s *Store) PruneTaskEvents(ctx context.Context, before time.Time, o PruneTaskEventsOptions) (int64, error) {
	if o.Batch <= 0 {
		o.Batch = 100
	}
	if o.MaxTx <= 0 {
		o.MaxTx = 100 * time.Millisecond
	}
	if o.Pause <= 0 {
		o.Pause = 20 * time.Millisecond
	}
	batch := min(o.Batch, 2000)
	var total int64
	for ctx.Err() == nil {
		began := time.Now()
		tag, err := s.Pool.Exec(ctx, `DELETE FROM task_events WHERE id IN (SELECT id FROM (SELECT id,created_at FROM task_events ORDER BY id LIMIT $2) WHERE created_at < $1)`, before, batch)
		if err != nil {
			if ctx.Err() != nil {
				return total, nil
			}
			return total, err
		}
		total += tag.RowsAffected()
		if tag.RowsAffected() < int64(batch) {
			return total, nil
		}
		switch took := time.Since(began); {
		case took > o.MaxTx:
			batch = max(1, batch/2)
		case took < o.MaxTx/4:
			batch = min(2000, batch*2)
		}
		select {
		case <-ctx.Done():
		case <-time.After(o.Pause):
		}
	}
	return total, nil
}

// FirstTaskEvent returns the position of the oldest task event kept, 0 when there is none. A reader whose position is
// before it, by more than one, may have missed events that were pruned and must start from a snapshot again.
func (s *Store) FirstTaskEvent(ctx context.Context) (int64, error) {
	var first int64
	err := s.Pool.QueryRow(ctx, `SELECT coalesce(min(id),0) FROM task_events`).Scan(&first)
	return first, err
}
