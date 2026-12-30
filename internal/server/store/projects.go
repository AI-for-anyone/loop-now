package store

import (
	"context"
	"errors"

	"github.com/google/uuid"

	"loop-now/internal/server/apperr"
	"loop-now/internal/server/db"
)

// projectColumns returns the project, the number of its non-deleted Agents and the first three of them in their order.
const projectColumns = `p.id, p.organization_id, p.name, p.created_at, p.is_default, p.manager_agent_id, p.updated_at,
	(SELECT count(*) FROM agents ca WHERE ca.project_id = p.id AND ca.deleted_at IS NULL),
	(SELECT json_group_array(id) FROM (SELECT agents.id FROM agents WHERE agents.project_id = p.id AND agents.deleted_at IS NULL
		ORDER BY ` + agentOrder + ` LIMIT 3))`

func scanProject(row db.Scanner) (Project, error) {
	var p Project
	err := row.Scan(&p.ID, &p.OrganizationID, &p.Name, &p.CreatedAt, &p.IsDefault, &p.ManagerAgentID, &p.UpdatedAt, &p.AgentCount, &p.FirstAgentIDs)
	return p, err
}

// ProjectBusyAgent is an Agent that is not idle, listed when deleting a project is rejected.
type ProjectBusyAgent struct {
	ID   uuid.UUID `json:"id"`
	Name string    `json:"name"`
}

// ProjectNotIdleDetails are the details of the agent_not_idle error when deleting a project.
type ProjectNotIdleDetails struct {
	Agents []ProjectBusyAgent `json:"agents"`
}

// ListProjects lists the non-deleted projects of an organization in the order set for them (SetProjectOrder).
func (s *Store) ListProjects(ctx context.Context, orgID uuid.UUID) ([]Project, error) {
	rows, err := s.Pool.Query(ctx, `SELECT `+projectColumns+` FROM projects p
		WHERE p.organization_id = $1 AND p.deleted_at IS NULL ORDER BY `+projectOrder, orgID)
	if err != nil {
		return nil, err
	}
	return db.CollectRows(rows, func(row db.CollectableRow) (Project, error) { return scanProject(row) })
}

// GetProject returns a non-deleted project.
func (s *Store) GetProject(ctx context.Context, id uuid.UUID) (Project, error) {
	p, err := scanProject(s.Pool.QueryRow(ctx, `SELECT `+projectColumns+` FROM projects p WHERE p.id = $1 AND p.deleted_at IS NULL`, id))
	return p, notFoundIfNoRows(err, "Project")
}

// CreateProject creates a project in an organization.
func (s *Store) CreateProject(ctx context.Context, orgID uuid.UUID, name string) (Project, error) {
	id := uuid.Must(uuid.NewV7())
	if _, err := s.Pool.Exec(ctx, `INSERT INTO projects (id, organization_id, name, sort_order) VALUES ($1, $2, $3, `+nextProjectPlace+`)`, id, orgID, name); err != nil {
		return Project{}, projectNameConflict(err, name)
	}
	return s.GetProject(ctx, id)
}

// CreateProjectWithDirectories creates a project with its local directories in one transaction. ready, when set, runs
// inside it once the rows are written (to make a folder the project needs); its error rolls everything back. The undo
// it returns runs when the transaction does not commit (ready's own error, a cancel or a failed commit), before the
// write connection is released, so no other create can take the folder before it is undone; it never runs after a
// commit. A create refused before ready (a taken name) undoes nothing, so it never removes what another create made.
func (s *Store) CreateProjectWithDirectories(ctx context.Context, orgID uuid.UUID, name string, dirs []LocalDirectoryEntry, ready func() (undo func(), err error)) (Project, error) {
	id := uuid.Must(uuid.NewV7())
	err := s.inTx(ctx, func(tx *db.Tx) error {
		if _, err := tx.Exec(ctx, `INSERT INTO projects (id, organization_id, name, sort_order) VALUES ($1, $2, $3, `+nextProjectPlace+`)`, id, orgID, name); err != nil {
			return projectNameConflict(err, name)
		}
		if len(dirs) > 0 {
			if _, err := tx.Exec(ctx, `INSERT INTO `+projectLocalDirectories.table+` (`+projectLocalDirectories.column+`, directories) VALUES ($1, $2)`, id, dirs); err != nil {
				return err
			}
		}
		if ready != nil {
			undo, err := ready()
			if undo != nil {
				tx.OnRollback(undo)
			}
			return err
		}
		return nil
	})
	if err != nil {
		return Project{}, err
	}
	return s.GetProject(ctx, id)
}

