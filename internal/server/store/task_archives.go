package store

import (
	"bytes"
	"compress/gzip"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"time"

	"github.com/google/uuid"

	"loop-now/internal/server/db"
)

// TaskArchive is what a task's clean-up keeps of one of its instances' sessions (task_archives): the instance, the
// session's state and, for a runtime that keeps its sessions itself, its name and session reference; otherwise the
// session file's content (nil when it was missing).
type TaskArchive struct {
	RuntimeID  uuid.UUID `json:"runtimeId"`
	State      string    `json:"state"`
	Runtime    string    `json:"runtime,omitempty"`
	SessionRef string    `json:"sessionRef,omitempty"`
	// Session is the session file's content; only archives of format 1 carry it in the JSON (base64).
	Session []byte `json:"session,omitempty"`
}

// Archive formats (task_archives.format). Format 1 was the archive as JSON with the session base64 inside: a third
// larger than the session and never compressed. Format 2 is gzip of a JSON line without the session followed by the
// session's bytes as they were; a Claude Code session is JSON lines and shrinks several times.
const (
	taskArchiveJSON = 1
	taskArchiveGzip = 2
)

// EncodeTaskArchive returns the archive in format 2.
func EncodeTaskArchive(a TaskArchive) ([]byte, error) {
	head, err := json.Marshal(struct {
		RuntimeID  uuid.UUID `json:"runtimeId"`
		State      string    `json:"state"`
		Runtime    string    `json:"runtime,omitempty"`
		SessionRef string    `json:"sessionRef,omitempty"`
	}{a.RuntimeID, a.State, a.Runtime, a.SessionRef})
	if err != nil {
		return nil, err
	}
	var buf bytes.Buffer
	zw := gzip.NewWriter(&buf)
	for _, part := range [][]byte{head, {'\n'}, a.Session} {
		if _, err := zw.Write(part); err != nil {
			return nil, err
		}
	}
	if err := zw.Close(); err != nil {
		return nil, err
	}
	return buf.Bytes(), nil
}

// DecodeTaskArchive reads an archive of either format.
func DecodeTaskArchive(data []byte) (TaskArchive, error) {
	var a TaskArchive
	if len(data) < 2 || data[0] != 0x1f || data[1] != 0x8b {
		err := json.Unmarshal(data, &a)
		return a, err
	}
	zr, err := gzip.NewReader(bytes.NewReader(data))
	if err != nil {
		return a, err
	}
	raw, err := io.ReadAll(zr)
	if err != nil {
		return a, err
	}
	head, session, _ := bytes.Cut(raw, []byte{'\n'})
	if err := json.Unmarshal(head, &a); err != nil {
		return a, err
	}
	if len(session) > 0 {
		a.Session = session
	}
	return a, nil
}

// SaveTaskArchive keeps the archive of an instance's session in format 2, unless the instance already has one.
func (s *Store) SaveTaskArchive(ctx context.Context, a TaskArchive) error {
	data, err := EncodeTaskArchive(a)
	if err != nil {
		return err
	}
	return s.inTx(ctx, func(tx *db.Tx) error {
		sha, err := putBlob(ctx, tx, data)
		if err != nil {
			return err
		}
		_, err = tx.Exec(ctx, `INSERT INTO task_archives(runtime_id,blob_sha256,format) VALUES($1,$2,$3) ON CONFLICT DO NOTHING`, a.RuntimeID, sha, taskArchiveGzip)
		return err
	})
}

// TaskArchiveOf reads an instance's archive.
func (s *Store) TaskArchiveOf(ctx context.Context, runtime uuid.UUID) (TaskArchive, error) {
	var data []byte
	err := s.Pool.QueryRow(ctx, `SELECT b.data FROM task_archives a JOIN blobs b ON b.sha256=a.blob_sha256 WHERE a.runtime_id=$1`, runtime).Scan(&data)
	if err != nil {
		return TaskArchive{}, notFoundIfNoRows(err, "Task archive")
	}
	return DecodeTaskArchive(data)
}

