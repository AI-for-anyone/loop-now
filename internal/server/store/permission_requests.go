package store

import (
	"context"
	"encoding/json"
	"fmt"
	"strings"
	"time"

	"github.com/google/uuid"

	"loop-now/internal/server/db"
	"loop-now/internal/server/executor"
)

// PermissionRequest is an action awaiting approval or a question from a runtime.
type PermissionRequest struct {
	ID, AgentID uuid.UUID
	// RunID is the run of a regular Agent; TaskTurnID, TaskID and NodeRunID the task turn, task and node of a task
	// instance.
	RunID, TaskTurnID, TaskID, NodeRunID *uuid.UUID
	Runtime, Kind, Title                 string
	Detail                               *string
	CreatedAt                            time.Time
	State                                string // pending, approved, rejected, cancelled
	AnsweredAt                           *time.Time
	// AnsweredVia is how it was answered (executor.Answered*); nil while pending, when cancelled, or from before it was
	// recorded.
	AnsweredVia *string
	Reason      *string
	QuestionID  *uuid.UUID
	// Browser is what a browser action does and on which site (Loop Now's browser tools); nil for anything else.
	Browser *PermissionBrowser
	// Manage is what a manage request changes; nil for any other kind.
	Manage         *executor.Manage
	Question       *executor.RuntimeQuestion
	QuestionAnswer *executor.RuntimeQuestionAnswer
}

// PermissionBrowser is a browser action a permission request asks about (the PermissionBrowserAction schema); empty
// Target and PageTitle are null.
type PermissionBrowser struct {
	Action    string `json:"action"`
	Target    string `json:"target,omitempty"`
	Site      string `json:"site"`
	PageTitle string `json:"pageTitle,omitempty"`
}

// OwnerRun is the run or task turn that waits.
func (r PermissionRequest) OwnerRun() uuid.UUID {
	if r.RunID != nil {
		return *r.RunID
	}
	if r.TaskTurnID != nil {
		return *r.TaskTurnID
	}
	return uuid.Nil
}

// PermissionAnsweredError: the request was answered (or cancelled) already; Request is how it ended.
type PermissionAnsweredError struct{ Request PermissionRequest }

func (e *PermissionAnsweredError) Error() string {
	return fmt.Sprintf("permission request %s is %s already", e.Request.ID, e.Request.State)
}

const permissionColumns = `id, agent_id, run_id, task_turn_id, task_id, node_run_id, runtime, kind, title, detail, created_at, state,
	answered_at, reason, question_message_id, browser, manage, answered_via, question, question_answer`

func scanPermission(row db.Scanner) (PermissionRequest, error) {
	var r PermissionRequest
	var browser, manage, question, answer *string
	err := row.Scan(&r.ID, &r.AgentID, &r.RunID, &r.TaskTurnID, &r.TaskID, &r.NodeRunID, &r.Runtime, &r.Kind, &r.Title, &r.Detail, &r.CreatedAt,
		&r.State, &r.AnsweredAt, &r.Reason, &r.QuestionID, &browser, &manage, &r.AnsweredVia, &question, &answer)
	if err == nil && question != nil {
		err = json.Unmarshal([]byte(*question), &r.Question)
	}
	if err == nil && answer != nil {
		err = json.Unmarshal([]byte(*answer), &r.QuestionAnswer)
	}
	if err == nil && browser != nil {
		var b PermissionBrowser
		if json.Unmarshal([]byte(*browser), &b) == nil {
			r.Browser = &b
		}
	}
	if err == nil && manage != nil {
		var m executor.Manage
		if json.Unmarshal([]byte(*manage), &m) == nil {
			r.Manage = &m
		}
	}
	return r, err
}

