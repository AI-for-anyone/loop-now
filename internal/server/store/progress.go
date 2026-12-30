package store

import (
	"context"
	"encoding/json"
	"errors"
	"time"

	"github.com/google/uuid"

	"loop-now/internal/server/db"
	"loop-now/internal/server/taskmodel"
)

// ProjectProgress returns what is kept of a project's progress drawing (package progress); nil when nothing is.
func (s *Store) ProjectProgress(ctx context.Context, projectID uuid.UUID) (json.RawMessage, error) {
	var state json.RawMessage
	err := s.Pool.QueryRow(ctx, `SELECT state FROM project_progress WHERE project_id = $1`, projectID).Scan(&state)
	if errors.Is(err, db.ErrNoRows) {
		return nil, nil
	}
	return state, err
}

// SaveProjectProgress keeps it.
func (s *Store) SaveProjectProgress(ctx context.Context, projectID uuid.UUID, state json.RawMessage) error {
	_, err := s.Pool.Exec(ctx, `INSERT INTO project_progress (project_id, state, updated_at) VALUES ($1, $2, now())
		ON CONFLICT (project_id) DO UPDATE SET state = excluded.state, updated_at = excluded.updated_at`, projectID, state)
	return err
}

// ProgressProjects returns the projects that have a progress drawing, or a task that is not ended.
func (s *Store) ProgressProjects(ctx context.Context) ([]uuid.UUID, error) {
	rows, err := s.Pool.Query(ctx, `SELECT p.id FROM projects p WHERE p.deleted_at IS NULL AND (
		EXISTS (SELECT 1 FROM drawings d WHERE d.project_id = p.id AND d.progress = 1 AND d.deleted_at IS NULL)
		OR EXISTS (SELECT 1 FROM task_records t WHERE t.project_id = p.id AND t.ended_at IS NULL)) ORDER BY p.id`)
	if err != nil {
		return nil, err
	}
	return db.CollectRows(rows, db.RowTo[uuid.UUID])
}

// TaskProject returns the project of a task.
func (s *Store) TaskProject(ctx context.Context, taskID uuid.UUID) (uuid.UUID, error) {
	var id uuid.UUID
	err := s.Pool.QueryRow(ctx, `SELECT project_id FROM task_records WHERE id = $1`, taskID).Scan(&id)
	return id, notFoundIfNoRows(err, "Task")
}

// ProgressTask is a task with what its card in the progress drawing says.
type ProgressTask struct {
	ID       uuid.UUID
	Number   int64
	Title    string
	Created  time.Time
	Ended    *time.Time
	Progress *taskmodel.ProgressInput
	// Of a task that is not ended: all of it, and what waits for the person: an approval, or the question asked first.
	Record   *taskmodel.Record
	Approval bool
	Question *string
}

// ProgressFacts is what the progress drawing of a project is about.
type ProgressFacts struct {
	Project string
	Agents  []string // their names
	Tasks   []ProgressTask
}

