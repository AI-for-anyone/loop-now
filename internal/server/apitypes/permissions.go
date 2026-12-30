package apitypes

import (
	"time"

	"github.com/google/uuid"

	"loop-now/internal/server/executor"
	"loop-now/internal/server/store"
)

// Permission event names.
const (
	EventPermissionRequestsUpdated = "permission_requests.updated"
	TimelinePermissionRequest      = "permission_request"
)

// PermissionRequest mirrors the PermissionRequest schema.
type PermissionRequest struct {
	ID             uuid.UUID                       `json:"id"`
	AgentID        uuid.UUID                       `json:"agentId"`
	RunID          uuid.UUID                       `json:"runId"`
	TaskID         *uuid.UUID                      `json:"taskId"`
	NodeRunID      *uuid.UUID                      `json:"nodeRunId"`
	Runtime        string                          `json:"runtime"`
	Kind           string                          `json:"kind"`
	Title          string                          `json:"title"`
	Detail         *string                         `json:"detail"`
	CreatedAt      time.Time                       `json:"createdAt"`
	State          string                          `json:"state"`
	AnsweredAt     *time.Time                      `json:"answeredAt"`
	AnsweredVia    *string                         `json:"answeredVia"`
	Reason         *string                         `json:"reason"`
	Browser        *PermissionBrowserAction        `json:"browser"`
	Manage         *executor.Manage                `json:"manage"`
	Question       *executor.RuntimeQuestion       `json:"question,omitempty"`
	QuestionAnswer *executor.RuntimeQuestionAnswer `json:"questionAnswer,omitempty"`
}

// PermissionBrowserAction mirrors the PermissionBrowserAction schema.
type PermissionBrowserAction struct {
	Action    string  `json:"action"`
	Target    *string `json:"target"`
	Site      string  `json:"site"`
	PageTitle *string `json:"pageTitle"`
}

// FromPermissionRequest converts a request.
func FromPermissionRequest(r store.PermissionRequest) PermissionRequest {
	out := PermissionRequest{ID: r.ID, AgentID: r.AgentID, RunID: r.OwnerRun(), TaskID: r.TaskID, NodeRunID: r.NodeRunID, Runtime: r.Runtime,
		Kind: r.Kind, Title: r.Title, Detail: r.Detail, CreatedAt: r.CreatedAt, State: r.State, AnsweredAt: r.AnsweredAt, AnsweredVia: r.AnsweredVia,
		Reason: r.Reason, Manage: ManageOut(r.Manage), Question: r.Question, QuestionAnswer: r.QuestionAnswer}
	if b := r.Browser; b != nil {
		out.Browser = &PermissionBrowserAction{Action: b.Action, Target: nonEmpty(b.Target), Site: b.Site, PageTitle: nonEmpty(b.PageTitle)}
	}
	return out
}

// ManageOut is a manage request's changes with a JSON array, never null.
func ManageOut(m *executor.Manage) *executor.Manage {
	if m == nil {
		return nil
	}
	out := *m
	if out.Changes == nil {
		out.Changes = []executor.ManageChange{}
	}
	return &out
}

func nonEmpty(s string) *string {
	if s == "" {
		return nil
	}
	return &s
}

// FromPermissionRequests converts a list (never nil).
func FromPermissionRequests(rs []store.PermissionRequest) []PermissionRequest {
	out := make([]PermissionRequest, 0, len(rs))
	for _, r := range rs {
		out = append(out, FromPermissionRequest(r))
	}
	return out
}

// PermissionRequestAnsweredDetails mirrors the PermissionRequestAnsweredDetails schema.
type PermissionRequestAnsweredDetails struct {
	Request PermissionRequest `json:"request"`
}

// PermissionRequestList mirrors the PermissionRequestList schema.
type PermissionRequestList struct {
	Requests []PermissionRequest `json:"requests"`
}

// SsePermissionRequestsUpdated mirrors the SsePermissionRequestsUpdated schema.
type SsePermissionRequestsUpdated struct {
	Requests []PermissionRequest `json:"requests"`
}

// TaskNodePermissionRequests mirrors the TaskNodePermissionRequests schema.
type TaskNodePermissionRequests struct {
	TaskID    uuid.UUID           `json:"taskId"`
	NodeRunID uuid.UUID           `json:"nodeRunId"`
	RuntimeID uuid.UUID           `json:"runtimeId"`
	Requests  []PermissionRequest `json:"requests"`
}

// PermissionSettings mirrors the PermissionSettings schema.
type PermissionSettings struct {
	DefaultMode string `json:"defaultMode"`
}

// Permission answer decisions.
const (
	DecisionApprove     = "approve"
	DecisionApproveSite = "approve_site"
	DecisionReject      = "reject"
)

// PermissionAnswer mirrors the PermissionAnswer schema.
type PermissionAnswer struct {
	Decision string                               `json:"decision"`
	Reason   *string                              `json:"reason"`
	Answers  []executor.RuntimeQuestionItemAnswer `json:"answers,omitempty"`
}

// TimelinePermissionRequestEntry mirrors the TimelinePermissionRequest schema.
type TimelinePermissionRequestEntry struct {
	TimelineBase
	RequestID   uuid.UUID        `json:"requestId"`
	Kind        string           `json:"kind"`
	Title       string           `json:"title"`
	State       string           `json:"state"`
	AnsweredAt  *time.Time       `json:"answeredAt"`
	AnsweredVia *string          `json:"answeredVia"`
	Reason      *string          `json:"reason"`
	Manage      *executor.Manage `json:"manage"`
}