func (s *Store) permissionList(ctx context.Context, where string, args ...any) ([]PermissionRequest, error) {
	rows, err := s.Pool.Query(ctx, `SELECT `+permissionColumns+` FROM permission_requests WHERE `+where+` ORDER BY created_at, id`, args...)
	if err != nil {
		return nil, err
	}
	out, err := db.CollectRows(rows, func(row db.CollectableRow) (PermissionRequest, error) { return scanPermission(row) })
	if out == nil {
		out = []PermissionRequest{}
	}
	return out, err
}

// CreatePermissionRequest records a pending request; one created with State approved and AnsweredVia full_mode is a
// manage action done without asking, recorded as answered now.
func (s *Store) CreatePermissionRequest(ctx context.Context, r PermissionRequest) (PermissionRequest, error) {
	browser, err := jsonOrNil(r.Browser)
	if err != nil {
		return r, err
	}
	manage, err := jsonOrNil(r.Manage)
	if err != nil {
		return r, err
	}
	if r.State == "approved" && r.AnsweredVia != nil && *r.AnsweredVia == executor.AnsweredFullMode {
		return scanPermission(s.Pool.QueryRow(ctx, `INSERT INTO permission_requests (id, agent_id, run_id, task_turn_id, task_id, node_run_id,
				runtime, kind, title, detail, browser, manage, state, answered_at, answered_via)
				VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, 'approved', now(), $13) RETURNING `+permissionColumns,
			r.ID, r.AgentID, r.RunID, r.TaskTurnID, r.TaskID, r.NodeRunID, r.Runtime, r.Kind, r.Title, r.Detail, browser, manage, r.AnsweredVia))
	}
	question, err := jsonOrNil(r.Question)
	if err != nil {
		return r, err
	}
	return scanPermission(s.Pool.QueryRow(ctx, `INSERT INTO permission_requests (id, agent_id, run_id, task_turn_id, task_id, node_run_id, runtime,
			kind, title, detail, browser, manage, question) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13) RETURNING `+permissionColumns,
		r.ID, r.AgentID, r.RunID, r.TaskTurnID, r.TaskID, r.NodeRunID, r.Runtime, r.Kind, r.Title, r.Detail, browser, manage, question))
}

// SetPermissionManageTarget records the ID of what an approved manage request created.
func (s *Store) SetPermissionManageTarget(ctx context.Context, id, target uuid.UUID) error {
	_, err := s.Pool.Exec(ctx, `UPDATE permission_requests SET manage = json_set(manage, '$.target.id', $2) WHERE id = $1 AND manage IS NOT NULL`,
		id, target.String())
	return err
}

func jsonOrNil[T any](v *T) (*string, error) {
	if v == nil {
		return nil, nil
	}
	b, err := json.Marshal(v)
	if err != nil {
		return nil, err
	}
	out := string(b)
	return &out, nil
}

// GetPermissionRequest returns a request.
func (s *Store) GetPermissionRequest(ctx context.Context, id uuid.UUID) (PermissionRequest, error) {
	r, err := scanPermission(s.Pool.QueryRow(ctx, `SELECT `+permissionColumns+` FROM permission_requests WHERE id = $1`, id))
	return r, notFoundIfNoRows(err, "Permission request")
}

// PendingPermissionRequests are the pending requests of a regular Agent's runs, oldest first.
func (s *Store) PendingPermissionRequests(ctx context.Context, agentID uuid.UUID) ([]PermissionRequest, error) {
	return s.permissionList(ctx, `agent_id = $1 AND run_id IS NOT NULL AND state = 'pending'`, agentID)
}

// NodePendingPermissionRequests are the pending requests of a task node's turns, oldest first.
func (s *Store) NodePendingPermissionRequests(ctx context.Context, nodeRunID uuid.UUID) ([]PermissionRequest, error) {
	return s.permissionList(ctx, `node_run_id = $1 AND state = 'pending'`, nodeRunID)
}

// RunPermissionRequests are the requests of a run or a task turn, oldest first.
func (s *Store) RunPermissionRequests(ctx context.Context, runOrTurn uuid.UUID) ([]PermissionRequest, error) {
	return s.permissionList(ctx, `run_id = $1 OR task_turn_id = $1`, runOrTurn)
}

