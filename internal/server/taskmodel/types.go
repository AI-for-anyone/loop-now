// Package taskmodel holds the data types of the server's task contract; it contains no execution or storage behavior.
package taskmodel

import (
	"encoding/json"
	"slices"
	"time"

	"github.com/google/uuid"
	"loop-now/internal/server/sleepmodel"
	"loop-now/internal/server/workflow"
)

// Summary is the task object (TaskSummary in api/openapi.yaml). Number is the task's number (shown as #12 in the
// console): the storage layer assigns it on creation from one counter for the whole instance, and it never changes or
// gets reused. Tasks created before that counter (migration 23) keep the number their project's own counter gave them.
type Summary struct {
	ID               uuid.UUID  `json:"id"`
	ProjectID        uuid.UUID  `json:"projectId"`
	Number           int64      `json:"number"`
	Title            string     `json:"title"`
	Status           string     `json:"status"`
	CurrentNodeRunID *uuid.UUID `json:"currentNodeRunId"`
	CurrentStepID    *string    `json:"currentStepId"`
	// CurrentStepTitle is the title of the current step in the frozen workflow; nil when there is no current step.
	CurrentStepTitle *string    `json:"currentStepTitle"`
	CurrentAgentID   *uuid.UUID `json:"currentAgentId"`
	// CurrentNodes are every current node, in the order they became current: one outside a fork, one per branch
	// with a node inside a fork. The Current* fields above name the current node when there is exactly one.
	CurrentNodes []CurrentNode `json:"currentNodes"`
	// Steps are the workflow's steps in its order, each with how far it is (SettleSteps).
	Steps  []SummaryStep `json:"steps"`
	Reason *string       `json:"reason"`
	// ReasonCode names what happened when the platform wrote Reason (one of ReasonCodes); nil when there is no reason
	// or it is an Agent's own words.
	ReasonCode *string    `json:"reasonCode"`
	CreatedAt  time.Time  `json:"createdAt"`
	UpdatedAt  time.Time  `json:"updatedAt"`
	EndedAt    *time.Time `json:"endedAt"`
	Link       string     `json:"link"`
	Version    int64      `json:"version"`
	// Branch is the branch of the task's workspace; nil for a task without one.
	Branch *string `json:"branch"`
	// WorkspaceMode is the mode of the task's workspace (Workspace.Mode); nil for a task without one.
	WorkspaceMode *string `json:"workspaceMode"`
}

// Reason codes (TaskReasonCode in api/openapi.yaml) name what happened when the platform wrote a task's or a node's
// reason, so the console can say it in the reader's language. The reason keeps the platform's English text, with the
// details for codes whose text carries some. An Agent's own words (loopctl task fail) have no code.
const (
	ReasonServerRestarted              = "server_restarted"
	ReasonStoppedByPerson              = "stopped_by_person"
	ReasonSessionLost                  = "session_lost"
	ReasonRunFailed                    = "run_failed"
	ReasonTurnEndedWithoutResult       = "turn_ended_without_result"
	ReasonResumedTurnWithoutSubmission = "resumed_turn_without_submission"
	ReasonExitNotAllowed               = "exit_not_allowed"
	ReasonVisitLimitReached            = "visit_limit_reached"
	ReasonInputsUnresolved             = "inputs_unresolved"
	ReasonPreparationFailed            = "preparation_failed"
	ReasonWorkspaceFailed              = "workspace_failed"
	ReasonPluginBlocked                = "plugin_blocked"
)

// ReasonCodes are every reason code, in the contract's order.
var ReasonCodes = []string{ReasonServerRestarted, ReasonStoppedByPerson, ReasonSessionLost, ReasonRunFailed,
	ReasonTurnEndedWithoutResult, ReasonResumedTurnWithoutSubmission, ReasonExitNotAllowed, ReasonVisitLimitReached,
	ReasonInputsUnresolved, ReasonPreparationFailed, ReasonWorkspaceFailed, ReasonPluginBlocked}

// ClearReason removes the task's reason and its code.
func (t *Summary) ClearReason() { t.Reason, t.ReasonCode = nil, nil }

// MarshalJSON writes currentNodes and steps as lists, empty when there are none.
func (t Summary) MarshalJSON() ([]byte, error) {
	type plain Summary
	if t.CurrentNodes == nil {
		t.CurrentNodes = []CurrentNode{}
	}
	if t.Steps == nil {
		t.Steps = []SummaryStep{}
	}
	return json.Marshal(plain(t))
}