// RenameProject renames a project. Addresses are built from the names, so Agent addresses change with it and no other
// data needs to change.
func (s *Store) RenameProject(ctx context.Context, id uuid.UUID, name string) (Project, error) {
	err := s.inTx(ctx, func(tx *db.Tx) error {
		if err := requireLiveProject(ctx, tx, id); err != nil {
			return err
		}
		_, err := tx.Exec(ctx, `UPDATE projects SET name = $2, updated_at = $3 WHERE id = $1`, id, name, tx.Now())
		return projectNameConflict(err, name)
	})
	if err != nil {
		return Project{}, err
	}
	return s.GetProject(ctx, id)
}

// DeleteProject soft-deletes a project and returns the Agents deleted with it.
// Returns agent_not_idle (details lists those Agents) when any non-deleted Agent has a run in progress or queued
// messages.
// Once that passes: removes the Agents' credentials and private data, marks the Agents and project deleted, and
// clears the Manager. The default project cannot be deleted.
// The caller stops the processes and removes built-in Agent folders after commit.
func (s *Store) DeleteProject(ctx context.Context, id uuid.UUID) ([]uuid.UUID, error) {
	var ids []uuid.UUID
	err := s.inTx(ctx, func(tx *db.Tx) error {
		var isDefault bool
		if err := tx.QueryRow(ctx, `SELECT is_default FROM projects WHERE id = $1 AND deleted_at IS NULL`, id).Scan(&isDefault); err != nil {
			return notFoundIfNoRows(err, "Project")
		}
		if isDefault {
			return apperr.Invalid("projectId", "The default project cannot be deleted.")
		}
		var taskActive bool
		if err := tx.QueryRow(ctx, `SELECT EXISTS(SELECT 1 FROM task_records WHERE project_id=$1 AND ended_at IS NULL)`, id).Scan(&taskActive); err != nil {
			return err
		}
		if taskActive {
			type activeTask struct {
				ID     uuid.UUID `json:"id"`
				Status string    `json:"status"`
			}
			rows, e := tx.Query(ctx, `SELECT id,status FROM task_records WHERE project_id=$1 AND ended_at IS NULL ORDER BY created_at,id`, id)
			if e != nil {
				return e
			}
			active, e := db.CollectRows(rows, func(r db.CollectableRow) (activeTask, error) {
				var a activeTask
				e := r.Scan(&a.ID, &a.Status)
				return a, e
			})
			if e != nil {
				return e
			}
			conflict := apperr.Conflict(apperr.CodeTaskNotIdle, "The project has tasks that have not ended, so it cannot be deleted.")
			conflict.Details = struct {
				ProjectID uuid.UUID    `json:"projectId"`
				Tasks     []activeTask `json:"tasks"`
			}{id, active}
			return conflict
		}
		// Write transactions are serialized: no new run can be queued between this busy check and the soft delete.
		agentRows, err := tx.Query(ctx, `SELECT id FROM agents WHERE project_id = $1 AND deleted_at IS NULL ORDER BY id`, id)
		if err != nil {
			return err
		}
		ids, err = db.CollectRows(agentRows, db.RowTo[uuid.UUID])
		if err != nil {
			return err
		}
		busyRows, err := tx.Query(ctx, `SELECT a.id, a.name FROM agents a
			WHERE a.id IN (SELECT value FROM json_each($1)) AND EXISTS (SELECT 1 FROM runs r WHERE r.agent_id = a.id AND r.status IN ('queued', 'starting', 'running', 'aborting') AND NOT(r.status='queued' AND r.origin='sleep_wake'))
			ORDER BY a.id`, ids)
		if err != nil {
			return err
		}
		busy, err := db.CollectRows(busyRows, func(row db.CollectableRow) (ProjectBusyAgent, error) {
			var b ProjectBusyAgent
			err := row.Scan(&b.ID, &b.Name)
			return b, err
		})
		if err != nil {
			return err
		}
		if len(busy) > 0 {
			e := apperr.Conflict(apperr.CodeAgentNotIdle, "Agents in the project are replying or have queued messages. Wait until they are idle, then delete the project.")
			e.Details = ProjectNotIdleDetails{Agents: busy}
			return e
		}
		if s.CLIImportDeletingTx != nil {
			if err := s.CLIImportDeletingTx(ctx, tx, id); err != nil {
				return err
			}
		}
		if _, err := tx.Exec(ctx, `UPDATE projects SET manager_agent_id = NULL WHERE id = $1`, id); err != nil {
			return err
		}
		if len(ids) > 0 {
			if err := purgeAgentCredentials(ctx, tx, ids); err != nil {
				return err
			}
			for _, agentID := range ids {
				if err := s.CancelSleepsTx(ctx, tx, nil, agentID, "owner_deleted"); err != nil {
					return err
				}
				if err := purgeDeletedAgentDataTx(ctx, tx, agentID); err != nil {
					return err
				}
			}
			if _, err := tx.Exec(ctx, `UPDATE agents SET deleted_at = $2, updated_at = $2 WHERE id IN (SELECT value FROM json_each($1))`, ids, tx.Now()); err != nil {
				return err
			}
		}
		// Shared accounts exist independently of live Agents, including historical
		// versions and deleted-account tombstones. Purge them even for an empty
		// project, in this same deletion transaction.
		if err := purgeProjectCredentials(ctx, tx, id); err != nil {
			return err
		}
		_, err = tx.Exec(ctx, `UPDATE projects SET deleted_at = $2, updated_at = $2 WHERE id = $1`, id, tx.Now())
		return err
	})
	if err != nil {
		return nil, err
	}
	if s.VerificationInvalidated != nil {
		s.VerificationInvalidated(id, nil)
	}
	if s.CLIImportDeleted != nil {
		s.CLIImportDeleted(id)
	}
	return ids, nil
}

