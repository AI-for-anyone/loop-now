package store

import (
	"context"
	"errors"
	"time"

	"github.com/google/uuid"

	"loop-now/internal/server/db"
)

// Why the file of a drawing cannot be opened (Drawing.Problem).
const (
	DrawingUnreadable = "unreadable"
	DrawingTooLarge   = "too_large"
)

// DrawingBy is who changed a drawing: person, agent (with its id and its name then), file or platform.
type DrawingBy struct {
	Kind      string
	AgentID   *uuid.UUID
	AgentName *string
}

// Drawing is the row of a drawing (see migration 36); the drawing itself is a file.
type Drawing struct {
	ID, ProjectID        uuid.UUID
	File                 string // its name in the folder "drawings", with .excalidraw
	CreatedAt, UpdatedAt time.Time
	By                   DrawingBy
	Revision             int64
	ElementCount         int
	Problem              string // empty: the file can be opened
	FileSize             int64
	FileTime             int64 // nanoseconds since 1970
	Ahead                bool
	KeptRevision         *int64
	KeptPictures         []string
	DeletedAt            *time.Time
	Gone                 bool
	// Worker is who changed it last apart from the platform, as kind and id; empty: nobody yet.
	Worker string
	// Restored is the revision with which it last went back to an old version, 0: never.
	Restored int64
	// Progress: it is the project's progress drawing, of which there is one, a deleted one too. It is set when the
	// drawing is made; EndProgressDrawing takes it back.
	Progress bool
}

const drawingColumns = `d.id, d.project_id, d.file, d.created_at, d.updated_at, d.by_kind, d.by_agent_id, d.by_agent_name, d.revision, d.element_count,
	coalesce(d.problem, ''), d.file_size, d.file_time, d.ahead, d.kept_revision, d.kept_pictures, d.deleted_at, d.gone, d.worker, d.restored, d.progress`

func scanDrawing(row db.Scanner) (Drawing, error) {
	var d Drawing
	err := row.Scan(&d.ID, &d.ProjectID, &d.File, &d.CreatedAt, &d.UpdatedAt, &d.By.Kind, &d.By.AgentID, &d.By.AgentName, &d.Revision, &d.ElementCount,
		&d.Problem, &d.FileSize, &d.FileTime, &d.Ahead, &d.KeptRevision, &d.KeptPictures, &d.DeletedAt, &d.Gone, &d.Worker, &d.Restored, &d.Progress)
	return d, err
}

func (s *Store) queryDrawings(ctx context.Context, query string, args ...any) ([]Drawing, error) {
	rows, err := s.Pool.Query(ctx, `SELECT `+drawingColumns+` FROM drawings d JOIN projects p ON p.id = d.project_id WHERE `+query, args...)
	if err != nil {
		return nil, err
	}
	return db.CollectRows(rows, func(row db.CollectableRow) (Drawing, error) { return scanDrawing(row) })
}

// ListDrawings lists the drawings of a project, or of all projects, last changed first; none of deleted projects.
func (s *Store) ListDrawings(ctx context.Context, projectID *uuid.UUID) ([]Drawing, error) {
	const order = ` ORDER BY d.updated_at DESC, d.id DESC`
	if projectID != nil {
		return s.queryDrawings(ctx, `d.project_id = $1 AND d.deleted_at IS NULL AND p.deleted_at IS NULL`+order, *projectID)
	}
	return s.queryDrawings(ctx, `d.deleted_at IS NULL AND p.deleted_at IS NULL`+order)
}

// DrawingsOfDeletedProject lists the drawings a deleted project had.
func (s *Store) DrawingsOfDeletedProject(ctx context.Context, projectID uuid.UUID) ([]Drawing, error) {
	return s.queryDrawings(ctx, `d.project_id = $1 AND d.deleted_at IS NULL AND p.deleted_at IS NOT NULL`, projectID)
}

// GetDrawing returns a drawing, a deleted one too, unless its project is deleted.
func (s *Store) GetDrawing(ctx context.Context, id uuid.UUID) (Drawing, error) {
	d, err := scanDrawing(s.Pool.QueryRow(ctx, `SELECT `+drawingColumns+` FROM drawings d JOIN projects p ON p.id = d.project_id
		WHERE d.id = $1 AND p.deleted_at IS NULL`, id))
	return d, notFoundIfNoRows(err, "Drawing")
}

// GoneDrawing returns the drawing whose file of this name was removed from outside last; ok is false when there is none.
func (s *Store) GoneDrawing(ctx context.Context, projectID uuid.UUID, file string) (d Drawing, ok bool, err error) {
	d, err = scanDrawing(s.Pool.QueryRow(ctx, `SELECT `+drawingColumns+` FROM drawings d
		WHERE d.project_id = $1 AND d.file = $2 AND d.gone ORDER BY d.deleted_at DESC LIMIT 1`, projectID, file))
	if errors.Is(err, db.ErrNoRows) {
		return Drawing{}, false, nil
	}
	return d, err == nil, err
}