// States of a step in a task's summary (TaskSummaryStep.state).
const (
	StepDone    = "done"
	StepCurrent = "current"
	StepTodo    = "todo"
)

// SummaryStep is a step of the task's workflow and how far it is (TaskSummaryStep).
type SummaryStep struct {
	ID    string `json:"id"`
	State string `json:"state"`
}

// CurrentNode is a current node of a task (TaskCurrentNode).
type CurrentNode struct {
	NodeRunID uuid.UUID `json:"nodeRunId"`
	StepID    string    `json:"stepId"`
	StepTitle string    `json:"stepTitle"`
	AgentID   uuid.UUID `json:"agentId"`
	Branch    *string   `json:"branch"`
}

type Question struct {
	ID        uuid.UUID `json:"id"`
	ThreadID  uuid.UUID `json:"threadId"`
	MessageID uuid.UUID `json:"messageId"`
	Text      string    `json:"text"`
	Status    string    `json:"status"`
	CanAnswer bool      `json:"canAnswer"`
}

type NodeRun struct {
	// Branch is the branch the node's step is in (named by its first step); nil outside every branch.
	Branch        *string                 `json:"branch"`
	Sleep         *sleepmodel.Record      `json:"sleep"`
	SleepRevision int64                   `json:"sleepRevision"`
	ID            uuid.UUID               `json:"id"`
	TaskID        uuid.UUID               `json:"taskId"`
	StepID        string                  `json:"stepId"`
	Visit         int                     `json:"visit"`
	Attempt       int                     `json:"attempt"`
	AgentID       uuid.UUID               `json:"agentId"`
	AgentName     string                  `json:"agentName"`
	RuntimeID     uuid.UUID               `json:"runtimeId"`
	Status        string                  `json:"status"`
	Inputs        map[string]any          `json:"inputs"`
	InputVersions []workflow.InputVersion `json:"inputVersions"`
	Output        map[string]any          `json:"output"`
	EdgeID        *string                 `json:"edgeId"`
	Reason        *string                 `json:"reason"`
	// ReasonCode names what happened when the platform wrote Reason (one of ReasonCodes); nil when there is no reason
	// or it is the Agent's own words.
	ReasonCode *string     `json:"reasonCode"`
	Question   *Question   `json:"question"`
	RunIDs     []uuid.UUID `json:"runIds"`
	StartedAt  *time.Time  `json:"startedAt"`
	EndedAt    *time.Time  `json:"endedAt"`
	// SessionLost is set when the node blocked because its step's CLI session was lost; a retry then starts the step
	// in a new session.
	SessionLost bool `json:"sessionLost"`
	// NewSession is set on the node a retry started in a new session because the step's earlier session was lost.
	NewSession bool `json:"newSession"`
}

type Artifact struct {
	ID           uuid.UUID `json:"id"`
	TaskID       uuid.UUID `json:"taskId"`
	NodeRunID    uuid.UUID `json:"nodeRunId"`
	Name         string    `json:"name"`
	ContentType  string    `json:"contentType"`
	Size         int64     `json:"size"`
	SHA256       string    `json:"sha256"`
	CreatedAt    time.Time `json:"createdAt"`
	DownloadPath string    `json:"downloadPath"`
}

type Detail struct {
	SleepingInstances []sleepmodel.Record `json:"sleepingInstances"`
	Task              Summary             `json:"task"`
	Request           map[string]any      `json:"request"`
	Workflow          workflow.Definition `json:"workflow"`
	Nodes             []NodeRun           `json:"nodes"`
	Artifacts         []Artifact          `json:"artifacts"`
	Cleanup           string              `json:"cleanup"`
	// Workspace is the task's workspace; nil for a task without one (and for records written before workspaces).
	Workspace *Workspace `json:"workspace"`
}

// Workspace states (TaskWorkspace.state in api/openapi.yaml).
const (
	WorkspaceStatePending = "pending"
	WorkspaceStateActive  = "active"
	WorkspaceStateRemoved = "removed"
	WorkspaceStateKept    = "kept"
)