// SetProjectManager sets or replaces the project's Manager. The Agent must be a non-deleted Agent of this project,
// otherwise validation of the agentId field fails.
func (s *Store) SetProjectManager(ctx context.Context, projectID, agentID uuid.UUID) (Project, error) {
	err := s.inTx(ctx, func(tx *db.Tx) error {
		if err := requireLiveProject(ctx, tx, projectID); err != nil {
			return err
		}
		var ok bool
		// Serialized with Agent deletion in write transactions, so a deleted Agent cannot be made Manager.
		err := tx.QueryRow(ctx, `SELECT true FROM agents WHERE id = $1 AND project_id = $2 AND deleted_at IS NULL`, agentID, projectID).Scan(&ok)
		if err != nil {
			if errors.Is(err, db.ErrNoRows) {
				return apperr.Invalid("agentId", "The Manager must be an Agent in this project that has not been deleted.")
			}
			return err
		}
		_, err = tx.Exec(ctx, `UPDATE projects SET manager_agent_id = $2, updated_at = $3 WHERE id = $1`, projectID, agentID, tx.Now())
		return err
	})
	if err != nil {
		return Project{}, err
	}
	return s.GetProject(ctx, projectID)
}

// ClearProjectManager clears the project's Manager; also succeeds when there was none.
func (s *Store) ClearProjectManager(ctx context.Context, projectID uuid.UUID) (Project, error) {
	err := s.inTx(ctx, func(tx *db.Tx) error {
		if err := requireLiveProject(ctx, tx, projectID); err != nil {
			return err
		}
		_, err := tx.Exec(ctx, `UPDATE projects SET manager_agent_id = NULL, updated_at = $2 WHERE id = $1`, projectID, tx.Now())
		return err
	})
	if err != nil {
		return Project{}, err
	}
	return s.GetProject(ctx, projectID)
}

// requireLiveProject confirms the project exists and is not deleted. Write transactions are serialized, so the row
// does not need to be locked.
func requireLiveProject(ctx context.Context, tx *db.Tx, id uuid.UUID) error {
	var ok bool
	err := tx.QueryRow(ctx, `SELECT true FROM projects WHERE id = $1 AND deleted_at IS NULL`, id).Scan(&ok)
	return notFoundIfNoRows(err, "Project")
}

// projectNameConflict turns a unique constraint violation for a duplicate name within an organization into
// name_conflict.
func projectNameConflict(err error, name string) error {
	if isUniqueViolation(err, "projects_name_live") {
		return apperr.Conflict(apperr.CodeNameConflict, "A project named \""+name+"\" already exists.")
	}
	return err
}