// ProgressDrawing returns a project's progress drawing, a deleted one too; ok is false when there is none.
func (s *Store) ProgressDrawing(ctx context.Context, projectID uuid.UUID) (d Drawing, ok bool, err error) {
	d, err = scanDrawing(s.Pool.QueryRow(ctx, `SELECT `+drawingColumns+` FROM drawings d WHERE d.project_id = $1 AND d.progress = 1`, projectID))
	if errors.Is(err, db.ErrNoRows) {
		return Drawing{}, false, nil
	}
	return d, err == nil, err
}

// EndProgressDrawing makes a progress drawing an ordinary one.
func (s *Store) EndProgressDrawing(ctx context.Context, id uuid.UUID) error {
	_, err := s.Pool.Exec(ctx, `UPDATE drawings SET progress = 0 WHERE id = $1`, id)
	return err
}

// DrawingProjects lists the projects that can have drawings: those that are not deleted.
func (s *Store) DrawingProjects(ctx context.Context) ([]uuid.UUID, error) {
	rows, err := s.Pool.Query(ctx, `SELECT id FROM projects WHERE deleted_at IS NULL ORDER BY id`)
	if err != nil {
		return nil, err
	}
	return db.CollectRows(rows, db.RowTo[uuid.UUID])
}

// DrawingVersion is the row of an old version of a drawing.
type DrawingVersion struct {
	ID           uuid.UUID
	KeptAt       time.Time
	UpdatedAt    time.Time
	By           DrawingBy
	Revision     int64
	ElementCount int
	Pictures     []string
}

// DrawingSave is a drawing with what else changed in one step.
type DrawingSave struct {
	Drawing Drawing
	New     bool     // the drawing has no row yet
	// Changed are the elements Drawing.By changed at Drawing.UpdatedAt with Drawing.Revision. The platform takes none over
	// that somebody else changed: they stay that one's.
	Changed []string
	Purged  []string // the elements that are not in the drawing any more, not even as deleted ones
	Version *DrawingVersion
}

// SaveDrawing writes the row of a drawing and the rows that belong to the same step.
func (s *Store) SaveDrawing(ctx context.Context, in DrawingSave) error {
	d := in.Drawing
	var problem *string
	if d.Problem != "" {
		problem = &d.Problem
	}
	if d.KeptPictures == nil {
		d.KeptPictures = []string{}
	}
	return s.inTx(ctx, func(tx *db.Tx) error {
		statement := `UPDATE drawings SET project_id = $2, file = $3, created_at = $4, updated_at = $5, by_kind = $6, by_agent_id = $7, by_agent_name = $8, revision = $9,
			element_count = $10, problem = $11, file_size = $12, file_time = $13, ahead = $14, kept_revision = $15, kept_pictures = $16, deleted_at = $17, gone = $18, worker = $19, restored = $20 WHERE id = $1`
		args := []any{d.ID, d.ProjectID, d.File, d.CreatedAt, d.UpdatedAt, d.By.Kind, d.By.AgentID, d.By.AgentName, d.Revision, d.ElementCount, problem,
			d.FileSize, d.FileTime, d.Ahead, d.KeptRevision, d.KeptPictures, d.DeletedAt, d.Gone, d.Worker, d.Restored}
		if in.New {
			if d.Progress {
				if _, err := tx.Exec(ctx, `UPDATE drawings SET progress = 0 WHERE project_id = $1 AND progress = 1`, d.ProjectID); err != nil {
					return err
				}
			}
			statement = `INSERT INTO drawings (id, project_id, file, created_at, updated_at, by_kind, by_agent_id, by_agent_name, revision, element_count, problem, file_size, file_time,
				ahead, kept_revision, kept_pictures, deleted_at, gone, worker, restored, progress)
				VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21)`
			args = append(args, d.Progress)
		}
		r, err := tx.Exec(ctx, statement, args...)
		if err != nil {
			return err
		}
		if r.RowsAffected() != 1 {
			return notFoundIfNoRows(db.ErrNoRows, "Drawing")
		}
		if len(in.Purged) > 0 {
			if _, err := tx.Exec(ctx, `DELETE FROM drawing_elements WHERE drawing_id = $1 AND element_id IN (SELECT value FROM json_each($2))`, d.ID, in.Purged); err != nil {
				return err
			}
		}
		if len(in.Changed) > 0 {
			if _, err := tx.Exec(ctx, `INSERT INTO drawing_elements (drawing_id, element_id, by_kind, by_agent_id, by_agent_name, changed_at, revision)
				SELECT $1, value, $3, $4, $5, $6, $7 FROM json_each($2) WHERE true
				ON CONFLICT (drawing_id, element_id) DO UPDATE SET by_kind = excluded.by_kind, by_agent_id = excluded.by_agent_id, by_agent_name = excluded.by_agent_name,
					changed_at = excluded.changed_at, revision = excluded.revision
				WHERE excluded.by_kind <> 'platform' OR drawing_elements.by_kind = 'platform'`,
				d.ID, in.Changed, d.By.Kind, d.By.AgentID, d.By.AgentName, d.UpdatedAt, d.Revision); err != nil {
				return err
			}
		}
		if v := in.Version; v != nil {
			pictures := v.Pictures
			if pictures == nil {
				pictures = []string{}
			}
			_, err := tx.Exec(ctx, `INSERT INTO drawing_versions (id, drawing_id, kept_at, updated_at, by_kind, by_agent_id, by_agent_name, revision, element_count, pictures)
				VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`, v.ID, d.ID, v.KeptAt, v.UpdatedAt, v.By.Kind, v.By.AgentID, v.By.AgentName, v.Revision, v.ElementCount, pictures)
			return err
		}
		return nil
	})
}