// SettleSteps works out task.steps from the workflow, the current nodes and the nodes so far. The storage layer calls it
// whenever it saves a task, and UnmarshalJSON when one is read; a stored value is never trusted.
func (d *Detail) SettleSteps() {
	latest := make(map[string]*NodeRun, len(d.Workflow.Steps))
	status := make(map[uuid.UUID]string, len(d.Nodes))
	for i := range d.Nodes {
		n := &d.Nodes[i]
		latest[n.StepID], status[n.ID] = n, n.Status
	}
	current := make(map[string]bool, len(d.Task.CurrentNodes))
	for _, c := range d.Task.CurrentNodes {
		// The node that ended the task stays its current node, completed.
		current[c.StepID] = current[c.StepID] || status[c.NodeRunID] != "completed"
	}
	d.Task.Steps = make([]SummaryStep, 0, len(d.Workflow.Steps))
	for _, step := range d.Workflow.Steps {
		state := StepTodo
		if current[step.ID] {
			state = StepCurrent
		} else if n := latest[step.ID]; n != nil && n.Status == "completed" {
			state = StepDone
		}
		d.Task.Steps = append(d.Task.Steps, SummaryStep{ID: step.ID, State: state})
	}
}

// UnmarshalJSON also fills task.workspaceMode for views stored before it existed (stage 1, git mode only),
// task.currentStepTitle from the workflow for views stored before that existed, and task.steps, always worked out again.
func (d *Detail) UnmarshalJSON(b []byte) error {
	type plain Detail
	if err := json.Unmarshal(b, (*plain)(d)); err != nil {
		return err
	}
	if d.Task.WorkspaceMode == nil && d.Workspace != nil {
		mode := d.Workspace.Mode
		d.Task.WorkspaceMode = &mode
	}
	d.Task.CurrentStepTitle = d.stepTitle(d.Task.CurrentStepID)
	if d.Task.CurrentNodes == nil {
		// Stored before forks: the one current node, if any.
		d.Task.CurrentNodes = []CurrentNode{}
		if d.Task.CurrentNodeRunID != nil && d.Task.CurrentStepID != nil && d.Task.CurrentAgentID != nil {
			d.Task.CurrentNodes = append(d.Task.CurrentNodes, CurrentNode{NodeRunID: *d.Task.CurrentNodeRunID, StepID: *d.Task.CurrentStepID, AgentID: *d.Task.CurrentAgentID})
		}
	}
	for i := range d.Task.CurrentNodes {
		c := &d.Task.CurrentNodes[i]
		c.StepTitle = c.StepID
		if t := d.stepTitle(&c.StepID); t != nil {
			c.StepTitle = *t
		}
	}
	d.SettleSteps()
	return nil
}

// stepTitle is the title of the workflow step with this id; nil for a nil id or a step the workflow does not have.
func (d *Detail) stepTitle(id *string) *string {
	if id == nil {
		return nil
	}
	step, ok := d.Workflow.Step(*id)
	if !ok {
		return nil
	}
	return &step.Title
}

// Workspace modes (TaskWorkspace.mode) and the requested mode of TaskWorkspaceInput.
const (
	WorkspaceModeGit  = "git"
	WorkspaceModeCopy = "copy"
	WorkspaceModeAuto = "auto"
)

// Workspace is the task's workspace (TaskWorkspace): a git worktree (Mode git, Git set) or a copy of a folder (Mode
// copy, Copy set once the copy exists). Kept is non-nil exactly when State is WorkspaceStateKept.
type Workspace struct {
	Mode     string         `json:"mode"`
	Folder   string         `json:"folder"`
	Path     string         `json:"path"`
	State    string         `json:"state"`
	Kept     *WorkspaceKept `json:"kept"`
	ModeNote *string        `json:"modeNote"`
	Git      *WorkspaceGit  `json:"git"`
	Copy     *WorkspaceCopy `json:"copy"`
	// Branches are the workspaces of the task's parallel branches, one per branch in the order they first started.
	Branches []WorkspaceBranch `json:"branches"`
}

// MarshalJSON writes branches as a list, empty for a workspace made before forks.
func (w Workspace) MarshalJSON() ([]byte, error) {
	type plain Workspace
	if w.Branches == nil {
		w.Branches = []WorkspaceBranch{}
	}
	return json.Marshal(plain(w))
}

// WorkspaceBranch is the workspace of one parallel branch (TaskWorkspaceBranch): its own worktree in git mode, its own
// copy of the task's copy in copy mode.
type WorkspaceBranch struct {
	Step  string              `json:"step"`
	Path  string              `json:"path"`
	State string              `json:"state"`
	Merge *string             `json:"merge"`
	Git   *WorkspaceBranchGit `json:"git"`
}

