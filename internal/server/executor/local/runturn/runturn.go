// Package runturn is the shared "turn" vocabulary between the local executor and the runtime clients (Pi RPC, Claude
// Code): the receiver of live events, a turn's result and outcome, the process-exited error, and the questions and
// notices a runtime raises during a turn. The executor handles a turn only through these types and does not care which
// runtime it is.
package runturn

import (
	"errors"
)

// ErrExited means the runtime process has exited or its stdout has been closed.
var ErrExited = errors.New("the runtime process has exited")

// Sink receives the live events of a turn. Calls happen on the client's reader goroutine; implementations must return
// quickly and must not call the client's methods synchronously from a callback.
type Sink interface {
	TextDelta(delta string)
	ToolStarted(toolCallID, toolName string)
	ToolEnded(toolCallID, toolName string, isError bool)
}

// SelfTurn receives a turn the runtime begins by itself, with no message from the platform (its reply after background
// work it started has ended): the turn's text and tools go to it as to a Sink, and End says how the turn ended.
type SelfTurn interface {
	Sink
	End(Result)
}

// Outcome is how a turn ended.
type Outcome string

const (
	OutcomeCompleted Outcome = "completed"
	OutcomeFailed    Outcome = "failed"
	OutcomeAborted   Outcome = "aborted"
)

// Result is the result of a turn.
type Result struct {
	Outcome      Outcome
	Text         string // final reply text
	ErrorCode    string // failure reason (RunErrorCode), empty on success
	ErrorMessage string
	// Handled means the runtime handled this message itself (a Pi command): it was not passed to the model and there
	// is no reply.
	Handled bool
}

// Notice is a runtime event that is useful for run records: automatic retries and context compaction.
type Notice struct {
	Type string // see the Notice constants
	Data map[string]any
}

// Notice types.
const (
	NoticeRetryStarted = "retry_started"
	NoticeRetryEnded   = "retry_ended"
	NoticeCompaction   = "compaction"
)

// Compaction is a context compaction a runtime's CLI reported having done: Reason is CompactionManual (a person asked
// for it, /compact) or CompactionAuto (the CLI did it by itself), as far as the CLI tells; the context before and after
// are set when the CLI gives them.
type Compaction struct {
	Reason       string
	TokensBefore *int64
	TokensAfter  *int64
}

// Compaction reasons.
const (
	CompactionManual = "manual"
	CompactionAuto   = "auto"
)

// CompactionObserver is an observer of a runtime's client that also hears of the compactions its CLI reports, during
// a turn (inTurn) or between turns.
type CompactionObserver interface {
	Compaction(c Compaction, inTurn bool)
}