// LinkPermissionQuestionTx records the Inbox question that asks about a request, in the transaction that writes it.
func LinkPermissionQuestionTx(ctx context.Context, tx *db.Tx, requestID, questionID uuid.UUID) error {
	tag, err := tx.Exec(ctx, `UPDATE permission_requests SET question_message_id = $2 WHERE id = $1 AND state = 'pending'`, requestID, questionID)
	if err == nil && tag.RowsAffected() == 0 {
		// Roll back the Inbox insert if a quick answer beat the question.
		return fmt.Errorf("permission request %s is no longer pending", requestID)
	}
	return err
}

// IsPermissionQuestionTx reports whether an Inbox question asks about a permission request.
func IsPermissionQuestionTx(ctx context.Context, tx *db.Tx, questionID uuid.UUID) (bool, error) {
	var ok bool
	err := tx.QueryRow(ctx, `SELECT EXISTS(SELECT 1 FROM permission_requests WHERE question_message_id = $1)`, questionID).Scan(&ok)
	return ok, err
}

// Option ids of a permission question.
const (
	PermissionOptionApprove = "1"
	PermissionOptionReject  = "2"
)

// AnswerPermissionQuestionTx settles a request in the transaction answering its Inbox question.
// A reply from the chat already carries the validated form, including every selected option.
func AnswerPermissionQuestionTx(ctx context.Context, tx *db.Tx, questionID uuid.UUID, optionID *string, text string, reply *PermissionReply) error {
	r, err := scanPermission(tx.QueryRow(ctx, `SELECT `+permissionColumns+` FROM permission_requests WHERE question_message_id = $1`, questionID))
	if err != nil {
		return err
	}
	if reply == nil {
		direct, err := r.inboxReply(optionID, text)
		if err != nil {
			return err
		}
		reply = &direct
	}
	_, err = reply.saveTx(ctx, tx, r.ID)
	return err
}

func (a PermissionReply) saveTx(ctx context.Context, tx *db.Tx, id uuid.UUID) (PermissionRequest, error) {
	state := "rejected"
	var why *string
	if a.Approve {
		state = "approved"
	} else if reason := strings.TrimSpace(a.Reason); reason != "" {
		why = &reason
	}
	return answerPermissionTx(ctx, tx, id, state, why, &a.Via, a.QuestionAnswer)
}

// answerPermissionTx moves a pending request to state, answered via via (nil for a cancel); *PermissionAnsweredError
// when it is not pending.
func answerPermissionTx(ctx context.Context, tx *db.Tx, id uuid.UUID, state string, reason, via *string, answer *executor.RuntimeQuestionAnswer) (PermissionRequest, error) {
	data, err := jsonOrNil(answer)
	if err != nil {
		return PermissionRequest{}, err
	}
	r, err := scanPermission(tx.QueryRow(ctx, `UPDATE permission_requests SET state = $2, reason = $3, answered_at = $4, answered_via = $5, question_answer = $6
		WHERE id = $1 AND state = 'pending' RETURNING `+permissionColumns, id, state, reason, tx.Now(), via, data))
	if IsNotFound(notFoundIfNoRows(err, "")) {
		cur, gerr := scanPermission(tx.QueryRow(ctx, `SELECT `+permissionColumns+` FROM permission_requests WHERE id = $1`, id))
		if gerr != nil {
			return PermissionRequest{}, notFoundIfNoRows(gerr, "Permission request")
		}
		return cur, &PermissionAnsweredError{Request: cur}
	}
	return r, err
}

// AnswerPermissionRequest answers a request for which no Inbox question was seen.
func (s *Store) AnswerPermissionRequest(ctx context.Context, id uuid.UUID, reply PermissionReply) (PermissionRequest, error) {
	var out PermissionRequest
	err := s.inTx(ctx, func(tx *db.Tx) error {
		var err error
		out, err = reply.saveTx(ctx, tx, id)
		if err != nil {
			return err
		}
		// The question may have been linked after the caller read the request.
		return endPermissionQuestionTx(ctx, tx, out)
	})
	return out, err
}