// WorkspaceBranchGit is the git side of a branch's workspace (TaskWorkspaceBranchGit).
type WorkspaceBranchGit struct {
	Branch     string `json:"branch"`
	BaseCommit string `json:"baseCommit"`
}

// Merge results of a branch at its join (TaskWorkspaceBranch.merge).
const (
	BranchMerged   = "merged"
	BranchConflict = "conflict"
	BranchSkipped  = "skipped"
)

// Branch returns the workspace of the branch with this first step, nil when there is none.
func (w *Workspace) Branch(step string) *WorkspaceBranch {
	if w == nil {
		return nil
	}
	for i := range w.Branches {
		if w.Branches[i].Step == step {
			return &w.Branches[i]
		}
	}
	return nil
}

// WorkspaceGit is the git side of a git-mode workspace (TaskWorkspaceGit).
type WorkspaceGit struct {
	Repository string  `json:"repository"`
	Branch     string  `json:"branch"`
	BaseBranch string  `json:"baseBranch"`
	BaseCommit *string `json:"baseCommit"`
}

// WorkspaceCopy describes the copy of a copy-mode workspace as made (TaskWorkspaceCopy).
type WorkspaceCopy struct {
	Files int   `json:"files"`
	Bytes int64 `json:"bytes"`
}

// UnmarshalJSON also reads the stage 1 shape stored before modes existed (repository, branch, baseBranch and
// baseCommit at the top level, no mode) as a git-mode workspace with the same values.
func (w *Workspace) UnmarshalJSON(b []byte) error {
	type plain Workspace
	var v struct {
		plain
		Repository *string `json:"repository"`
		Branch     string  `json:"branch"`
		BaseBranch string  `json:"baseBranch"`
		BaseCommit *string `json:"baseCommit"`
	}
	if err := json.Unmarshal(b, &v); err != nil {
		return err
	}
	*w = Workspace(v.plain)
	if w.Branches == nil {
		w.Branches = []WorkspaceBranch{}
	}
	if w.Mode == "" && v.Repository != nil {
		w.Mode, w.Folder = WorkspaceModeGit, *v.Repository
		w.Git = &WorkspaceGit{Repository: *v.Repository, Branch: v.Branch, BaseBranch: v.BaseBranch, BaseCommit: v.BaseCommit}
	}
	return nil
}

// WorkspaceKept says what removing a kept workspace would lose (TaskWorkspaceKept); counts that do not apply to the
// mode are 0.
type WorkspaceKept struct {
	UncommittedFiles int `json:"uncommittedFiles"`
	UnpushedCommits  int `json:"unpushedCommits"`
	ChangedFiles     int `json:"changedFiles"`
}

// WorkspaceInput asks for a workspace when a task is created (TaskWorkspaceInput).
type WorkspaceInput struct {
	Folder     string  `json:"folder"`
	Mode       string  `json:"mode,omitempty"`
	BaseBranch *string `json:"baseBranch,omitempty"`
	Branch     *string `json:"branch,omitempty"`
}

// Record is the aggregate saved atomically in the database; internal fields such as counts do not go into the API.
type Record struct {
	CreationRequestID    *uuid.UUID     `json:"creationRequestId,omitempty"`
	SourceInboxMessageID *uuid.UUID     `json:"sourceInboxMessageId,omitempty"`
	View                 Detail         `json:"view"`
	EdgeCounts           map[string]int `json:"edgeCounts"`
	// WorkspaceBranchGiven is internal: the Manager named the workspace branch, so it may exist already.
	WorkspaceBranchGiven bool `json:"workspaceBranchGiven,omitempty"`
	// NodeQueueDigests is internal: the last emitted node queue per node, so a
	// task.node.queue.updated event is written only when the queue changes.
	NodeQueueDigests map[uuid.UUID]string `json:"nodeQueueDigests,omitempty"`
	// Fork is internal: the fork whose branches are running; nil outside a fork.
	Fork *ForkRun `json:"fork,omitempty"`
	// Progress is internal: what the Manager said about the task's card in the project's progress drawing.
	Progress *ProgressInput `json:"progress,omitempty"`
}

// ForkRun is a fork taken and not yet joined: its branches in the order of the fork's edges.
type ForkRun struct {
	ID string `json:"id"`
	// Join is the step where the branches meet.
	Join string `json:"join"`
	// SourceNodeRunID is the node that took the fork.
	SourceNodeRunID uuid.UUID   `json:"sourceNodeRunId"`
	Branches        []BranchRun `json:"branches"`
}

