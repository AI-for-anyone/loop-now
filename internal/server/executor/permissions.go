package executor

import (
	"context"
	"errors"

	"github.com/google/uuid"
)

// Permission modes (Agent.permissionMode), from asking the most to asking nothing.
const (
	ModeSupervised  = "supervised"
	ModeAcceptEdits = "accept_edits"
	ModeAuto        = "auto"
	ModeFull        = "full"
)

// Permission request kinds (PermissionRequest.kind).
const (
	PermissionCommand    = "command"
	PermissionFileChange = "file_change"
	PermissionTool       = "tool"
	PermissionNetwork    = "network"
	PermissionOther      = "other"
	// PermissionManage is an Agent creating, changing or deleting a project or an Agent through loopctl; Loop Now asks
	// it itself (PermissionAsk.Manage), not a runtime.
	PermissionManage = "manage"
	// PermissionQuestion asks for input, even in full mode.
	PermissionQuestion = "question"
)

// How a request was answered (PermissionRequest.answeredVia).
const (
	AnsweredThisComputer = "this_computer"
	AnsweredRemote       = "remote"
	AnsweredInbox        = "inbox"
	AnsweredFullMode     = "full_mode"
)

// MaxPermissionDetail is how much of a request's detail (a command line, a diff, a tool's input) is kept.
const MaxPermissionDetail = 16 << 10

// PermissionAsk is something a runtime asks to do, waiting for a person.
type PermissionAsk struct {
	// AgentID is the executor's Agent: a regular Agent, or the task instance a task turn runs on. RunID is the run, or
	// the task turn.
	AgentID, RunID uuid.UUID
	Runtime        string
	Kind           string
	Title          string
	Detail         string
	// Browser is set for a browser action (Loop Now's browser tools): what it does and on which site.
	Browser *PermissionBrowser
	// Command is the exact command line a command (or network) request would run, when the runtime gives it whole: a
	// plain single loopctl call is approved without asking (see PlainLoopctl). "" when not known.
	Command string
	// Manage is set for kind manage: what the Agent asks to change in projects and Agents.
	Manage   *Manage
	Question *RuntimeQuestion
	// ID is the request's ID when the caller picks it (to find the request later); uuid.Nil: a new one.
	ID uuid.UUID
}

// Manage is what an Agent asks to change in projects and Agents (the PermissionManage schema).
type Manage struct {
	Action        string         `json:"action"`
	Target        ManageTarget   `json:"target"`
	Asker         ManageAsker    `json:"asker"`
	Changes       []ManageChange `json:"changes"`
	CreatesFolder bool           `json:"createsFolder"`
}

// ManageTarget is the project or Agent a manage request is about.
type ManageTarget struct {
	Kind        string     `json:"kind"` // project or agent
	ID          *uuid.UUID `json:"id"`
	Name        string     `json:"name"`
	ProjectID   *uuid.UUID `json:"projectId"`
	ProjectName *string    `json:"projectName"`
}

// ManageAsker is the Agent that asks.
type ManageAsker struct {
	AgentID        uuid.UUID  `json:"agentId"`
	Name           string     `json:"name"`
	ProjectID      *uuid.UUID `json:"projectId"`
	ProjectName    *string    `json:"projectName"`
	IsManager      bool       `json:"isManager"`
	PermissionMode string     `json:"permissionMode"`
}

// ManageChange is one thing a manage request changes; nil is none.
type ManageChange struct {
	Field string  `json:"field"`
	From  *string `json:"from"`
	To    *string `json:"to"`
}

// PermissionBrowser is a browser action asked about; empty Target and PageTitle are not known.
type PermissionBrowser struct {
	Action, Target, Site, PageTitle string
}

// PermissionAnswer is a person's answer; Reason goes with a rejection (what the runtime is told). Cancelled: no one
// answered (the request was cancelled), which is also not approved.
type PermissionAnswer struct {
	Approved       bool
	Reason         string
	Cancelled      bool
	QuestionAnswer *RuntimeQuestionAnswer
}

// PermissionAsker records requests and waits for their answers.
type PermissionAsker interface {
	// AskPermission records the request and waits until a person answers it. When ctx ends first, the request is
	// cancelled for the reason context.Cause(ctx) gives (a *PermissionCancel; anything else counts as the reply
	// ending), and the answer is a rejection.
	AskPermission(ctx context.Context, q PermissionAsk) PermissionAnswer
}

// PermissionCancel is why a pending request was cancelled: its Reason is PermissionRequest.reason.
type PermissionCancel struct{ Reason string }

func (e *PermissionCancel) Error() string { return "permission request cancelled: " + e.Reason }

// The causes a driver cancels a pending request with.
var (
	CancelReplyStopped  = &PermissionCancel{Reason: "reply_stopped"}
	CancelReplyEnded    = &PermissionCancel{Reason: "reply_ended"}
	CancelProcessExited = &PermissionCancel{Reason: "process_exited"}
	// CancelCallEnded and CancelTimedOut end a manage request: its loopctl call ended, or no one answered in time.
	CancelCallEnded = &PermissionCancel{Reason: "call_ended"}
	CancelTimedOut  = &PermissionCancel{Reason: "timed_out"}
)

// CancelReason is the reason a request waiting on ctx is cancelled for: the PermissionCancel cause, else reply_ended.
func CancelReason(ctx context.Context) string {
	var c *PermissionCancel
	if errors.As(context.Cause(ctx), &c) {
		return c.Reason
	}
	return CancelReplyEnded.Reason
}
