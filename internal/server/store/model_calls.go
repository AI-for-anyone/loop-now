package store

import (
	"context"
	"time"

	"github.com/google/uuid"

	"loop-now/internal/server/db"
)

// ModelCall is one model call of a run of a regular Agent or of a task turn, as the runtime's CLI reported it; a figure
// the CLI did not give is nil.
type ModelCall struct {
	AgentID uuid.UUID
	// RunOrTurn is the run, or the task turn, the call belongs to.
	RunOrTurn                                             uuid.UUID
	Seq                                                   int
	StartedAt, FirstTokenAt, EndedAt                      *time.Time
	Input, CacheRead, CacheWrite, Output, Context, Window *int64
}

// SaveModelCall keeps a call of a run (turn false) or of a task turn (turn true). A call kept before with the same
// seq gains the figures it lacked; figures it had stay unless the new report gives them again.
func (s *Store) SaveModelCall(ctx context.Context, c ModelCall, turn bool) error {
	owner := "run_id"
	if turn {
		owner = "task_turn_id"
	}
	_, err := s.Pool.Exec(ctx, `INSERT INTO model_calls (id, agent_id, `+owner+`, seq, started_at, first_token_at, ended_at, input, cache_read,
			cache_write, output, context, context_window)
		VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
		ON CONFLICT (`+owner+`, seq) WHERE `+owner+` IS NOT NULL DO UPDATE SET
			started_at = coalesce(excluded.started_at, model_calls.started_at),
			first_token_at = coalesce(excluded.first_token_at, model_calls.first_token_at),
			ended_at = coalesce(excluded.ended_at, model_calls.ended_at),
			input = coalesce(excluded.input, model_calls.input),
			cache_read = coalesce(excluded.cache_read, model_calls.cache_read),
			cache_write = coalesce(excluded.cache_write, model_calls.cache_write),
			output = coalesce(excluded.output, model_calls.output),
			context = coalesce(excluded.context, model_calls.context),
			context_window = coalesce(excluded.context_window, model_calls.context_window),
			updated_at = now()`,
		uuid.Must(uuid.NewV7()), c.AgentID, c.RunOrTurn, c.Seq, c.StartedAt, c.FirstTokenAt, c.EndedAt, c.Input, c.CacheRead,
		c.CacheWrite, c.Output, c.Context, c.Window)
	return err
}

const modelCallColumns = `agent_id, coalesce(run_id, task_turn_id), seq, started_at, first_token_at, ended_at, input, cache_read, cache_write,
	output, context, context_window`

func scanModelCall(row db.Scanner) (ModelCall, error) {
	var c ModelCall
	err := row.Scan(&c.AgentID, &c.RunOrTurn, &c.Seq, &c.StartedAt, &c.FirstTokenAt, &c.EndedAt, &c.Input, &c.CacheRead, &c.CacheWrite,
		&c.Output, &c.Context, &c.Window)
	return c, err
}

// ModelCalls returns the calls of a run or a task turn (whichever runOrTurn is) in order; empty when none were kept.
func (s *Store) ModelCalls(ctx context.Context, runOrTurn uuid.UUID) ([]ModelCall, error) {
	rows, err := s.Pool.Query(ctx, `SELECT `+modelCallColumns+` FROM model_calls WHERE run_id = $1 OR task_turn_id = $1 ORDER BY seq`, runOrTurn)
	if err != nil {
		return nil, err
	}
	out, err := db.CollectRows(rows, func(row db.CollectableRow) (ModelCall, error) { return scanModelCall(row) })
	if out == nil {
		out = []ModelCall{}
	}
	return out, err
}

// CallTotals are totals over the model calls of a conversation. Sums count only the calls that have what they need:
// DurationMs the calls with a start and an end, Context and CacheRead the calls with a context and a cache read count.
type CallTotals struct {
	Replies, Calls                 int
	DurationMs, Context, CacheRead *int64
}

// CallStats are the calls of a conversation's latest reply that has any (RunID nil when none has) and the totals over
// its replies.
type CallStats struct {
	RunID  *uuid.UUID
	Calls  []ModelCall
	Totals CallTotals
}

// agentConversationCalls selects the calls of the replies of the Agent's current session ($1 is the Agent): the runs
// whose message has the session's epoch.
const agentConversationCalls = `SELECT c.* FROM model_calls c
	JOIN runs r ON r.id = c.run_id
	JOIN conversation_messages m ON m.id = r.user_message_id
	WHERE c.agent_id = $1 AND c.run_id IS NOT NULL
		AND m.session_epoch = coalesce((SELECT epoch FROM agent_sessions WHERE agent_id = $1), 1)`

// nodeConversationCalls selects the calls of a task node's turns ($1 is the node run).
const nodeConversationCalls = `SELECT c.* FROM model_calls c JOIN task_turns t ON t.id = c.task_turn_id WHERE t.node_run_id = $1`

// AgentCallStats are the call figures of the Agent's current conversation (its current session).
func (s *Store) AgentCallStats(ctx context.Context, agentID uuid.UUID) (CallStats, error) {
	return s.callStats(ctx, agentConversationCalls, `SELECT c.run_id FROM (`+agentConversationCalls+`) c JOIN runs r ON r.id = c.run_id
		ORDER BY r.queued_at DESC, r.id DESC LIMIT 1`, agentID)
}

// NodeCallStats are the call figures of a task node's conversation (its turns).
func (s *Store) NodeCallStats(ctx context.Context, nodeRunID uuid.UUID) (CallStats, error) {
	return s.callStats(ctx, nodeConversationCalls, `SELECT c.task_turn_id FROM (`+nodeConversationCalls+`) c JOIN task_turns t ON t.id = c.task_turn_id
		ORDER BY t.queued_at DESC, t.id DESC LIMIT 1`, nodeRunID)
}

func (s *Store) callStats(ctx context.Context, calls, latest string, scope uuid.UUID) (CallStats, error) {
	out := CallStats{Calls: []ModelCall{}}
	err := s.Pool.QueryRow(ctx, `SELECT count(DISTINCT coalesce(run_id, task_turn_id)), count(*),
			sum(CASE WHEN started_at IS NOT NULL AND ended_at IS NOT NULL THEN max(ended_at - started_at, 0) / 1000 END),
			sum(CASE WHEN context IS NOT NULL AND cache_read IS NOT NULL THEN context END),
			sum(CASE WHEN context IS NOT NULL AND cache_read IS NOT NULL THEN cache_read END)
		FROM (`+calls+`)`, scope).Scan(&out.Totals.Replies, &out.Totals.Calls, &out.Totals.DurationMs, &out.Totals.Context, &out.Totals.CacheRead)
	if err != nil || out.Totals.Calls == 0 {
		return out, err
	}
	var run uuid.UUID
	if err := s.Pool.QueryRow(ctx, latest, scope).Scan(&run); err != nil {
		return out, err
	}
	out.RunID = &run
	out.Calls, err = s.ModelCalls(ctx, run)
	return out, err
}