// Branch states of a running fork.
const (
	// BranchWaiting: not started yet (its workspace is made, then its first node, when the limit on branches at once
	// allows it).
	BranchWaiting = "waiting"
	// BranchStarting: its node is current, but its workspace is not made yet and its node message not queued.
	BranchStarting = "starting"
	// BranchRunning: its node is current.
	BranchRunning = "running"
	// BranchArrived: it submitted an edge into the join.
	BranchArrived = "arrived"
)

// BranchRun is one branch of a running fork.
type BranchRun struct {
	// Step is the branch's first step, which names it.
	Step string `json:"step"`
	// EdgeID is the fork edge that starts it.
	EdgeID string `json:"edgeId"`
	State  string `json:"state"`
	// ArrivedNodeRunID is the node that submitted the edge into the join.
	ArrivedNodeRunID *uuid.UUID `json:"arrivedNodeRunId,omitempty"`
}

// Joined reports whether every branch of the fork has arrived at its join.
func (f *ForkRun) Joined() bool {
	for _, b := range f.Branches {
		if b.State != BranchArrived {
			return false
		}
	}
	return true
}

// BranchRun returns the branch with this first step, nil when the fork has none.
func (f *ForkRun) BranchRun(step string) *BranchRun {
	for i := range f.Branches {
		if f.Branches[i].Step == step {
			return &f.Branches[i]
		}
	}
	return nil
}

// Current is the task's current node when it has exactly one; nil when it has none or several (inside a fork).
func (r *Record) Current() *NodeRun {
	if r.View.Task.CurrentNodeRunID == nil {
		return nil
	}
	return r.Node(*r.View.Task.CurrentNodeRunID)
}

// Node is the node run with this id, nil when the task has none.
func (r *Record) Node(id uuid.UUID) *NodeRun {
	for i := range r.View.Nodes {
		if r.View.Nodes[i].ID == id {
			return &r.View.Nodes[i]
		}
	}
	return nil
}

// Active are the task's current nodes: the one current node outside a fork, one per branch with a node inside one.
func (r *Record) Active() []*NodeRun {
	out := []*NodeRun{}
	for _, c := range r.View.Task.CurrentNodes {
		if n := r.Node(c.NodeRunID); n != nil {
			out = append(out, n)
		}
	}
	if len(out) == 0 && len(r.View.Task.CurrentNodes) == 0 {
		if n := r.Current(); n != nil {
			out = append(out, n)
		}
	}
	return out
}

// ActiveNode is the node run with this id when it is a current node; nil otherwise.
func (r *Record) ActiveNode(id uuid.UUID) *NodeRun {
	for _, n := range r.Active() {
		if n.ID == id {
			return n
		}
	}
	return nil
}

// ActiveFor is the current node of the task instance runtime; nil when the instance has none. An instance has at most
// one: an Agent working in a branch works only in that branch.
func (r *Record) ActiveFor(runtime uuid.UUID) *NodeRun {
	for _, n := range r.Active() {
		if n.RuntimeID == runtime {
			return n
		}
	}
	return nil
}

// SetCurrent makes n the task's only current node: its node run, step (id and title) and Agent.
func (r *Record) SetCurrent(n NodeRun) {
	r.View.Task.CurrentNodes = []CurrentNode{r.currentNode(n)}
	r.syncCurrent()
}

// ReplaceCurrent puts next in place of the current node old (a branch moving on, a retry); next becomes current at the
// end when old is not current.
func (r *Record) ReplaceCurrent(old uuid.UUID, next NodeRun) {
	list := r.currentList()
	for i, c := range list {
		if c.NodeRunID == old {
			list[i] = r.currentNode(next)
			r.View.Task.CurrentNodes = list
			r.syncCurrent()
			return
		}
	}
	r.View.Task.CurrentNodes = append(list, r.currentNode(next))
	r.syncCurrent()
}

// AddCurrent makes n one more current node (a branch starting).
func (r *Record) AddCurrent(n NodeRun) {
	r.View.Task.CurrentNodes = append(r.currentList(), r.currentNode(n))
	r.syncCurrent()
}

