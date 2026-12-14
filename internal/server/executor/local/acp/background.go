package acp

import (
	"context"
	"encoding/json"
	"errors"
	"slices"
	"strings"
	"time"

	"loop-now/internal/server/executor/local/runturn"
)

// BackgroundObserver is an Observer that also hears of background tasks: Grok moves a terminal command to the
// background (_x.ai/task_backgrounded) and reports its end later (_x.ai/task_completed).
type BackgroundObserver interface {
	TaskStarted(t Task)
	TaskEnded(e TaskEnd)
}

// Task is a background task as the agent reports it.
type Task struct {
	ID, ToolCallID, Command, Description string
}

// TaskEnd is how it ended: its exit code and output when given; Killed when it was killed (_x.ai/task/kill, or the
// agent's own kill).
type TaskEnd struct {
	ID       string
	ExitCode *int64
	Output   *string
	Killed   bool
}

// SetSelfTurns sets where the prompts the agent runs by itself go (Grok runs one after a background task ended, with
// no prompt of the client open); about is the background task the agent says the prompt is about (Grok's
// task-completed-<task id>), empty when it says none. Nil drops them.
func (c *Client) SetSelfTurns(f func(about string) runturn.SelfTurn) {
	c.mu.Lock()
	c.selfTurns = f
	c.mu.Unlock()
}

// KillTask stops one background task of the session (Grok's _x.ai/task/kill); its end comes as usual. It reports false
// when the agent does not have the task (outcome not_found, as grok 2.0.5 answers; its other outcomes are killed and
// already_finished, whose end comes as usual).
func (c *Client) KillTask(ctx context.Context, sessionID, taskID string) (bool, error) {
	var out struct {
		Result *struct {
			Outcome string `json:"outcome"`
		} `json:"result"`
		Error *string `json:"error"`
	}
	if err := c.Call(ctx, "_x.ai/task/kill", map[string]any{"sessionId": sessionID, "taskId": taskID}, &out); err != nil {
		return false, err
	}
	if out.Error != nil && *out.Error != "" {
		return false, errors.New("acp: the agent did not kill task " + taskID + ": " + *out.Error)
	}
	return out.Result == nil || out.Result.Outcome != "not_found", nil
}

// xai handles the agent's _x.ai notifications that matter: background tasks starting and ending, a prompt the agent
// begins by itself (_x.ai/queue/changed with a running prompt while no prompt of the client is open) and its end
// (turn_completed, with its usage), and a compaction it did by itself (auto_compact_completed, with the context before
// and after).
func (c *Client) xai(method string, params json.RawMessage) {
	var p struct {
		SessionID       string          `json:"sessionId"`
		RunningPromptID *string         `json:"runningPromptId"`
		Update          json.RawMessage `json:"update"`
	}
	if json.Unmarshal(params, &p) != nil {
		return
	}
	var u struct {
		SessionUpdate string `json:"sessionUpdate"`
		ToolCallID    string `json:"tool_call_id"`
		TaskID        string `json:"task_id"`
		Command       string `json:"command"`
		Description   string `json:"description"`
		PromptID      string `json:"prompt_id"`
		StopReason    string `json:"stop_reason"`
		TokensBefore  *int64 `json:"tokens_before"`
		TokensAfter   *int64 `json:"tokens_after"`
		Snapshot      *struct {
			TaskID           string  `json:"task_id"`
			Output           *string `json:"output"`
			ExitCode         *int64  `json:"exit_code"`
			ExplicitlyKilled bool    `json:"explicitly_killed"`
		} `json:"task_snapshot"`
	}
	_ = json.Unmarshal(p.Update, &u)
	c.mu.Lock()
	obs, session := c.observer, c.session
	c.mu.Unlock()
	if session != "" && p.SessionID != session {
		return // a sub-agent's own session
	}
	bo, _ := obs.(BackgroundObserver)
	switch {
	case method == "_x.ai/task_backgrounded" && u.TaskID != "":
		if bo != nil {
			bo.TaskStarted(Task{ID: u.TaskID, ToolCallID: u.ToolCallID, Command: u.Command, Description: u.Description})
		}
	case method == "_x.ai/task_completed" && u.Snapshot != nil:
		if bo != nil {
			bo.TaskEnded(TaskEnd{ID: u.Snapshot.TaskID, ExitCode: u.Snapshot.ExitCode, Output: u.Snapshot.Output, Killed: u.Snapshot.ExplicitlyKilled})
		}
	case method == "_x.ai/queue/changed" && p.RunningPromptID != nil && *p.RunningPromptID != "":
		c.mu.Lock()
		mine := c.turn != nil && c.turn.self == ""
		c.mu.Unlock()
		if mine {
			c.ownPrompt(*p.RunningPromptID)
		} else {
			c.beginSelfTurn(p.SessionID, *p.RunningPromptID)
		}
	case method == "_x.ai/session_notification" && u.SessionUpdate == "turn_completed" && u.PromptID != "":
		c.endSelfTurn(u.PromptID, u.StopReason, p.Update)
	case method == "_x.ai/session_notification" && u.SessionUpdate == "auto_compact_completed":
		if co, ok := obs.(runturn.CompactionObserver); ok {
			c.mu.Lock()
			inTurn := c.turn != nil
			c.mu.Unlock()
			co.Compaction(runturn.Compaction{Reason: runturn.CompactionAuto, TokensBefore: u.TokensBefore, TokensAfter: u.TokensAfter}, inTurn)
		}
	}
}

