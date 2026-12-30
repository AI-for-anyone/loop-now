package store

import (
	"context"
	"fmt"
	"time"

	"github.com/google/uuid"

	"loop-now/internal/server/db"
)

// purgeDeletedAgentDataTx removes a regular Agent's private data. Its identity is still needed by tasks, Inbox and usage.
func purgeDeletedAgentDataTx(ctx context.Context, tx *db.Tx, agentID uuid.UUID) error {
	// Deleting a run cascades to its usage records. Keep the measurements, including their Agent and model.
	if _, err := tx.Exec(ctx, `UPDATE usage_records SET run_id = NULL WHERE agent_id = $1 AND run_id IS NOT NULL`, agentID); err != nil {
		return err
	}

	// Collect each candidate once, before removing the references. Other Agents, tasks, templates and the Inbox
	// can still use the same bytes.
	rows, err := tx.Query(ctx, `
		SELECT blob_sha FROM message_images WHERE agent_id = $1 AND inbox_message_id IS NULL AND task_id IS NULL
		UNION SELECT blob_sha256 FROM tool_images WHERE run_id IN (SELECT id FROM runs WHERE agent_id = $1)
		UNION SELECT blob_sha256 FROM agent_folder_files WHERE source_id IN (SELECT id FROM agent_folder_sources WHERE agent_id = $1)
		UNION SELECT blob_sha256 FROM agent_skill_files WHERE agent_skill_id IN (SELECT id FROM agent_skills WHERE agent_id = $1)`, agentID)
	if err != nil {
		return err
	}
	hashes, err := db.CollectRows(rows, db.RowTo[string])
	if err != nil {
		return err
	}

	// Chat images reference messages without a cascade. The attached event database has no cross-database
	// foreign keys, so it also needs explicit cleanup while the run IDs are available.
	for _, stmt := range []string{
		`DELETE FROM message_images WHERE agent_id = $1 AND inbox_message_id IS NULL AND task_id IS NULL`,
		`DELETE FROM ev.run_tool_events WHERE run_id IN (SELECT id FROM runs WHERE agent_id = $1)`,
		`DELETE FROM ev.lifecycle_events WHERE agent_id = $1 AND task_id IS NULL AND inbox_message_id IS NULL`,
		`DELETE FROM agent_activity WHERE agent_id = $1`,
		`DELETE FROM conversation_messages WHERE agent_id = $1`,
		`DELETE FROM runs WHERE agent_id = $1`,
		`DELETE FROM agent_sessions WHERE agent_id = $1`,
		`DELETE FROM agent_folder_git_pulls WHERE agent_id = $1`,
		`DELETE FROM agent_folder_sources WHERE agent_id = $1`,
		`DELETE FROM agent_skills WHERE agent_id = $1`,
	} {
		if _, err := tx.Exec(ctx, stmt, agentID); err != nil {
			return err
		}
	}
	for _, sha := range hashes {
		if err := dropBlobIfUnusedTx(ctx, tx, sha); err != nil {
			return err
		}
	}
	return nil
}

// PurgeDeletedAgentsData catches up on Agents deleted by earlier versions, one write transaction per Agent.
// A completed pass leaves only the identities and shared history, so later passes have no writes to do.
func (s *Store) PurgeDeletedAgentsData(ctx context.Context, pause time.Duration) (int, error) {
	if pause <= 0 {
		pause = 50 * time.Millisecond
	}
	// Use uncorrelated lookups for runs and images: neither has a full index by Agent.
	rows, err := s.Pool.Query(ctx, `SELECT a.id FROM agents a WHERE a.deleted_at IS NOT NULL AND (
		EXISTS (SELECT 1 FROM agent_sessions WHERE agent_id = a.id)
		OR EXISTS (SELECT 1 FROM conversation_messages WHERE agent_id = a.id)
		OR EXISTS (SELECT 1 FROM agent_activity WHERE agent_id = a.id)
		OR EXISTS (SELECT 1 FROM agent_folder_sources WHERE agent_id = a.id)
		OR EXISTS (SELECT 1 FROM agent_folder_git_pulls WHERE agent_id = a.id)
		OR EXISTS (SELECT 1 FROM agent_skills WHERE agent_id = a.id)
		OR EXISTS (SELECT 1 FROM ev.lifecycle_events WHERE agent_id = a.id AND task_id IS NULL AND inbox_message_id IS NULL)
		OR a.id IN (SELECT agent_id FROM runs)
		OR a.id IN (SELECT agent_id FROM message_images WHERE inbox_message_id IS NULL AND task_id IS NULL)
	)`)
	if err != nil {
		return 0, err
	}
	ids, err := db.CollectRows(rows, db.RowTo[uuid.UUID])
	if err != nil {
		return 0, err
	}
	for i, id := range ids {
		if i > 0 {
			select {
			case <-ctx.Done():
				return i, nil
			case <-time.After(pause):
			}
		}
		if err := s.inTx(ctx, func(tx *db.Tx) error {
			return purgeDeletedAgentDataTx(ctx, tx, id)
		}); err != nil {
			return i, fmt.Errorf("purge deleted Agent %s: %w", id, err)
		}
	}
	return len(ids), nil
}
