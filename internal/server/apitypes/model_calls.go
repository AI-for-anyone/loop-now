package apitypes

import (
	"time"

	"github.com/google/uuid"

	"loop-now/internal/server/store"
)

// EventRunCall carries a model call of a reply on the Agent's event stream (SseRunCall).
const EventRunCall = "run.call"

// EventNodeCall carries a model call of a node's turn on the task's event stream (TaskNodeCallUpdated).
const EventNodeCall = "task.node.call.updated"

// EventContextCompacted says on the Agent's event stream that its context was compacted (SseContextCompacted).
const EventContextCompacted = "context.compacted"

// EventNodeContextCompacted says on the task's event stream that a node's context was compacted in one of its turns
// (TaskNodeContextCompacted).
const EventNodeContextCompacted = "task.node.context.compacted"

// ModelCallStat mirrors the ModelCallStat schema.
type ModelCallStat struct {
	Seq           int        `json:"seq"`
	Provider      *string    `json:"provider"`
	ModelID       *string    `json:"modelId"`
	StartedAt     *time.Time `json:"startedAt"`
	FirstTokenAt  *time.Time `json:"firstTokenAt"`
	EndedAt       *time.Time `json:"endedAt"`
	Input         *int64     `json:"input"`
	CacheRead     *int64     `json:"cacheRead"`
	CacheWrite    *int64     `json:"cacheWrite"`
	Output        *int64     `json:"output"`
	Context       *int64     `json:"context"`
	ContextWindow *int64     `json:"contextWindow"`
}

// FromModelCall projects a kept call.
func FromModelCall(c store.ModelCall) ModelCallStat {
	optional := func(s string) *string {
		if s == "" {
			return nil
		}
		return &s
	}
	return ModelCallStat{Seq: c.Seq, Provider: optional(c.Provider), ModelID: optional(c.ModelID), StartedAt: c.StartedAt, FirstTokenAt: c.FirstTokenAt, EndedAt: c.EndedAt, Input: c.Input, CacheRead: c.CacheRead,
		CacheWrite: c.CacheWrite, Output: c.Output, Context: c.Context, ContextWindow: c.Window}
}

// FromModelCalls projects kept calls; never nil.
func FromModelCalls(calls []store.ModelCall) []ModelCallStat {
	out := make([]ModelCallStat, 0, len(calls))
	for _, c := range calls {
		out = append(out, FromModelCall(c))
	}
	return out
}

// CallTotals mirrors the CallTotals schema.
type CallTotals struct {
	Replies    int    `json:"replies"`
	Calls      int    `json:"calls"`
	DurationMs *int64 `json:"durationMs"`
	Context    *int64 `json:"context"`
	CacheRead  *int64 `json:"cacheRead"`
}

// ContextCompactionStat mirrors the ContextCompactionStat schema.
type ContextCompactionStat struct {
	At           time.Time `json:"at"`
	Reason       string    `json:"reason"`
	TokensBefore *int64    `json:"tokensBefore"`
	TokensAfter  *int64    `json:"tokensAfter"`
}

// FromContextCompaction projects a compaction of a conversation's context.
func FromContextCompaction(c store.ContextCompaction) ContextCompactionStat {
	return ContextCompactionStat{At: c.At, Reason: c.Reason, TokensBefore: c.TokensBefore, TokensAfter: c.TokensAfter}
}

// CallStats mirrors the CallStats schema.
type CallStats struct {
	RunID           *uuid.UUID             `json:"runId"`
	Calls           []ModelCallStat        `json:"calls"`
	ReportedCalls   *int64                 `json:"reportedCalls"`
	LastContextCall *ModelCallStat         `json:"lastContextCall"`
	Compaction      *ContextCompactionStat `json:"compaction"`
	Totals          CallTotals             `json:"totals"`
}

// FromCallStats projects a conversation's call figures.
func FromCallStats(s store.CallStats) CallStats {
	t := s.Totals
	out := CallStats{RunID: s.RunID, Calls: FromModelCalls(s.Calls), ReportedCalls: s.ReportedCalls, Totals: CallTotals{Replies: t.Replies, Calls: t.Calls,
		DurationMs: t.DurationMs, Context: t.Context, CacheRead: t.CacheRead}}
	if s.LastContextCall != nil {
		c := FromModelCall(*s.LastContextCall)
		out.LastContextCall = &c
	}
	if s.Compaction != nil {
		c := FromContextCompaction(*s.Compaction)
		out.Compaction = &c
	}
	return out
}

// SseRunCall mirrors the SseRunCall schema.
type SseRunCall struct {
	RunID uuid.UUID     `json:"runId"`
	Call  ModelCallStat `json:"call"`
}

// TaskNodeCallUpdated mirrors the TaskNodeCallUpdated schema.
type TaskNodeCallUpdated struct {
	TaskID    uuid.UUID     `json:"taskId"`
	NodeRunID uuid.UUID     `json:"nodeRunId"`
	RunID     uuid.UUID     `json:"runId"`
	Call      ModelCallStat `json:"call"`
}

// SseContextCompacted mirrors the SseContextCompacted schema.
type SseContextCompacted struct {
	RunID      *uuid.UUID            `json:"runId"`
	Compaction ContextCompactionStat `json:"compaction"`
}

// TaskNodeContextCompacted mirrors the TaskNodeContextCompacted schema.
type TaskNodeContextCompacted struct {
	TaskID     uuid.UUID             `json:"taskId"`
	NodeRunID  uuid.UUID             `json:"nodeRunId"`
	RunID      uuid.UUID             `json:"runId"`
	Compaction ContextCompactionStat `json:"compaction"`
}
