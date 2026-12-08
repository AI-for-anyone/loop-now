package store

import (
	"context"
	"errors"
	"time"

	"github.com/google/uuid"

	"loop-now/internal/server/db"
)

// ModelCall is one model call of a run of a regular Agent or of a task turn, as the runtime's CLI reported it; a figure
// the CLI did not give is nil.
type ModelCall struct {
	AgentID uuid.UUID
	// RunOrTurn is the run, or the task turn, the call belongs to.
	RunOrTurn uuid.UUID
	Seq       int
	// Provider and ModelID are the model the reply was sent with; empty when not known.
	Provider, ModelID                                     string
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
			cache_write, output, context, context_window, provider, model_id)
		VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, nullif($14, ''), nullif($15, ''))
		ON CONFLICT (`+owner+`, seq) WHERE `+owner+` IS NOT NULL DO UPDATE SET
			provider = coalesce(excluded.provider, model_calls.provider),
			model_id = coalesce(excluded.model_id, model_calls.model_id),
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
		c.CacheWrite, c.Output, c.Context, c.Window, c.Provider, c.ModelID)
	return err
}

const modelCallColumns = `agent_id, coalesce(run_id, task_turn_id), seq, coalesce(provider, ''), coalesce(model_id, ''), started_at, first_token_at,
	ended_at, input, cache_read, cache_write, output, context, context_window`

func scanModelCall(row db.Scanner) (ModelCall, error) {
	var c ModelCall
	err := row.Scan(&c.AgentID, &c.RunOrTurn, &c.Seq, &c.Provider, &c.ModelID, &c.StartedAt, &c.FirstTokenAt, &c.EndedAt, &c.Input, &c.CacheRead,
		&c.CacheWrite, &c.Output, &c.Context, &c.Window)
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

// CallTotals are totals over the replies of a conversation that reached their runtime: Calls counts, for each reply,
// the larger of the calls its runtime reported and the calls kept (a reply still going has kept calls it has not reported
// yet); DurationMs is summed in microseconds, then rounded; the sums count only the kept calls that
// have what they need: DurationMs the calls with a start and an end, Context and CacheRead the calls with a context and
// a cache read count.
type CallTotals struct {
	Replies, Calls                 int
	DurationMs, Context, CacheRead *int64
}

// CallStats are the calls of a conversation's latest reply that reached its runtime (RunID nil when none has; its calls
// may be none), how many calls its runtime reported (nil when it gives no count), the latest call of the conversation
// that gave its context, and the totals over its replies.
type CallStats struct {
	RunID           *uuid.UUID
	Calls           []ModelCall
	ReportedCalls   *int64
	LastContextCall *ModelCall
	Totals          CallTotals
}

// callScope is a conversation: replies selects the id and queue time of its replies that reached their runtime ($1 is
// the Agent or the node run); owner is the column of model_calls and usage_records that names a reply.
type callScope struct {
	replies, owner string
}

// agentCalls is the Agent's current session: its runs that reached the runtime whose message has the session's epoch.
var agentCalls = callScope{owner: "run_id", replies: `SELECT r.id, r.queued_at FROM runs r JOIN conversation_messages m ON m.id = r.user_message_id
	WHERE r.agent_id = $1 AND r.running_at IS NOT NULL AND m.session_epoch = coalesce((SELECT epoch FROM agent_sessions WHERE agent_id = $1), 1)`}

// nodeCalls is a task node's turns that started.
var nodeCalls = callScope{owner: "task_turn_id", replies: `SELECT t.id, t.queued_at FROM task_turns t WHERE t.node_run_id = $1 AND t.started_at IS NOT NULL`}

// AgentCallStats are the call figures of the Agent's current conversation (its current session).
func (s *Store) AgentCallStats(ctx context.Context, agentID uuid.UUID) (CallStats, error) {
	return s.callStats(ctx, agentCalls, agentID)
}

// NodeCallStats are the call figures of a task node's conversation (its turns).
func (s *Store) NodeCallStats(ctx context.Context, nodeRunID uuid.UUID) (CallStats, error) {
	return s.callStats(ctx, nodeCalls, nodeRunID)
}

func (s *Store) callStats(ctx context.Context, sc callScope, scope uuid.UUID) (CallStats, error) {
	out := CallStats{Calls: []ModelCall{}}
	o := sc.owner
	// Per reply: the calls kept and the calls its runtime reported (assistant usage records that give a count).
	perReply := `WITH replies AS (` + sc.replies + `),
		kept AS (SELECT ` + o + ` AS id, count(*) AS n FROM model_calls WHERE ` + o + ` IN (SELECT id FROM replies) GROUP BY ` + o + `),
		reported AS (SELECT ` + o + ` AS id, sum(calls) AS n FROM usage_records
			WHERE ` + o + ` IN (SELECT id FROM replies) AND kind = 'assistant' AND calls IS NOT NULL GROUP BY ` + o + `)`
	err := s.Pool.QueryRow(ctx, perReply+`
		SELECT count(*), coalesce(sum(max(coalesce(reported.n, 0), coalesce(kept.n, 0))), 0) FROM replies
			LEFT JOIN kept ON kept.id = replies.id LEFT JOIN reported ON reported.id = replies.id`, scope).Scan(&out.Totals.Replies, &out.Totals.Calls)
	if err != nil || out.Totals.Replies == 0 {
		return out, err
	}
	err = s.Pool.QueryRow(ctx, `WITH replies AS (`+sc.replies+`)
		SELECT (sum(CASE WHEN c.started_at IS NOT NULL AND c.ended_at IS NOT NULL THEN max(c.ended_at - c.started_at, 0) END) + 500) / 1000,
			sum(CASE WHEN c.context IS NOT NULL AND c.cache_read IS NOT NULL THEN c.context END),
			sum(CASE WHEN c.context IS NOT NULL AND c.cache_read IS NOT NULL THEN c.cache_read END)
		FROM model_calls c JOIN replies ON replies.id = c.`+o, scope).Scan(&out.Totals.DurationMs, &out.Totals.Context, &out.Totals.CacheRead)
	if err != nil {
		return out, err
	}
	var run uuid.UUID
	if err := s.Pool.QueryRow(ctx, perReply+`
		SELECT replies.id, reported.n FROM replies LEFT JOIN reported ON reported.id = replies.id
		ORDER BY replies.queued_at DESC, replies.id DESC LIMIT 1`, scope).Scan(&run, &out.ReportedCalls); err != nil {
		return out, err
	}
	out.RunID = &run
	if out.Calls, err = s.ModelCalls(ctx, run); err != nil {
		return out, err
	}
	last, err := scanModelCall(s.Pool.QueryRow(ctx, `WITH replies AS (`+sc.replies+`)
		SELECT c.agent_id, coalesce(c.run_id, c.task_turn_id), c.seq, coalesce(c.provider, ''), coalesce(c.model_id, ''), c.started_at,
			c.first_token_at, c.ended_at, c.input, c.cache_read, c.cache_write, c.output, c.context, c.context_window FROM model_calls c JOIN replies ON replies.id = c.`+o+`
		WHERE c.context IS NOT NULL ORDER BY replies.queued_at DESC, replies.id DESC, c.seq DESC LIMIT 1`, scope))
	switch {
	case err == nil:
		out.LastContextCall = &last
	case !errors.Is(err, db.ErrNoRows):
		return out, err
	}
	return out, nil
}
