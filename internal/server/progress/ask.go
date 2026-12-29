package progress

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"

	"github.com/google/uuid"

	"loop-now/internal/server/apperr"
	"loop-now/internal/server/db"
	"loop-now/internal/server/taskmodel"
)

// CheckInput checks what the Manager says about the card of a task that is being made in tx, and returns it as it is
// saved with the task; the next look takes it over (state.hear).
func CheckInput(ctx context.Context, tx *db.Tx, projectID uuid.UUID, in *taskmodel.ProgressInput) (*taskmodel.ProgressInput, error) {
	if in == nil {
		return nil, nil
	}
	out := &taskmodel.ProgressInput{}
	for _, f := range []struct {
		name    string
		in      *string
		out     **string
		longest int
	}{{"row", in.Row, &out.Row, longestTitle}, {"text", in.Text, &out.Text, longestText}, {"card", in.Card, &out.Card, longestTitle}} {
		if f.in == nil {
			continue
		}
		s, err := text("progress."+f.name, *f.in, f.longest)
		if err != nil {
			return nil, err
		}
		if s == "" {
			return nil, apperr.Invalid("progress."+f.name, "Must not be empty; leave it out instead.")
		}
		*f.out = &s
	}
	var raw json.RawMessage
	if err := tx.QueryRow(ctx, `SELECT state FROM project_progress WHERE project_id = $1`, projectID).Scan(&raw); err != nil && !errors.Is(err, db.ErrNoRows) {
		return nil, err
	}
	st, err := parseState(raw)
	if err != nil {
		return nil, err
	}
	if out.Row != nil && st.rowNamed(*out.Row) == "" && len(st.Rows) >= mostRows {
		return nil, apperr.Invalid("progress.row", fmt.Sprintf("There is no such row, and there are %d already.", mostRows))
	}
	if out.Card == nil {
		return out, nil
	}
	c := st.cardByID(*out.Card)
	if c == nil {
		return nil, apperr.Invalid("progress.card", "There is no planned card with this id; loopctl progress get lists the cards.")
	}
	// Taken: by a task the next look has still to hear of, or by one it knows. A cancelled one gives it back.
	var number int64
	err = tx.QueryRow(ctx, `SELECT number FROM task_records WHERE project_id = $1 AND ended_at IS NULL AND document ->> '$.progress.card' = $2 LIMIT 1`, projectID, *out.Card).Scan(&number)
	if errors.Is(err, db.ErrNoRows) && c.TaskID != nil {
		err = tx.QueryRow(ctx, `SELECT number FROM task_records WHERE id = $1 AND status <> 'cancelled'`, *c.TaskID).Scan(&number)
	}
	switch {
	case err == nil:
		return nil, apperr.Invalid("progress.card", fmt.Sprintf("It is the card of task #%d already.", number))
	case !errors.Is(err, db.ErrNoRows):
		return nil, err
	}
	return out, nil
}