// CancelPermissionRequest cancels a pending request for reason and ends its open Inbox question (expired, as a dialog
// whose turn ended); changed is false when it was no longer pending.
func (s *Store) CancelPermissionRequest(ctx context.Context, id uuid.UUID, reason string) (PermissionRequest, bool, error) {
	var out PermissionRequest
	changed := false
	err := s.inTx(ctx, func(tx *db.Tx) error {
		var err error
		out, err = answerPermissionTx(ctx, tx, id, "cancelled", &reason, nil, nil)
		if _, done := err.(*PermissionAnsweredError); done {
			return nil
		}
		if err != nil {
			return err
		}
		changed = true
		return endPermissionQuestionTx(ctx, tx, out)
	})
	return out, changed, err
}

func endPermissionQuestionTx(ctx context.Context, tx *db.Tx, r PermissionRequest) error {
	if r.QuestionID == nil {
		return nil
	}
	tag, err := tx.Exec(ctx, `UPDATE inbox_questions SET state='expired', expired_reason='run_ended', notice_state='skipped'
		WHERE message_id = $1 AND state = 'open'`, *r.QuestionID)
	if err != nil || tag.RowsAffected() == 0 {
		return err
	}
	if _, err := tx.Exec(ctx, `UPDATE inbox_messages SET read_at = $2 WHERE id = $1 AND read_at IS NULL`, *r.QuestionID, tx.Now()); err != nil {
		return err
	}
	return QueueQuestionEventTx(ctx, tx, *r.QuestionID, "expired")
}

// CancelPendingPermissionRequests cancels every request still pending, for reason (no runtime waits for them any more:
// the server started again), and returns them.
func (s *Store) CancelPendingPermissionRequests(ctx context.Context, reason string) ([]PermissionRequest, error) {
	pending, err := s.permissionList(ctx, `state = 'pending'`)
	if err != nil {
		return nil, err
	}
	var out []PermissionRequest
	for _, r := range pending {
		c, changed, err := s.CancelPermissionRequest(ctx, r.ID, reason)
		if err != nil {
			return out, err
		}
		if changed {
			out = append(out, c)
		}
	}
	return out, nil
}

// PermissionDefaultMode is the permission mode new Agents get.
func (s *Store) PermissionDefaultMode(ctx context.Context) (string, error) {
	var mode string
	err := s.Pool.QueryRow(ctx, `SELECT default_mode FROM permission_settings`).Scan(&mode)
	return mode, err
}

// SetPermissionDefaultMode changes the permission mode new Agents get.
func (s *Store) SetPermissionDefaultMode(ctx context.Context, mode string) (string, error) {
	var out string
	err := s.Pool.QueryRow(ctx, `UPDATE permission_settings SET default_mode = $1, updated_at = now() RETURNING default_mode`, mode).Scan(&out)
	return out, err
}

// manageFor are the answered or cancelled manage requests of runs, by run, oldest first.
func (s *Store) manageFor(ctx context.Context, runIDs []uuid.UUID) (map[uuid.UUID][]PermissionRequest, error) {
	out := map[uuid.UUID][]PermissionRequest{}
	if len(runIDs) == 0 {
		return out, nil
	}
	ids := make([]string, 0, len(runIDs))
	for _, id := range runIDs {
		ids = append(ids, id.String())
	}
	b, err := json.Marshal(ids)
	if err != nil {
		return nil, err
	}
	rs, err := s.permissionList(ctx, `kind = 'manage' AND state <> 'pending' AND run_id IN (SELECT value FROM json_each($1))`, string(b))
	if err != nil {
		return nil, err
	}
	for _, r := range rs {
		out[*r.RunID] = append(out[*r.RunID], r)
	}
	return out, nil
}