// ownPrompt remembers an id the agent gave one of the client's prompts.
func (c *Client) ownPrompt(id string) {
	if id == "" {
		return
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	if slices.Contains(c.ours, id) {
		return
	}
	c.ours = append(c.ours, id)
	if len(c.ours) > 16 {
		c.ours = c.ours[1:]
	}
}

// beginSelfTurn opens a turn for a prompt the agent runs by itself, when no prompt of the client is open.
func (c *Client) beginSelfTurn(sessionID, promptID string) {
	c.mu.Lock()
	hook := c.selfTurns
	open := c.turn != nil || c.closed || hook == nil || slices.Contains(c.ours, promptID)
	c.mu.Unlock()
	if open {
		return
	}
	about, _ := strings.CutPrefix(promptID, "task-completed-")
	if about == promptID {
		about = ""
	}
	st := hook(about)
	t := &turn{sessionID: sessionID, sink: st, done: make(chan struct{}), changed: make(chan struct{}, 1), tools: map[string]openTool{},
		self: promptID, end: st.End, calls: runturn.NewQuietCalls(st, nil)}
	c.mu.Lock()
	if c.turn != nil {
		c.mu.Unlock()
		st.End(runturn.Result{Outcome: runturn.OutcomeCompleted})
		return
	}
	c.turn = t
	c.mu.Unlock()
	go c.followOwnReply(t)
}

// endSelfTurn ends the agent's own prompt promptID at its turn_completed, reporting its usage.
func (c *Client) endSelfTurn(promptID, stopReason string, update json.RawMessage) {
	c.mu.Lock()
	t := c.turn
	if t == nil || t.self != promptID {
		c.mu.Unlock()
		return
	}
	c.turn = nil
	obs := c.observer
	c.mu.Unlock()
	if u, ok := parseUsage(update); ok && obs != nil {
		if u.StopReason == "" {
			u.StopReason = stopReason
		}
		obs.Usage(u)
	}
	switch {
	case stopReason == "cancelled":
		t.finish(runturn.OutcomeAborted, "", "")
	case strings.HasPrefix(stopReason, "refusal"):
		t.finish(runturn.OutcomeFailed, "runtime_error", "The agent refused to answer.")
	default:
		t.finish(runturn.OutcomeCompleted, "", "")
	}
}

// bgTool is a tool call that went on in the background when its prompt ended: its end goes to that prompt's sink.
type bgTool struct {
	id, name, command, sessionID string
	sink                         runturn.Sink
}

// handOver moves the tools of a turn that ended normally that go on in the background (Background.Holds) to the
// client, reporting each as a background task; the other open tools are closed with the turn. The turn is a prompt of
// the client's or a reply the agent gave by itself: agy starts commands in its own replies too.
func (c *Client) handOver(t *turn) {
	bg := c.o.Background
	if bg == nil {
		return
	}
	t.mu.Lock()
	var moved []*bgTool
	for id, tool := range t.tools {
		if tool.holds {
			moved = append(moved, &bgTool{id: id, name: tool.name, command: tool.command, sessionID: t.sessionID, sink: t.sink})
			delete(t.tools, id)
		}
	}
	t.mu.Unlock()
	if len(moved) == 0 {
		return
	}
	c.mu.Lock()
	for _, b := range moved {
		c.background[b.id] = b
	}
	obs := c.observer
	c.mu.Unlock()
	if bo, ok := obs.(BackgroundObserver); ok {
		for _, b := range moved {
			bo.TaskStarted(Task{ID: b.id, ToolCallID: b.id, Command: b.command})
		}
	}
}

// backgroundEnded ends a tool running in the background when the agent reports its end: on the prompt that started it,
// and as the end of its background task, with the exit code and output agy gives in rawOutput. False when the update is
// not about one.
func (c *Client) backgroundEnded(u sessionUpdate) bool {
	c.mu.Lock()
	b := c.background[u.ToolCallID]
	delete(c.background, u.ToolCallID)
	obs := c.observer
	c.mu.Unlock()
	if b == nil {
		return false
	}
	var out struct {
		Output   *string `json:"output"`
		ExitCode *int64  `json:"exit_code"`
	}
	_ = json.Unmarshal(u.RawOutput, &out)
	failed := u.Status == "failed" || out.ExitCode != nil && *out.ExitCode != 0
	b.sink.ToolEnded(b.id, b.name, failed)
	if bo, ok := obs.(BackgroundObserver); ok {
		bo.TaskEnded(TaskEnd{ID: b.id, ExitCode: out.ExitCode, Output: out.Output})
	}
	return true
}

// ownReply returns the turn an update belongs to: the one open, else, with Background, a reply the agent begins by
// itself (its first message or tool call with no turn open), which then stays open until Settle after its usage_update.
func (c *Client) ownReply(u sessionUpdate) *turn {
	c.mu.Lock()
	t, hook, session := c.turn, c.selfTurns, c.session
	begins := t == nil && hook != nil && !c.closed && c.o.Background != nil && u.SessionID == session &&
		(u.Kind == "agent_message_chunk" || u.Kind == "agent_thought_chunk" || u.Kind == "tool_call")
	c.mu.Unlock()
	if !begins {
		return t
	}
	st := hook("")
	nt := &turn{sessionID: u.SessionID, sink: st, done: make(chan struct{}), changed: make(chan struct{}, 1), tools: map[string]openTool{},
		self: ownReply, end: st.End, calls: runturn.NewQuietCalls(st, nil)}
	c.mu.Lock()
	if c.turn != nil {
		t = c.turn
		c.mu.Unlock()
		st.End(runturn.Result{Outcome: runturn.OutcomeCompleted})
		return t
	}
	c.turn = nt
	c.mu.Unlock()
	go c.followOwnReply(nt)
	return nt
}

// selfQuietLimit ends a prompt the agent runs by itself (which ends with its turn_completed) once nothing has come
// for this long, so a lost end does not keep the client's next prompt waiting for good.
const selfQuietLimit = 10 * time.Minute

// followOwnReply ends a turn the agent runs by itself when it does not end otherwise: a reply with no prompt (ownReply)
// Settle after its usage_update with nothing more, or ReplyQuietLimit after its last message; a prompt of its own
// selfQuietLimit after its last message. Such an end is a normal one: its commands still running go on in the
// background (handOver), reported before the turn's end so that they belong to the run that records it.
func (c *Client) followOwnReply(t *turn) {
	quietLimit, settle := selfQuietLimit, time.Duration(0)
	if bg := c.o.Background; bg != nil && t.self == ownReply {
		quietLimit, settle = bg.ReplyQuietLimit, bg.Settle
	}
	timer := time.NewTimer(quietLimit)
	defer timer.Stop()
	for {
		select {
		case <-t.changed:
			t.mu.Lock()
			wait := quietLimit
			if t.usageSeen && t.self == ownReply {
				wait = settle
			}
			t.mu.Unlock()
			timer.Reset(wait)
		case <-timer.C:
			c.handOver(t) // while the turn is still open: an end that comes meanwhile then finds its command
			c.mu.Lock()
			if c.turn == t {
				c.turn = nil
			}
			c.mu.Unlock()
			t.finish(runturn.OutcomeCompleted, "", "")
			return
		case <-t.done:
			return
		}
	}
}

// CancelBackground ends the session's commands running in the background with session/cancel (Antigravity's only
// means; it ends all of them and says nothing about them): each is closed without a result on the prompt that started
// it and reported killed. With a turn open it refuses: the cancel would stop that turn too.
func (c *Client) CancelBackground(sessionID string) error {
	c.mu.Lock()
	if c.turn != nil {
		c.mu.Unlock()
		return errors.New("acp: a reply is in progress; its background commands cannot be stopped on their own")
	}
	c.mu.Unlock()
	if err := c.notify("session/cancel", map[string]any{"sessionId": sessionID}); err != nil {
		return err
	}
	c.backgroundCancelled(sessionID)
	return nil
}

// backgroundCancelled ends the session's background commands after a session/cancel (which ends them without a word).
func (c *Client) backgroundCancelled(sessionID string) {
	if c.o.Background == nil {
		return
	}
	c.mu.Lock()
	var ended []*bgTool
	for id, b := range c.background {
		if b.sessionID == sessionID {
			ended = append(ended, b)
			delete(c.background, id)
		}
	}
	obs := c.observer
	c.mu.Unlock()
	bo, _ := obs.(BackgroundObserver)
	for _, b := range ended {
		if s, ok := b.sink.(interface{ ToolNoResult(id, name string) }); ok {
			s.ToolNoResult(b.id, b.name)
		}
		if bo != nil {
			bo.TaskEnded(TaskEnd{ID: b.id, Killed: true})
		}
	}
}
