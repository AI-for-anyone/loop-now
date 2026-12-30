package store

import (
	"context"
	"errors"

	"github.com/google/uuid"

	"loop-now/internal/server/db"
)

// AgentAvatar is the avatar chosen for an Agent: a little monster of the console (Kind and Color), or a picture (its
// blob and type). With neither the Agent has its own monster, the one its id gives.
type AgentAvatar struct {
	AgentID       uuid.UUID
	Kind, Color   string
	BlobSHA, Mime string
}

const agentAvatarColumns = `agent_id, coalesce(face_kind, ''), coalesce(face_color, ''), coalesce(blob_sha256, ''), coalesce(mime_type, '')`

func scanAgentAvatar(row db.Scanner) (AgentAvatar, error) {
	var a AgentAvatar
	err := row.Scan(&a.AgentID, &a.Kind, &a.Color, &a.BlobSHA, &a.Mime)
	return a, err
}

// AgentAvatars are the chosen avatars of all Agents, deleted ones too.
func (s *Store) AgentAvatars(ctx context.Context) ([]AgentAvatar, error) {
	rows, err := s.Pool.Query(ctx, `SELECT `+agentAvatarColumns+` FROM agent_avatars ORDER BY agent_id`)
	if err != nil {
		return nil, err
	}
	return db.CollectRows(rows, func(row db.CollectableRow) (AgentAvatar, error) { return scanAgentAvatar(row) })
}

// AgentAvatarPicture returns the picture that is an Agent's avatar and its bytes; not found when it has none.
func (s *Store) AgentAvatarPicture(ctx context.Context, agent uuid.UUID) (AgentAvatar, []byte, error) {
	a := AgentAvatar{AgentID: agent}
	var data []byte
	err := s.Pool.QueryRow(ctx, `SELECT a.blob_sha256, a.mime_type, b.data FROM agent_avatars a JOIN blobs b ON b.sha256 = a.blob_sha256 WHERE a.agent_id = $1`, agent).
		Scan(&a.BlobSHA, &a.Mime, &data)
	return a, data, notFoundIfNoRows(err, "Avatar picture")
}

// SetAgentFace gives an Agent a monster, or with an empty kind its own again; a picture it had is dropped.
func (s *Store) SetAgentFace(ctx context.Context, agent uuid.UUID, kind, color string) (AgentAvatar, error) {
	a := AgentAvatar{AgentID: agent, Kind: kind, Color: color}
	return a, s.setAgentAvatar(ctx, &a, nil)
}

// SetAgentPicture makes a picture an Agent's avatar in place of what it had. The caller has checked the picture.
func (s *Store) SetAgentPicture(ctx context.Context, agent uuid.UUID, mime string, data []byte) (AgentAvatar, error) {
	a := AgentAvatar{AgentID: agent, Mime: mime}
	return a, s.setAgentAvatar(ctx, &a, data)
}

// setAgentAvatar writes the avatar, with the picture when there is one, and deletes the picture before it unless
// something else has the same content. The Agent's own row is left as it is.
func (s *Store) setAgentAvatar(ctx context.Context, a *AgentAvatar, picture []byte) error {
	return s.inTx(ctx, func(tx *db.Tx) error {
		if _, err := lockAgent(ctx, tx, a.AgentID); err != nil {
			return err
		}
		var before string
		err := tx.QueryRow(ctx, `SELECT coalesce(blob_sha256, '') FROM agent_avatars WHERE agent_id = $1`, a.AgentID).Scan(&before)
		if err != nil && !errors.Is(err, db.ErrNoRows) {
			return err
		}
		if picture != nil {
			if a.BlobSHA, err = putBlob(ctx, tx, picture); err != nil {
				return err
			}
		}
		if a.Kind == "" && a.BlobSHA == "" {
			_, err = tx.Exec(ctx, `DELETE FROM agent_avatars WHERE agent_id = $1`, a.AgentID)
		} else {
			_, err = tx.Exec(ctx, `INSERT INTO agent_avatars (agent_id, face_kind, face_color, blob_sha256, mime_type)
				VALUES ($1, nullif($2, ''), nullif($3, ''), nullif($4, ''), nullif($5, ''))
				ON CONFLICT (agent_id) DO UPDATE SET face_kind = excluded.face_kind, face_color = excluded.face_color,
					blob_sha256 = excluded.blob_sha256, mime_type = excluded.mime_type`, a.AgentID, a.Kind, a.Color, a.BlobSHA, a.Mime)
		}
		if err != nil || before == "" || before == a.BlobSHA {
			return err
		}
		return dropBlobIfUnusedTx(ctx, tx, before)
	})
}
