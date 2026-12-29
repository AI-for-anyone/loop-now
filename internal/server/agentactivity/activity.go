// Package agentactivity says in one line what an Agent does now or did last in its conversation (AgentActivity in
// api/openapi.yaml), and which steps it has in tasks: the types, the line's words, and which tools are in use now.
package agentactivity

import (
	"time"

	"github.com/google/uuid"
)

// States of an activity (AgentActivity.state).
const (
	StateWaiting = "waiting"
	StateBusy    = "busy"
	StateFailed  = "failed"
	StateDone    = "done"
	StateNone    = "none"
)

// What the text of an activity names (AgentActivity.kind).
const (
	KindApproval = "approval"
	KindQuestion = "question"
	KindCommand  = "command"
	KindTool     = "tool"
)

// Activity is what an Agent does now or did last in its own conversation.
type Activity struct {
	State string
	// Kind is what Text names; empty in the states and cases that name nothing.
	Kind string
	// At is when it was asked, started or ended; nil for StateNone.
	At *time.Time
	// Text is one line of at most MaxChars characters; empty when there is nothing to say.
	Text string
	// RunID is the run that asked, works or ended.
	RunID *uuid.UUID
	// Unseen: the last reply (StateFailed, StateDone) ended after what the person has seen.
	Unseen bool
}

// TaskStep is a step an Agent has in a task now.
type TaskStep struct {
	TaskID    uuid.UUID
	Number    int64
	Title     string
	StepTitle string
	// Waiting: an approval or a question of the step is open and waits for the person.
	Waiting bool
}