// DrawingElementChange is who changed an element last.
type DrawingElementChange struct {
	By       DrawingBy
	At       time.Time
	Revision int64
}

// DrawingElementChanges returns who changed each element of a drawing last, by element id.
func (s *Store) DrawingElementChanges(ctx context.Context, id uuid.UUID) (map[string]DrawingElementChange, error) {
	rows, err := s.Pool.Query(ctx, `SELECT element_id, by_kind, by_agent_id, by_agent_name, changed_at, revision FROM drawing_elements WHERE drawing_id = $1`, id)
	if err != nil {
		return nil, err
	}
	out := map[string]DrawingElementChange{}
	var element string
	var c DrawingElementChange
	_, err = db.ForEachRow(rows, []any{&element, &c.By.Kind, &c.By.AgentID, &c.By.AgentName, &c.At, &c.Revision}, func() error {
		out[element] = c
		return nil
	})
	return out, err
}

const drawingVersionColumns = `id, kept_at, updated_at, by_kind, by_agent_id, by_agent_name, revision, element_count, pictures`

func scanDrawingVersion(row db.CollectableRow) (DrawingVersion, error) {
	var v DrawingVersion
	err := row.Scan(&v.ID, &v.KeptAt, &v.UpdatedAt, &v.By.Kind, &v.By.AgentID, &v.By.AgentName, &v.Revision, &v.ElementCount, &v.Pictures)
	return v, err
}

// DrawingVersions lists the old versions of a drawing, newest first.
func (s *Store) DrawingVersions(ctx context.Context, id uuid.UUID) ([]DrawingVersion, error) {
	rows, err := s.Pool.Query(ctx, `SELECT `+drawingVersionColumns+` FROM drawing_versions WHERE drawing_id = $1 ORDER BY id DESC`, id)
	if err != nil {
		return nil, err
	}
	return db.CollectRows(rows, scanDrawingVersion)
}

// DeleteDrawingVersions forgets old versions.
func (s *Store) DeleteDrawingVersions(ctx context.Context, ids []uuid.UUID) error {
	_, err := s.Pool.Exec(ctx, `DELETE FROM drawing_versions WHERE id IN (SELECT value FROM json_each($1))`, ids)
	return err
}

// OldDrawings lists the drawings that were deleted, or whose project was, before a time.
func (s *Store) OldDrawings(ctx context.Context, before time.Time) ([]Drawing, error) {
	return s.queryDrawings(ctx, `d.deleted_at < $1 OR p.deleted_at < $1`, before)
}

// ForgetDrawing removes what is known of a drawing. The row stays when keepID is set, so that a file that comes back
// gets its id again.
func (s *Store) ForgetDrawing(ctx context.Context, id uuid.UUID, keepID bool) error {
	return s.inTx(ctx, func(tx *db.Tx) error {
		if !keepID {
			_, err := tx.Exec(ctx, `DELETE FROM drawings WHERE id = $1`, id)
			return err
		}
		for _, q := range []string{
			`DELETE FROM drawing_elements WHERE drawing_id = $1`,
			`DELETE FROM drawing_versions WHERE drawing_id = $1`,
			`UPDATE drawings SET kept_revision = NULL, kept_pictures = '[]' WHERE id = $1`,
		} {
			if _, err := tx.Exec(ctx, q, id); err != nil {
				return err
			}
		}
		return nil
	})
}