// RemoveCurrent takes the node out of the current nodes (a branch arriving at its join).
func (r *Record) RemoveCurrent(id uuid.UUID) {
	list := []CurrentNode{}
	for _, c := range r.currentList() {
		if c.NodeRunID != id {
			list = append(list, c)
		}
	}
	r.View.Task.CurrentNodes = list
	r.syncCurrent()
}

// currentList is the list of current nodes, filled from the single current node of a record stored before forks.
func (r *Record) currentList() []CurrentNode {
	if len(r.View.Task.CurrentNodes) == 0 {
		if n := r.Current(); n != nil {
			return []CurrentNode{r.currentNode(*n)}
		}
		return []CurrentNode{}
	}
	return slices.Clone(r.View.Task.CurrentNodes)
}

func (r *Record) currentNode(n NodeRun) CurrentNode {
	c := CurrentNode{NodeRunID: n.ID, StepID: n.StepID, StepTitle: n.StepID, AgentID: n.AgentID, Branch: n.Branch}
	if t := r.View.stepTitle(&n.StepID); t != nil {
		c.StepTitle = *t
	}
	return c
}

// syncCurrent sets the single current fields from the list: they name the current node when there is exactly one, and
// are nil otherwise.
func (r *Record) syncCurrent() {
	t := &r.View.Task
	if len(t.CurrentNodes) != 1 {
		t.CurrentNodeRunID, t.CurrentStepID, t.CurrentStepTitle, t.CurrentAgentID = nil, nil, nil, nil
		return
	}
	c := t.CurrentNodes[0]
	id, step, agent := c.NodeRunID, c.StepID, c.AgentID
	t.CurrentNodeRunID, t.CurrentStepID, t.CurrentAgentID = &id, &step, &agent
	t.CurrentStepTitle = r.View.stepTitle(&step)
}

// SettleForkStatus sets the status of a task inside a fork from its current nodes, each a branch: running while any
// branch has work to do (or none has a node yet), else waiting while any waits, else blocked with the reason (and its
// code) of the first blocked node. Outside a fork, and for a task that is preparing or has ended, it changes nothing.
func (r *Record) SettleForkStatus() {
	if r.Fork == nil || r.Ended() || r.View.Task.Status == "preparing" {
		return
	}
	run, wait := len(r.Active()) == 0, false
	var blocked *NodeRun
	for _, n := range r.Active() {
		switch n.Status {
		case "waiting":
			wait = true
		case "blocked":
			if blocked == nil {
				blocked = n
			}
		default:
			run = true
		}
	}
	t := &r.View.Task
	switch {
	case run:
		t.Status = "running"
		t.ClearReason()
	case wait:
		t.Status = "waiting"
		t.ClearReason()
	default:
		t.Status, t.Reason, t.ReasonCode = "blocked", blocked.Reason, blocked.ReasonCode
	}
}

func (r *Record) Ended() bool {
	return r.View.Task.Status == "completed" || r.View.Task.Status == "cancelled"
}

type Message struct {
	WakeSleepID *uuid.UUID `json:"wakeSleepId,omitempty"`
	// VoidReason marks a queued turn voided without running; the console hides
	// merged_into_interrupt (its messages moved to an interrupt turn).
	VoidReason   *string `json:"voidReason,omitempty"`
	ErrorCode    *string `json:"errorCode,omitempty"`
	ErrorMessage *string `json:"errorMessage,omitempty"`
	// Runtime is the runtime the task instance runs the turn on; omitted when it cannot be told.
	Runtime   string    `json:"runtime,omitempty"`
	ID        uuid.UUID `json:"id"`
	RunID     uuid.UUID `json:"runId"`
	NodeRunID uuid.UUID `json:"nodeRunId"`
	Role      string    `json:"role"`
	Text      string    `json:"text"`
	Origin    string    `json:"origin"`
	Status    string    `json:"status"`
	CreatedAt time.Time `json:"createdAt"`
}
type MessagePage struct {
	Messages   []Message `json:"messages"`
	NextCursor *string   `json:"nextCursor"`
}
type Page struct {
	Tasks      []Summary `json:"tasks"`
	NextCursor *string   `json:"nextCursor"`
}

// Sort orders of listTasks (GET /tasks in api/openapi.yaml).
const (
	SortUpdated = "updated"
	SortCreated = "created"
	SortNumber  = "number"
)