// ProgressFacts reads what the progress drawing of a project is about. Its tasks are those that are not ended, in the
// order of their numbers, then those that were completed since then, at most that many, and the completed ones among
// others however long ago that was.
func (s *Store) ProgressFacts(ctx context.Context, projectID uuid.UUID, since time.Time, most int, others []uuid.UUID) (ProgressFacts, error) {
	if others == nil {
		others = []uuid.UUID{}
	}
	var facts ProgressFacts
	err := s.Pool.ReadTx(ctx, func(tx *db.Tx) error {
		if err := tx.QueryRow(ctx, `SELECT name FROM projects WHERE id = $1 AND deleted_at IS NULL`, projectID).Scan(&facts.Project); err != nil {
			return notFoundIfNoRows(err, "Project")
		}
		rows, err := tx.Query(ctx, `SELECT name FROM agents WHERE project_id = $1 AND deleted_at IS NULL ORDER BY id`, projectID)
		if err != nil {
			return err
		}
		if facts.Agents, err = db.CollectRows(rows, db.RowTo[string]); err != nil {
			return err
		}
		var out []ProgressTask
		rows, err = tx.Query(ctx, `SELECT document FROM task_records WHERE project_id = $1 AND ended_at IS NULL ORDER BY number, id`, projectID)
		if err != nil {
			return err
		}
		documents, err := db.CollectRows(rows, db.RowTo[json.RawMessage])
		if err != nil {
			return err
		}
		open := map[uuid.UUID]int{}
		for _, raw := range documents {
			r := &taskmodel.Record{}
			if err := decodeTaskJSON(raw, r); err != nil {
				return err
			}
			t := r.View.Task
			open[t.ID] = len(out)
			out = append(out, ProgressTask{ID: t.ID, Number: t.Number, Title: t.Title, Created: t.CreatedAt, Progress: r.Progress, Record: r})
		}
		// Keep runtime and Inbox questions in asking order. A request's own Inbox message is left out.
		rows, err = tx.Query(ctx, `SELECT task_id, question FROM (
			SELECT task_id, CASE WHEN kind = 'question' THEN substr(title, 1, 2000) END AS question, created_at, id
				FROM permission_requests WHERE state = 'pending' AND task_id IN (SELECT id FROM task_records WHERE project_id = $1 AND ended_at IS NULL)
			UNION ALL SELECT i.task_id, substr(m.text, 1, 2000), m.created_at, m.id FROM inbox_questions q CROSS JOIN inbox_messages m ON m.id = q.message_id JOIN task_instances i ON i.id = m.from_runtime_id
				WHERE q.state = 'open' AND q.expires_at > now() AND m.to_kind = 'console' AND i.task_id IN (SELECT id FROM task_records WHERE project_id = $1 AND ended_at IS NULL)
					AND NOT EXISTS (SELECT 1 FROM permission_requests p WHERE p.question_message_id = q.message_id)
			) ORDER BY created_at, id`, projectID)
		if err != nil {
			return err
		}
		defer rows.Close()
		for rows.Next() {
			var task uuid.UUID
			var question *string
			if err := rows.Scan(&task, &question); err != nil {
				return err
			}
			if i, ok := open[task]; !ok {
				continue
			} else if question == nil {
				out[i].Approval = true
			} else if out[i].Question == nil {
				out[i].Question = question
			}
		}
		if err := rows.Err(); err != nil {
			return err
		}
		const finished = `SELECT id, number, document ->> '$.view.task.title', created_at, ended_at, document -> '$.progress' FROM task_records WHERE project_id = $1 AND status = 'completed'`
		for _, q := range []struct {
			where string
			args  []any
		}{
			{` AND ended_at > $2 AND id NOT IN (SELECT value FROM json_each($3)) ORDER BY ended_at DESC LIMIT $4`, []any{projectID, since, others, most}},
			{` AND id IN (SELECT value FROM json_each($2)) ORDER BY ended_at DESC`, []any{projectID, others}},
		} {
			rows, err := tx.Query(ctx, finished+q.where, q.args...)
			if err != nil {
				return err
			}
			done, err := db.CollectRows(rows, func(row db.CollectableRow) (ProgressTask, error) {
				var t ProgressTask
				var progress []byte
				if err := row.Scan(&t.ID, &t.Number, &t.Title, &t.Created, &t.Ended, &progress); err != nil || progress == nil {
					return t, err
				}
				return t, json.Unmarshal(progress, &t.Progress)
			})
			if err != nil {
				return err
			}
			out = append(out, done...)
		}
		facts.Tasks = out
		return nil
	})
	return facts, err
}

// TaskByNumber returns the id and the status of a project's task.
func (s *Store) TaskByNumber(ctx context.Context, projectID uuid.UUID, number int64) (id uuid.UUID, status string, err error) {
	err = s.Pool.QueryRow(ctx, `SELECT id, status FROM task_records WHERE project_id = $1 AND number = $2`, projectID, number).Scan(&id, &status)
	return id, status, notFoundIfNoRows(err, "Task")
}