// blobUsers are the columns that refer to blobs; one that is missing here loses its blobs.
var blobUsers = [][2]string{
	{"agent_folder_files", "blob_sha256"}, {"agent_skill_files", "blob_sha256"}, {"skill_template_files", "blob_sha256"},
	{"inbox_attachments", "sha256"}, {"task_archives", "blob_sha256"}, {"task_artifacts", "blob_sha256"},
	{"message_images", "blob_sha"}, {"tool_images", "blob_sha256"}, {"agent_avatars", "blob_sha256"},
}

// dropBlobIfUnusedTx deletes a blob nothing refers to any more.
func dropBlobIfUnusedTx(ctx context.Context, tx *db.Tx, sha string) error {
	for _, u := range blobUsers {
		var used bool
		if err := tx.QueryRow(ctx, `SELECT EXISTS(SELECT 1 FROM `+u[0]+` WHERE `+u[1]+`=$1)`, sha).Scan(&used); err != nil {
			return err
		}
		if used {
			return nil
		}
	}
	_, err := tx.Exec(ctx, `DELETE FROM blobs WHERE sha256=$1`, sha)
	return err
}

// CompactTaskArchives rewrites the archives still in format 1 in format 2, oldest first, one archive per write
// transaction with a pause between them, and deletes the old blobs nothing else refers to. It returns how many it
// rewrote and how many bytes smaller they are; it stops early, without an error, when ctx ends. An archive that cannot
// be read as format 1 is left as it was.
func (s *Store) CompactTaskArchives(ctx context.Context, pause time.Duration) (int, int64, error) {
	if pause <= 0 {
		pause = 50 * time.Millisecond
	}
	var done int
	var saved int64
	var after time.Time
	var afterID uuid.UUID
	for ctx.Err() == nil {
		rows, err := s.Pool.Query(ctx, `SELECT runtime_id,blob_sha256,archived_at FROM task_archives WHERE format=$1 AND (archived_at,runtime_id)>($2,$3) ORDER BY archived_at,runtime_id LIMIT 20`, taskArchiveJSON, after, afterID)
		if err != nil {
			return done, saved, err
		}
		type item struct {
			runtime uuid.UUID
			sha     string
			at      time.Time
		}
		items, err := db.CollectRows(rows, func(r db.CollectableRow) (item, error) {
			var it item
			return it, r.Scan(&it.runtime, &it.sha, &it.at)
		})
		if err != nil {
			return done, saved, err
		}
		if len(items) == 0 {
			return done, saved, nil
		}
		for _, it := range items {
			if ctx.Err() != nil {
				return done, saved, nil
			}
			after, afterID = it.at, it.runtime
			var old []byte
			if err := s.Pool.QueryRow(ctx, `SELECT data FROM blobs WHERE sha256=$1`, it.sha).Scan(&old); err != nil {
				return done, saved, err
			}
			a, err := DecodeTaskArchive(old)
			if err != nil {
				continue
			}
			data, err := EncodeTaskArchive(a)
			if err != nil {
				return done, saved, err
			}
			err = s.inTx(ctx, func(tx *db.Tx) error {
				sha, err := putBlob(ctx, tx, data)
				if err != nil {
					return err
				}
				tag, err := tx.Exec(ctx, `UPDATE task_archives SET blob_sha256=$3,format=$4 WHERE runtime_id=$1 AND blob_sha256=$2 AND format=$5`, it.runtime, it.sha, sha, taskArchiveGzip, taskArchiveJSON)
				if err != nil || tag.RowsAffected() == 0 {
					return err
				}
				return dropBlobIfUnusedTx(ctx, tx, it.sha)
			})
			if err != nil {
				if ctx.Err() != nil {
					return done, saved, nil
				}
				return done, saved, fmt.Errorf("compact the archive of %s: %w", it.runtime, err)
			}
			done++
			saved += int64(len(old) - len(data))
			select {
			case <-ctx.Done():
			case <-time.After(pause):
			}
		}
	}
	return done, saved, nil
}
