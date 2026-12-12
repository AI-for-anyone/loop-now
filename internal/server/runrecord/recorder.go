// Package runrecord handles run records and usage: it receives the events and usage reported by the executor and writes
// them to the database (a failed write is only logged and does not affect the run), and it serves the timeline, usage
// statistics and anomaly list queries.
package runrecord

import (
	"context"
	"log/slog"
	"time"

	"github.com/google/uuid"

	"loop-now/internal/server/apitypes"
	"loop-now/internal/server/executor"
	"loop-now/internal/server/store"
)

// writeTimeout is the maximum time for writing one record, so a database problem cannot hold up the executor's reader
// goroutine.
const writeTimeout = 5 * time.Second

// Recorder implements executor.Observer.
type Recorder struct {
	Store *store.Store
	Log   *slog.Logger
	// StatusChanged is called after the Agent's process state changes, to push the overview; may be nil.
	StatusChanged func(agentID uuid.UUID)
	// BackgroundChanged is called after a background task of the Agent was kept (it started, ended or a stop was asked
	// for), with the run that started it; may be nil.
	BackgroundChanged func(agentID, runID uuid.UUID)
	// CallChanged is called after a model call of a run of the Agent was kept, with the call as kept; may be nil.
	CallChanged func(agentID, runID uuid.UUID, c store.ModelCall)
	// Compacted is called after a compaction of the Agent's context that succeeded was kept, with the run it happened
	// in (nil between runs); may be nil.
	Compacted func(agentID uuid.UUID, runID *uuid.UUID, c store.ContextCompaction)
}

var (
	_ executor.Observer     = (*Recorder)(nil)
	_ executor.CallObserver = (*Recorder)(nil)
)

// ModelCall implements executor.CallObserver: the call is kept on its run and CallChanged hears of it.
func (r *Recorder) ModelCall(agentID, runID uuid.UUID, c executor.ModelCall) {
	ctx, cancel := context.WithTimeout(context.Background(), writeTimeout)
	defer cancel()
	call := StoredModelCall(agentID, runID, c)
	if err := r.Store.SaveModelCall(ctx, call, false); err != nil {
		r.Log.Warn("failed to keep a model call", "agentId", agentID, "runId", runID, "seq", c.Seq, "err", err)
		return
	}
	if r.CallChanged != nil {
		r.CallChanged(agentID, runID, call)
	}
}

// StoredModelCall is a call the executor reported, as the store keeps it.
func StoredModelCall(agentID, runID uuid.UUID, c executor.ModelCall) store.ModelCall {
	return store.ModelCall{AgentID: agentID, RunOrTurn: runID, Seq: c.Seq, Provider: c.Provider, ModelID: c.ModelID, StartedAt: c.StartedAt,
		FirstTokenAt: c.FirstTokenAt, EndedAt: c.EndedAt,
		Input: c.Input, CacheRead: c.CacheRead, CacheWrite: c.CacheWrite, Output: c.Output, Context: c.Context, Window: c.Window}
}

// CallStats are the call figures of the Agent's current conversation; not found when the Agent does not exist.
func (s *Service) CallStats(ctx context.Context, agentID uuid.UUID) (apitypes.CallStats, error) {
	if _, err := s.Store.GetAgent(ctx, agentID); err != nil {
		return apitypes.CallStats{}, err
	}
	stats, err := s.Store.AgentCallStats(ctx, agentID)
	if err != nil {
		return apitypes.CallStats{}, err
	}
	return apitypes.FromCallStats(stats), nil
}

// Event implements executor.Observer: a compaction that succeeded is also said (Compacted).
func (r *Recorder) Event(agentID uuid.UUID, runID *uuid.UUID, e executor.Event) {
	ctx, cancel := context.WithTimeout(context.Background(), writeTimeout)
	defer cancel()
	// Kept in microseconds: what is said is what call-stats read back.
	at := e.At
	if at.IsZero() {
		at = time.Now()
	}
	at = at.Truncate(time.Microsecond)
	err := r.Store.AddEvent(ctx, store.LifecycleEvent{AgentID: agentID, RunID: runID, Type: e.Type, At: at, Data: e.Data})
	if err != nil {
		r.Log.Warn("failed to write the run record", "agentId", agentID, "runId", runID, "type", e.Type, "err", err)
		return
	}
	if e.Type != store.EventContextCompaction || r.Compacted == nil {
		return
	}
	if c, ok := store.ContextCompactionOf(at, e.Data); ok {
		r.Compacted(agentID, runID, c)
	}
}

// Usage implements executor.Observer.
func (r *Recorder) Usage(agentID uuid.UUID, runID *uuid.UUID, u executor.Usage) {
	ctx, cancel := context.WithTimeout(context.Background(), writeTimeout)
	defer cancel()
	err := r.Store.AddUsage(ctx, store.UsageRecord{AgentID: agentID, RunID: runID, Kind: u.Kind, Provider: u.Provider, Model: u.Model,
		ResponseModel: u.ResponseModel, StopReason: u.StopReason, Input: u.Input, Output: u.Output, CacheRead: u.CacheRead,
		CacheWrite: u.CacheWrite, Reasoning: u.Reasoning, DurationMs: u.DurationMs, Calls: u.Calls, CallContext: u.Context})
	if err != nil {
		r.Log.Warn("failed to write usage", "agentId", agentID, "runId", runID, "kind", u.Kind, "err", err)
	}
}

// ProcessChanged implements executor.Observer.
func (r *Recorder) ProcessChanged(agentID uuid.UUID) {
	if r.StatusChanged != nil {
		r.StatusChanged(agentID)
	}
}