// ListQuery is what listTasks asks for (GET /tasks in api/openapi.yaml): every filter that is set must hold.
type ListQuery struct {
	// ProjectID keeps the tasks of one project; nil lists every project that is not deleted.
	ProjectID *uuid.UUID
	// Statuses keeps the tasks in one of them; empty keeps every status.
	Statuses []string
	// AgentID keeps the tasks with a current node of this Agent.
	AgentID *uuid.UUID
	// Search keeps the tasks whose title or branch contains it (ignoring ASCII case), or whose number it is (12 or #12).
	Search string
	// Sort is SortUpdated, SortCreated or SortNumber; Ascending turns the order around (newest or largest first by
	// default). Equal numbers (older tasks of different projects) follow by creation time.
	Sort      string
	Ascending bool
	// Page is numbered from 1, with PageSize tasks each.
	Page, PageSize int
}

// ListPage is one numbered page of listTasks (TaskListPage in api/openapi.yaml).
type ListPage struct {
	Tasks    []Summary `json:"tasks"`
	Page     int       `json:"page"`
	PageSize int       `json:"pageSize"`
	// Total counts the tasks that match every filter.
	Total int64 `json:"total"`
	// Counts counts them by status over every filter except the statuses.
	Counts StatusCounts `json:"counts"`
}

// StatusCounts are tasks by status (TaskStatusCounts in api/openapi.yaml).
type StatusCounts struct {
	Preparing int64 `json:"preparing"`
	Running   int64 `json:"running"`
	Waiting   int64 `json:"waiting"`
	Blocked   int64 `json:"blocked"`
	Completed int64 `json:"completed"`
	Cancelled int64 `json:"cancelled"`
}

// Of is the count of one status; 0 for a status it does not know.
func (c StatusCounts) Of(status string) int64 {
	switch status {
	case "preparing":
		return c.Preparing
	case "running":
		return c.Running
	case "waiting":
		return c.Waiting
	case "blocked":
		return c.Blocked
	case "completed":
		return c.Completed
	case "cancelled":
		return c.Cancelled
	}
	return 0
}

// Counts are the counts of the project's unfinished tasks by status (TaskCounts in api/openapi.yaml).
type Counts struct {
	Preparing int64 `json:"preparing"`
	Running   int64 `json:"running"`
	Waiting   int64 `json:"waiting"`
	Blocked   int64 `json:"blocked"`
}

type CreateInput struct {
	ActionID             uuid.UUID           `json:"actionId"`
	Title                string              `json:"title"`
	Request              map[string]any      `json:"request"`
	Workflow             workflow.Definition `json:"workflow"`
	SourceInboxMessageID *uuid.UUID          `json:"sourceInboxMessageId,omitempty"`
	Workspace            *WorkspaceInput     `json:"workspace,omitempty"`
	Progress             *ProgressInput      `json:"progress,omitempty"`
}

// ProgressInput is what the Manager says about the task's card in the project's progress drawing (TaskProgressInput).
type ProgressInput struct {
	Row  *string `json:"row,omitempty"`  // by its title or its id; one that is not there is made
	Text *string `json:"text,omitempty"` // nil: the task's title
	Card *string `json:"card,omitempty"` // the id of a planned card, which becomes this task's
}
type SubmitInput struct {
	ActionID uuid.UUID      `json:"actionId"`
	RunID    *uuid.UUID     `json:"runId,omitempty"`
	Output   map[string]any `json:"output"`
	EdgeID   *string        `json:"edgeId"`
}
type FailInput struct {
	ActionID uuid.UUID  `json:"actionId"`
	RunID    *uuid.UUID `json:"runId,omitempty"`
	Reason   string     `json:"reason"`
}
type RetryInput struct {
	ActionID          uuid.UUID `json:"actionId"`
	ExpectedNodeRunID uuid.UUID `json:"expectedNodeRunId"`
	Note              string    `json:"note,omitempty"`
}
type CancelInput struct {
	ActionID uuid.UUID `json:"actionId"`
}

// RemoveWorkspaceInput is the body of removeTaskWorkspace.
type RemoveWorkspaceInput struct {
	ActionID uuid.UUID `json:"actionId"`
}

type AvailableAgent struct {
	ID            uuid.UUID `json:"id"`
	Name          string    `json:"name"`
	Address       string    `json:"address"`
	Prompt        string    `json:"prompt"`
	CLIs          []string  `json:"clis"`
	ConfigVersion int64     `json:"configVersion"`
}
type AgentList struct {
	Agents []AvailableAgent `json:"agents"`
}
