package store

import (
	"context"
	"errors"

	"github.com/google/uuid"

	"loop-now/internal/server/db"
)

// MessageDrawing returns the drawing that was shown when the message was sent, and the one shown with the last message
// before it that the Agent got in the same conversation (nil: none).
func (s *Store) MessageDrawing(ctx context.Context, message uuid.UUID) (shown, before *uuid.UUID, err error) {
	err = s.Pool.QueryRow(ctx, `SELECT m.shown_drawing_id, (SELECT b.shown_drawing_id FROM conversation_messages b
			WHERE b.agent_id = m.agent_id AND b.session_epoch = m.session_epoch AND b.seq < m.seq AND b.shown_drawing_seen = 1
			ORDER BY b.seq DESC LIMIT 1)
		FROM conversation_messages m WHERE m.id = $1`, message).Scan(&shown, &before)
	return shown, before, err
}

// SawMessageDrawing notes that the Agent got the message in a turn that said which drawing is shown, or had no need to.
func (s *Store) SawMessageDrawing(ctx context.Context, message uuid.UUID) error {
	_, err := s.Pool.Exec(ctx, `UPDATE conversation_messages SET shown_drawing_seen = 1 WHERE id = $1`, message)
	return err
}

// lastNodeMessage picks the newest of a step's messages that was sent on its conversation page (an answer on the Inbox page
// does not know what is shown there).
const lastNodeMessage = ` AND b.root_message_id = b.message_id ORDER BY i.created_at DESC, i.id DESC LIMIT 1`

// TurnDrawing is MessageDrawing for a turn of a task's step: the drawing shown with the newest message the turn is about.
func (s *Store) TurnDrawing(ctx context.Context, t TaskTurn) (shown, before *uuid.UUID, err error) {
	if t.Origin != "inbox_reminder" {
		return nil, nil, nil
	}
	err = s.Pool.QueryRow(ctx, `SELECT b.shown_drawing_id FROM task_node_inbox_messages b JOIN inbox_messages i ON i.id = b.message_id
		WHERE b.reminder_run_id = $1 AND b.not_executed_at IS NULL`+lastNodeMessage, t.ID).Scan(&shown)
	if errors.Is(err, db.ErrNoRows) {
		return nil, nil, nil
	}
	if err != nil {
		return nil, nil, err
	}
	err = s.Pool.QueryRow(ctx, `SELECT b.shown_drawing_id FROM task_node_inbox_messages b JOIN inbox_messages i ON i.id = b.message_id
		WHERE b.runtime_id = $1 AND b.node_run_id IS $2 AND b.shown_drawing_seen = 1`+lastNodeMessage, t.RuntimeID, t.NodeRunID).Scan(&before)
	if errors.Is(err, db.ErrNoRows) {
		err = nil
	}
	return shown, before, err
}

// SawTurnDrawing is SawMessageDrawing for the messages of a turn of a task's step.
func (s *Store) SawTurnDrawing(ctx context.Context, turn uuid.UUID) error {
	_, err := s.Pool.Exec(ctx, `UPDATE task_node_inbox_messages SET shown_drawing_seen = 1 WHERE reminder_run_id = $1`, turn)
	return err
}

// ShownDrawing is the drawing shown beside the conversation of an instance (the Agent itself for its chat, the task
// instance for a task step), as far as Loop Now knows: the one sent with the last message the Agent got; nil when none was.
func (s *Store) ShownDrawing(ctx context.Context, agent, instance uuid.UUID) (*uuid.UUID, error) {
	var shown *uuid.UUID
	var err error
	if instance == agent {
		err = s.Pool.QueryRow(ctx, `SELECT m.shown_drawing_id FROM conversation_messages m JOIN runs r ON r.id = m.run_id
			WHERE m.agent_id = $1 AND m.role = 'user' AND r.origin = 'console' AND r.started_at IS NOT NULL ORDER BY m.seq DESC LIMIT 1`, agent).Scan(&shown)
	} else {
		err = s.Pool.QueryRow(ctx, `SELECT b.shown_drawing_id FROM task_node_inbox_messages b JOIN inbox_messages i ON i.id = b.message_id
			JOIN task_turns t ON t.id = b.reminder_run_id
			WHERE b.runtime_id = $1 AND t.started_at IS NOT NULL`+lastNodeMessage, instance).Scan(&shown)
	}
	if errors.Is(err, db.ErrNoRows) {
		return nil, nil
	}
	return shown, err
}

// DrawingSeen returns the revision of a drawing after an Agent's last change of it; 0 when it never changed it.
func (s *Store) DrawingSeen(ctx context.Context, drawing, agent uuid.UUID) (int64, error) {
	var revision int64
	err := s.Pool.QueryRow(ctx, `SELECT revision FROM drawing_agents WHERE drawing_id = $1 AND agent_id = $2`, drawing, agent).Scan(&revision)
	if errors.Is(err, db.ErrNoRows) {
		return 0, nil
	}
	return revision, err
}

// SetDrawingSeen keeps that revision.
func (s *Store) SetDrawingSeen(ctx context.Context, drawing, agent uuid.UUID, revision int64) error {
	_, err := s.Pool.Exec(ctx, `INSERT INTO drawing_agents (drawing_id, agent_id, revision) VALUES ($1, $2, $3)
		ON CONFLICT (drawing_id, agent_id) DO UPDATE SET revision = max(revision, excluded.revision)`, drawing, agent, revision)
	return err
}
