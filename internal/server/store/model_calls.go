package store

import (
	"context"
	"encoding/json"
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
// that gave its context, the latest compaction of its context after that call (nil when none), and the totals over its
// replies.
type CallStats struct {
	RunID           *uuid.UUID
	Calls           []ModelCall
	ReportedCalls   *int64
	LastContextCall *ModelCall
	Compaction      *ContextCompaction
	Totals          CallTotals
}

// ContextCompaction is a compaction of a conversation's context that succeeded, as its run record has it (an
// EventContextCompaction): Reason is manual, auto or Pi's own; the counts are nil when the CLI gave none.
type ContextCompaction struct {
	At                        time.Time
	Reason                    string
	TokensBefore, TokensAfter *int64
}

// ContextCompactionOf reads a compaction from the data of an EventContextCompaction; false when the event is not one
// that succeeded.
func ContextCompactionOf(at time.Time, data map[string]any) (ContextCompaction, bool) {
	if data["result"] != "succeeded" {
		return ContextCompaction{}, false
	}
	c := ContextCompaction{At: at}
	c.Reason, _ = data["reason"].(string)
	count := func(key string) *int64 {
		var n int64
		switch v := data[key].(type) {
		case int64:
			n = v
		case int:
			n = int64(v)
		case float64:
			n = int64(v)
		default:
			return nil
		}
		return &n
	}
	c.TokensBefore, c.TokensAfter = count("tokensBefore"), count("estimatedTokensAfter")
	return c, true
}

// callScope is a conversation: replies selects the id and queue time of its replies that reached their runtime ($1 is
// the Agent or the node run); owner is the column of model_calls and usage_records that names a reply; compactions
// selects the conversation's compaction events (lifecycle_events e, $1 as above); began selects when the conversation
// began (NULL when it has been the same from the start; empty: never begins anew).
type callScope struct {
	replies, owner, compactions, began string
}

// agentCalls is the Agent's current session: its runs that reached the runtime whose message has the session's epoch.
// Its compactions are the Agent's own, in a reply, a /compact run or between them; the events of task turns it works
// in are the task's (they name the task). A new or resumed session (its session.reset) begins it anew.
var agentCalls = callScope{owner: "run_id", replies: `SELECT r.id, r.queued_at FROM runs r JOIN conversation_messages m ON m.id = r.user_message_id
	WHERE r.agent_id = $1 AND r.running_at IS NOT NULL AND m.session_epoch = coalesce((SELECT epoch FROM agent_sessions WHERE agent_id = $1), 1)`,
	compactions: `SELECT e.at, e.data FROM lifecycle_events e WHERE e.agent_id = $1 AND e.task_id IS NULL AND e.task_turn_id IS NULL`,
	began:       `SELECT max(at) FROM lifecycle_events WHERE agent_id = $1 AND type = '` + EventSessionReset + `' AND task_id IS NULL`}

// nodeCalls is a task node's turns that started, and the compactions in them (events of its instance's Agent, which
// name the turn).
var nodeCalls = callScope{owner: "task_turn_id", replies: `SELECT t.id, t.queued_at FROM task_turns t WHERE t.node_run_id = $1 AND t.started_at IS NOT NULL`,
	compactions: `SELECT e.at, e.data FROM lifecycle_events e WHERE e.agent_id IN (SELECT i.agent_id FROM task_turns t
		JOIN task_instances i ON i.id = t.runtime_id WHERE t.node_run_id = $1) AND e.task_turn_id IN (SELECT id FROM task_turns WHERE node_run_id = $1)`}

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
	if err != nil {
		return out, err
	}
	if out.Totals.Replies == 0 {
		// No reply yet (a session just imported or resumed): a compaction is still the latest word on the context.
		out.Compaction, err = s.compactionSince(ctx, sc, scope, nil)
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
	// The last call's mark is when it was under way: its first output, else its end (its start may come before a
	// compaction that ended just before it, as the tool result it follows), else when it was kept.
	var last ModelCall
	var mark time.Time
	err = s.Pool.QueryRow(ctx, `WITH replies AS (`+sc.replies+`)
		SELECT c.agent_id, coalesce(c.run_id, c.task_turn_id), c.seq, coalesce(c.provider, ''), coalesce(c.model_id, ''), c.started_at,
			c.first_token_at, c.ended_at, c.input, c.cache_read, c.cache_write, c.output, c.context, c.context_window,
			coalesce(c.first_token_at, c.ended_at, c.started_at, c.updated_at) FROM model_calls c JOIN replies ON replies.id = c.`+o+`
		WHERE c.context IS NOT NULL ORDER BY replies.queued_at DESC, replies.id DESC, c.seq DESC LIMIT 1`, scope).Scan(&last.AgentID, &last.RunOrTurn,
		&last.Seq, &last.Provider, &last.ModelID, &last.StartedAt, &last.FirstTokenAt, &last.EndedAt, &last.Input, &last.CacheRead, &last.CacheWrite,
		&last.Output, &last.Context, &last.Window, &mark)
	switch {
	case errors.Is(err, db.ErrNoRows):
		// No call has given a context: a compaction is the only word on it (the CLI's count after it, if any).
		out.Compaction, err = s.compactionSince(ctx, sc, scope, nil)
		return out, err
	case err != nil:
		return out, err
	}
	out.LastContextCall = &last
	// A compaction that succeeded after it: no call has given the context since.
	out.Compaction, err = s.compactionSince(ctx, sc, scope, &mark)
	return out, err
}

// compactionSince is the conversation's latest compaction that succeeded after the moment given, or, with none given,
// since the conversation began; nil when there is none.
func (s *Store) compactionSince(ctx context.Context, sc callScope, scope uuid.UUID, after *time.Time) (*ContextCompaction, error) {
	if after == nil && sc.began != "" {
		if err := s.Pool.QueryRow(ctx, sc.began, scope).Scan(&after); err != nil {
			return nil, err
		}
	}
	query := sc.compactions + ` AND e.type = '` + EventContextCompaction + `' AND e.data ->> 'result' = 'succeeded'`
	args := []any{scope}
	if after != nil {
		query += ` AND e.at > $2`
		args = append(args, *after)
	}
	var at time.Time
	var raw []byte
	err := s.Pool.QueryRow(ctx, `SELECT * FROM (`+query+`) e ORDER BY e.at DESC LIMIT 1`, args...).Scan(&at, &raw)
	switch {
	case errors.Is(err, db.ErrNoRows):
		return nil, nil
	case err != nil:
		return nil, err
	}
	var data map[string]any
	if err := json.Unmarshal(raw, &data); err != nil {
		return nil, err
	}
	c, ok := ContextCompactionOf(at, data)
	if !ok {
		return nil, nil
	}
	return &c, nil
}
