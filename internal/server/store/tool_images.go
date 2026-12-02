package store

import (
	"context"
	"time"

	"github.com/google/uuid"

	"loop-now/internal/server/db"
)

// ToolImage is an image Loop Now kept of a tool call (a browser screenshot), with the run or task turn it belongs to.
type ToolImage struct {
	ID            uuid.UUID
	RunOrTurn     uuid.UUID
	ToolCallID    string
	MimeType      string
	Width, Height *int
	BlobSHA       string
	CreatedAt     time.Time
}

// MaxToolImage is the largest image kept of a tool call.
const MaxToolImage = 8 << 20

// SaveToolImage keeps an image of a tool call of a run, or of a task turn (whichever runOrTurn is).
func (s *Store) SaveToolImage(ctx context.Context, runOrTurn uuid.UUID, toolCallID, mimeType string, width, height int, data []byte) (ToolImage, error) {
	img := ToolImage{ID: uuid.Must(uuid.NewV7()), RunOrTurn: runOrTurn, ToolCallID: toolCallID, MimeType: mimeType}
	if width > 0 && height > 0 {
		img.Width, img.Height = &width, &height
	}
	err := s.inTx(ctx, func(tx *db.Tx) error {
		var turn bool
		if err := tx.QueryRow(ctx, `SELECT EXISTS(SELECT 1 FROM task_turns WHERE id = $1)`, runOrTurn).Scan(&turn); err != nil {
			return err
		}
		sha, err := putBlob(ctx, tx, data)
		if err != nil {
			return err
		}
		img.BlobSHA = sha
		var run, taskTurn *uuid.UUID
		if turn {
			taskTurn = &runOrTurn
		} else {
			run = &runOrTurn
		}
		return tx.QueryRow(ctx, `INSERT INTO tool_images (id, run_id, task_turn_id, tool_call_id, blob_sha256, mime_type, width, height)
			VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING created_at`, img.ID, run, taskTurn, toolCallID, sha, mimeType, img.Width, img.Height).Scan(&img.CreatedAt)
	})
	return img, err
}

const toolImageColumns = `id, coalesce(run_id, task_turn_id), tool_call_id, mime_type, width, height, blob_sha256, created_at`

func scanToolImage(row db.Scanner) (ToolImage, error) {
	var i ToolImage
	err := row.Scan(&i.ID, &i.RunOrTurn, &i.ToolCallID, &i.MimeType, &i.Width, &i.Height, &i.BlobSHA, &i.CreatedAt)
	return i, err
}

// RunToolImages are the images kept of a run's or a task turn's tool calls, oldest first.
func (s *Store) RunToolImages(ctx context.Context, runOrTurn uuid.UUID) ([]ToolImage, error) {
	rows, err := s.Pool.Query(ctx, `SELECT `+toolImageColumns+` FROM tool_images WHERE run_id = $1 OR task_turn_id = $1 ORDER BY created_at, id`, runOrTurn)
	if err != nil {
		return nil, err
	}
	out, err := db.CollectRows(rows, func(row db.CollectableRow) (ToolImage, error) { return scanToolImage(row) })
	if out == nil {
		out = []ToolImage{}
	}
	return out, err
}

// ToolImageData returns an image and its bytes; NotFound when there is none.
func (s *Store) ToolImageData(ctx context.Context, id uuid.UUID) (ToolImage, []byte, error) {
	img, err := scanToolImage(s.Pool.QueryRow(ctx, `SELECT `+toolImageColumns+` FROM tool_images WHERE id = $1`, id))
	if err != nil {
		return img, nil, notFoundIfNoRows(err, "Image")
	}
	data, err := s.ReadBlob(ctx, img.BlobSHA)
	return img, data, err
}
