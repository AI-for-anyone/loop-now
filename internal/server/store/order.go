package store

import (
	"context"

	"github.com/google/uuid"

	"loop-now/internal/server/apperr"
	"loop-now/internal/server/db"
)

// The order the person gives projects and Agents in the console's sidebar is projects.sort_order (per organization)
// and agents.sort_order (per project, and the platform's Agents among themselves), smallest first. A new row takes the
// place after the last one of its list (the expressions below, with the organization or the project, NULL for the
// platform, as $2). A row without a place counts as place 0, before the others, in the order the lists had before
// places existed: the default project made at first start (EnsureDefaults writes no place, so it also works on the
// older schemas the migration tests start from), and rows written directly in tests.
const (
	nextProjectPlace = `(SELECT coalesce(max(o.sort_order), 0) + 1 FROM projects o WHERE o.organization_id = $2)`
	nextAgentPlace   = `(SELECT coalesce(max(o.sort_order), 0) + 1 FROM agents o WHERE o.project_id IS $2)`

	projectOrder = `coalesce(p.sort_order, 0), p.is_default DESC, p.name COLLATE NOCASE, p.name, p.id`
	agentOrder   = `coalesce(agents.sort_order, 0), agents.created_at, agents.id`
)

// SetProjectOrder puts the organization's non-deleted projects in the order of ids. ids must name each of them exactly
// once: a list read before a project was created or deleted is refused with precondition_failed, so a console showing
// an old list cannot scramble the order.
func (s *Store) SetProjectOrder(ctx context.Context, orgID uuid.UUID, ids []uuid.UUID) error {
	return s.inTx(ctx, func(tx *db.Tx) error {
		rows, err := tx.Query(ctx, `SELECT id FROM projects WHERE organization_id = $1 AND deleted_at IS NULL`, orgID)
		if err != nil {
			return err
		}
		current, err := db.CollectRows(rows, db.RowTo[uuid.UUID])
		if err != nil {
			return err
		}
		if err := sameMembers(current, ids, "projectIds", "The projects have changed since the list was read. Read the list again and send the full order."); err != nil {
			return err
		}
		for i, id := range ids {
			if _, err := tx.Exec(ctx, `UPDATE projects SET sort_order = $2 WHERE id = $1`, id, i+1); err != nil {
				return err
			}
		}
		return nil
	})
}

// SetAgentOrder puts the non-deleted Agents of a scope (a project, or the platform) in the order of ids, which must
// name each of them exactly once, as in SetProjectOrder. A deleted project returns not_found.
func (s *Store) SetAgentOrder(ctx context.Context, scope Scope, ids []uuid.UUID) error {
	return s.inTx(ctx, func(tx *db.Tx) error {
		if !scope.Platform {
			if err := requireLiveProject(ctx, tx, scope.ProjectID); err != nil {
				return err
			}
		}
		rows, err := tx.Query(ctx, `SELECT id FROM agents WHERE project_id IS $1 AND deleted_at IS NULL`, scope.projectArg())
		if err != nil {
			return err
		}
		current, err := db.CollectRows(rows, db.RowTo[uuid.UUID])
		if err != nil {
			return err
		}
		if err := sameMembers(current, ids, "agentIds", "The Agents have changed since the list was read. Read the list again and send the full order."); err != nil {
			return err
		}
		for i, id := range ids {
			if _, err := tx.Exec(ctx, `UPDATE agents SET sort_order = $2 WHERE id = $1`, id, i+1); err != nil {
				return err
			}
		}
		return nil
	})
}

// sameMembers checks that ids lists each of current exactly once: an ID given twice is a validation error on field;
// any other difference (missing, extra or unknown IDs) means the list is out of date and returns precondition_failed
// with stale.
func sameMembers(current, ids []uuid.UUID, field, stale string) error {
	seen := make(map[uuid.UUID]bool, len(ids))
	for _, id := range ids {
		if seen[id] {
			return apperr.Invalid(field, "Lists the ID "+id.String()+" twice.")
		}
		seen[id] = true
	}
	if len(ids) != len(current) {
		return apperr.PreconditionFailed(stale)
	}
	for _, id := range current {
		if !seen[id] {
			return apperr.PreconditionFailed(stale)
		}
	}
	return nil
}
