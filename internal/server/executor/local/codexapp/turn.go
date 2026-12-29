package codexapp

import (
	"context"
	"encoding/json"
	"errors"
	"strings"
	"sync"
	"time"

	"loop-now/internal/server/executor"
	"loop-now/internal/server/executor/local/runturn"
	"loop-now/internal/server/messageimage"
)

// TurnOptions are the settings of one turn. Model, effort and service tier are sent with every turn: Codex keeps a
// turn's overrides for the turns after it.
type TurnOptions struct {
	ThreadID string
	Model    string
	// Effort is the reasoning effort; empty leaves the model's default.
	Effort string
	// ServiceTier is the speed (default is Standard); empty leaves the thread's.
	ServiceTier string
	Images      []messageimage.Content
	// Skills are the Skills the message names ($<name>), sent beside its text as Codex's own composer does.
	Skills []Skill
}

// TurnError is the error a failed turn reports.
type TurnError struct {
	Message        string          `json:"message"`
	CodexErrorInfo json.RawMessage `json:"codexErrorInfo"`
}

// Kind returns the error's kind (codexErrorInfo): a plain value such as unauthorized or usageLimitExceeded, or the
// name of an object variant such as httpConnectionFailed; empty when there is none.
func (e TurnError) Kind() string {
	var s string
	if json.Unmarshal(e.CodexErrorInfo, &s) == nil {
		return s
	}
	var m map[string]json.RawMessage
	if json.Unmarshal(e.CodexErrorInfo, &m) == nil {
		for k := range m {
			return k
		}
	}
	return ""
}

// turn is a turn in progress: one turn of Codex, or, for a goal, the turns Codex runs by itself while the goal stays
// active. Its fields are guarded by mu: notifications arrive on the reader goroutine, Interrupt on another.
type turn struct {
	c        *Client
	sink     runturn.Sink
	threadID string
	done     chan struct{}

	mu sync.Mutex
	// id is the turn of Codex in progress, the one turn/interrupt must name: the latest turn/started's (a review runs an
	// inner turn of another id), else the request's answer's; empty for a goal between Codex's turns.
	id string
	// ran reports that Codex started a turn of this one (so the thread is saved); sent that its request went out.
	ran             bool
	sent            bool
	interruptWanted bool
	// interruptedID is the turn an interrupt was sent for.
	interruptedID string
	finished      bool
	// goal: this follows the thread's goal (see Client.RunGoal). goalSet reports that Codex answered the request that
	// set it, goalStatus is its status since then, grace waits for Codex's next turn and pausing reports that a stop
	// asked Codex to pause the goal. Until Codex has answered that (unpaused), the turn does not end: held is how it
	// will, once it is over.
	goal        bool
	goalSet     bool
	goalStatus  string
	grace       *time.Timer
	pausing     bool
	unpaused    bool
	held        *runturn.Result
	result      runturn.Result
	text        strings.Builder
	lastMessage string          // the agent message item text was last streamed for
	streamed    map[string]bool // agent message items that streamed deltas
	tools       map[string]string
	commands    map[string]Command // command items in progress, by item id
	// calls times the model calls of this turn (nil until its request goes out).
	calls    *runturn.Calls
	targeted map[string]bool // items whose target was reported
	failure  *TurnError
	// compact: the turn compacts the thread because the client asked (thread/compact/start); set before it starts.
	// compacted: Codex said in it that it compacted the thread.
	compact, compacted bool
}

// Turn sends one message (turn/start) and waits until the turn ends (turn/completed). It returns ErrExited when the
// process has already exited; when the process exits during the turn the result is failed with runtime_exited. When
// ctx ends it stops waiting.
func (c *Client) Turn(ctx context.Context, text string, o TurnOptions, sink runturn.Sink) (runturn.Result, error) {
	input := []map[string]any{{"type": "text", "text": text}}
	for _, img := range o.Images {
		input = append(input, map[string]any{"type": "image", "url": "data:" + img.MimeType + ";base64," + img.Data})
	}
	for _, sk := range o.Skills {
		input = append(input, map[string]any{"type": "skill", "name": sk.Name, "path": sk.Path})
	}
	params := map[string]any{"threadId": o.ThreadID, "input": input}
	if o.Model != "" {
		params["model"] = o.Model
	}
	if o.Effort != "" {
		params["effort"] = o.Effort
	}
	if o.ServiceTier != "" {
		params["serviceTier"] = o.ServiceTier
	}
	return c.runTurn(ctx, c.newTurn(o.ThreadID, sink), "turn/start", params)
}

// Compact compacts the thread's context (thread/compact/start); Codex runs it as a turn. It succeeds only when Codex
// said it compacted the thread (its contextCompaction item, or the older thread/compacted): a turn that ended or
// stopped without either is a failure, not a compaction.
func (c *Client) Compact(ctx context.Context, threadID string) (runturn.Result, error) {
	t := c.newTurn(threadID, nil)
	t.compact = true
	r, err := c.runTurn(ctx, t, "thread/compact/start", map[string]any{"threadId": threadID})
	if err != nil || r.Outcome == runturn.OutcomeFailed {
		return r, err
	}
	t.mu.Lock()
	compacted := t.compacted
	t.mu.Unlock()
	switch {
	case compacted:
		return runturn.Result{Outcome: runturn.OutcomeCompleted}, nil
	case r.Outcome == runturn.OutcomeAborted:
		return runturn.Result{Outcome: runturn.OutcomeFailed, ErrorCode: executor.ErrRuntimeError, ErrorMessage: "Codex stopped the compaction before it compacted the conversation."}, nil
	}
	return runturn.Result{Outcome: runturn.OutcomeFailed, ErrorCode: executor.ErrRuntimeError, ErrorMessage: "Codex ended the compaction without compacting the conversation."}, nil
}

// ReviewTarget is what a review looks at: the uncommitted changes (Type uncommittedChanges), the changes against a base
// branch (baseBranch, Branch), a commit (commit, SHA) or what the instructions say (custom, Instructions).
type ReviewTarget struct {
	Type, Branch, SHA, Instructions string
}

func (r ReviewTarget) params() map[string]any {
	out := map[string]any{"type": r.Type}
	switch r.Type {
	case "baseBranch":
		out["branch"] = r.Branch
	case "commit":
		out["sha"] = r.SHA
	case "custom":
		out["instructions"] = r.Instructions
	}
	return out
}

// Review runs Codex's code review in the thread (review/start, delivered inline) as a turn: its commands show as tools
// and the review's text is the reply. Codex reviews with the thread's model, effort and service tier.
func (c *Client) Review(ctx context.Context, threadID string, target ReviewTarget, sink runturn.Sink) (runturn.Result, error) {
	return c.runTurn(ctx, c.newTurn(threadID, sink), "review/start", map[string]any{"threadId": threadID, "target": target.params()})
}

func (c *Client) newTurn(threadID string, sink runturn.Sink) *turn {
	return &turn{c: c, sink: sink, threadID: threadID, done: make(chan struct{}), streamed: map[string]bool{}, tools: map[string]string{}, commands: map[string]Command{}, targeted: map[string]bool{}}
}

func (c *Client) runTurn(ctx context.Context, t *turn, method string, params map[string]any) (runturn.Result, error) {
	c.mu.Lock()
	if c.closed {
		c.mu.Unlock()
		return runturn.Result{}, ErrExited
	}
	if c.turn != nil {
		c.mu.Unlock()
		return runturn.Result{}, errors.New("codexapp: a turn is already in progress")
	}
	c.turn = t
	c.mu.Unlock()
	defer func() {
		t.mu.Lock()
		started := t.ran
		if t.grace != nil {
			t.grace.Stop()
		}
		t.mu.Unlock()
		c.mu.Lock()
		if c.turn == t {
			c.turn = nil
		}
		c.lastStarted = started
		c.mu.Unlock()
	}()
	// Codex would take the message into a turn of its own still ending: it waits for that turn to end, and is not sent
	// when it does not.
	idle, err := c.waitOwnTurns(ctx, t)
	if err != nil {
		return runturn.Result{}, err
	}
	if !idle {
		t.fail(executor.ErrRuntimeError, ownTurnBusy)
	}
	t.mu.Lock()
	if t.finished {
		// Stopped, or Codex's own turn did not end, before the request went out.
		defer t.mu.Unlock()
		return t.result, nil
	}
	t.sent = true
	sent := c.o.Clock.At(nil)
	t.calls = runturn.NewCalls(t.sink, &sent)
	t.mu.Unlock()
	// The turn ends on Codex's answer or what follows it, or with the process (t.exited).
	if err := c.requestThen(method, params, t.answered); err != nil {
		return runturn.Result{}, err
	}
	select {
	case <-t.done:
		t.mu.Lock()
		defer t.mu.Unlock()
		return t.result, nil
	case <-ctx.Done():
		// Nobody waits for the turn any more: an answer that comes later finds it over.
		t.fail(executor.ErrRuntimeError, ctx.Err().Error())
		return runturn.Result{}, ctx.Err()
	}
}

// answered takes Codex's answer to the turn's request, on the reader goroutine: what Codex sends after it (a goal's
// turn can start and complete right away) is handled after it.
func (t *turn) answered(r reply) {
	switch {
	case r.err != nil && t.goal:
		t.fail(executor.ErrRuntimeError, "Codex refused the goal: "+rpcMessage(r.err))
	case r.err != nil:
		t.fail(executor.ErrRuntimeError, "Codex refused the message: "+rpcMessage(r.err))
	case t.goal:
		t.goalAnswered(r.result)
	default:
		var resp struct {
			Turn struct {
				ID string `json:"id"`
			} `json:"turn"`
		}
		if json.Unmarshal(r.result, &resp) != nil || resp.Turn.ID == "" {
			return
		}
		if t.c.isOwnTurn(resp.Turn.ID) {
			// Codex took the message into its own turn the client stopped: that turn's end goes to no turn.
			t.fail(executor.ErrRuntimeError, "Codex took this message into a turn it started by itself, which was being stopped, so it has no reply. Send it again.")
			return
		}
		t.started(resp.Turn.ID, false)
	}
}

// Interrupt stops the turn in progress (turn/interrupt). A turn that has not reported its id yet is stopped as soon
// as it does: an interrupt sent before that would be lost. With no turn in progress it does nothing.
func (c *Client) Interrupt() error {
	c.mu.Lock()
	t, closed := c.turn, c.closed
	c.mu.Unlock()
	if closed {
		return ErrExited
	}
	if t == nil {
		return nil
	}
	t.mu.Lock()
	if t.finished {
		t.mu.Unlock()
		return nil
	}
	t.interruptWanted = true
	sent := t.sent
	// Codex leaves the goal of an interrupted turn active, so a stopped goal is paused too, whenever its turn ends.
	pause := t.goal && sent && !t.pausing
	if pause {
		t.pausing, t.unpaused = true, true
	}
	if !sent {
		// Its request has not gone out yet, and now will not.
		t.finishLocked(runturn.Result{Outcome: runturn.OutcomeAborted})
	}
	t.mu.Unlock()
	if !sent {
		return nil
	}
	// The pause goes first: Codex may end the turn before this goroutine goes on from sending the interrupt.
	if pause {
		t.pauseGoal()
	}
	t.sendInterrupt()
	return nil
}

// requested reports that the turn's request went out.
func (t *turn) requested() bool {
	t.mu.Lock()
	defer t.mu.Unlock()
	return t.sent
}

// LastTurnStarted reports whether the latest turn started: Codex gave it an id, so the thread is saved.
func (c *Client) LastTurnStarted() bool {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.lastStarted
}

// ThreadSaved reports whether a turn of this client has started, the one in progress or the latest: Codex then has the
// thread saved.
func (c *Client) ThreadSaved() bool {
	c.mu.Lock()
	t, started := c.turn, c.lastStarted
	c.mu.Unlock()
	if started || t == nil {
		return started
	}
	t.mu.Lock()
	defer t.mu.Unlock()
	return t.ran
}

// InTurn reports whether a turn is in progress.
func (c *Client) InTurn() bool {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.turn != nil
}

// started records the turn of Codex in progress: the one turn/started reports (active) replaces the id the request's
// answer gave.
func (t *turn) started(id string, active bool) {
	if id == "" {
		return
	}
	t.mu.Lock()
	if active || t.id == "" {
		t.id = id
	}
	t.ran = true
	if active && t.grace != nil {
		t.grace.Stop()
	}
	t.mu.Unlock()
	t.sendInterrupt()
}

// sendInterrupt sends turn/interrupt, once for each turn of Codex, when it is wanted and the turn's id is known.
func (t *turn) sendInterrupt() {
	t.mu.Lock()
	if !t.interruptWanted || t.interruptedID == t.id || t.id == "" || t.finished || t.held != nil {
		t.mu.Unlock()
		return
	}
	t.interruptedID = t.id
	params := map[string]any{"threadId": t.threadID, "turnId": t.id}
	t.mu.Unlock()
	_, _ = t.c.request("turn/interrupt", params)
}

// notification handles a notification about the turn's thread, read at at.
func (t *turn) notification(c *Client, method string, params json.RawMessage, at time.Time) {
	var p struct {
		ThreadID string          `json:"threadId"`
		TurnID   string          `json:"turnId"`
		ItemID   string          `json:"itemId"`
		Delta    string          `json:"delta"`
		Item     json.RawMessage `json:"item"`
		Turn     struct {
			ID     string     `json:"id"`
			Status string     `json:"status"`
			Error  *TurnError `json:"error"`
		} `json:"turn"`
		Error     *TurnError `json:"error"`
		WillRetry bool       `json:"willRetry"`
		Goal      struct {
			Status string `json:"status"`
		} `json:"goal"`
	}
	if json.Unmarshal(params, &p) != nil || p.ThreadID != t.threadID {
		return
	}
	switch method {
	case "turn/started":
		t.started(p.Turn.ID, true)
		if p.Turn.ID != "" {
			t.clock().Since(at) // a goal's next turn of Codex begins its calls anew
		}
	case "thread/goal/updated":
		t.goalChanged(p.Goal.Status)
	case "thread/goal/cleared":
		t.goalChanged("")
	case "item/agentMessage/delta":
		if p.Delta != "" {
			t.clock().Output(at)
		}
		t.delta(p.ItemID, p.Delta)
	case "item/reasoning/summaryTextDelta", "item/reasoning/textDelta":
		if p.Delta != "" {
			t.clock().Output(at)
		}
	case "item/started":
		t.item(p.Item, false, at)
	case "item/completed":
		t.item(p.Item, true, at)
	case "error":
		if p.Error != nil && !p.WillRetry {
			t.mu.Lock()
			t.failure = p.Error
			t.mu.Unlock()
		}
	case "turn/completed":
		if p.Turn.Status == "interrupted" {
			c.endApprovals(executor.CancelReplyStopped)
		} else {
			c.endApprovals(executor.CancelReplyEnded)
		}
		t.completed(p.Turn.Status, p.Turn.Error)
	}
}

func (t *turn) delta(itemID, delta string) {
	if delta == "" {
		return
	}
	t.mu.Lock()
	var sep string
	if itemID != t.lastMessage && t.text.Len() > 0 {
		sep = "\n\n"
	}
	t.lastMessage = itemID
	t.streamed[itemID] = true
	t.text.WriteString(sep + delta)
	sink := t.sink
	t.mu.Unlock()
	if sink != nil {
		sink.TextDelta(sep + delta)
	}
}

// toolName is how a tool item shows in the run record; empty for items that are not tool calls.
func toolName(kind string, item map[string]any) string {
	switch kind {
	case "commandExecution":
		return "shell"
	case "fileChange":
		return "apply_patch"
	case "mcpToolCall":
		server, _ := item["server"].(string)
		tool, _ := item["tool"].(string)
		return server + "." + tool
	case "dynamicToolCall":
		tool, _ := item["tool"].(string)
		return tool
	case "webSearch":
		return "web_search"
	case "imageGeneration":
		return "image_generation"
	case "collabAgentToolCall":
		return "agent"
	}
	return ""
}

// item handles an item's start or end (completed), read at at.
func (t *turn) item(raw json.RawMessage, completed bool, at time.Time) {
	var item map[string]any
	if json.Unmarshal(raw, &item) != nil {
		return
	}
	kind, _ := item["type"].(string)
	id, _ := item["id"].(string)
	if !completed && kind == "reasoning" && hasText(item["summary"], item["content"]) {
		// Reasoning that starts with text: the call's first output. Reasoning and reply items usually start empty (their
		// first delta is the output), and a tool item is not counted: Codex may start it after the call's usage came.
		t.clock().Output(at)
	}
	if kind == "agentMessage" {
		text, _ := item["text"].(string)
		t.mu.Lock()
		streamed := t.streamed[id]
		t.mu.Unlock()
		if completed && !streamed {
			t.delta(id, text) // a message that came whole, without deltas
		}
		return
	}
	name := toolName(kind, item)
	if name == "" || t.sink == nil {
		return
	}
	if !completed {
		t.mu.Lock()
		t.tools[id] = name
		if kind == "commandExecution" {
			command, _ := item["command"].(string)
			pid, _ := item["processId"].(string)
			t.commands[id] = Command{ItemID: id, Command: command, ProcessID: pid}
		}
		t.mu.Unlock()
		t.sink.ToolStarted(id, name)
		t.target(id, name, kind, item)
		if command, _ := item["command"].(string); command != "" {
			if s, ok := t.sink.(interface {
				ToolCommand(id, name, command string)
			}); ok {
				s.ToolCommand(id, name, command)
			}
		}
		return
	}
	t.target(id, name, kind, item)
	t.clock().ToolEnded(at)
	t.mu.Lock()
	delete(t.tools, id)
	delete(t.commands, id)
	delete(t.targeted, id)
	t.mu.Unlock()
	status, _ := item["status"].(string)
	failed := status == "failed" || status == "declined"
	if code, ok := item["exitCode"].(float64); ok && code != 0 {
		failed = true
	}
	if success, ok := item["success"].(bool); ok && !success {
		failed = true
	}
	t.sink.ToolEnded(id, name, failed)
}

// hasText reports whether any of the values (a reasoning item's summary or content: strings, or objects with a text) holds
// some text.
func hasText(values ...any) bool {
	for _, v := range values {
		switch x := v.(type) {
		case string:
			if x != "" {
				return true
			}
		case []any:
			if hasText(x...) {
				return true
			}
		case map[string]any:
			if hasText(x["text"]) {
				return true
			}
		}
	}
	return false
}

// owns reports whether a notification about threadID and turnID is about this turn: its thread (a notification naming
// none is taken as the turn's, as before Codex named it), and its current turn of Codex when both turn ids are known.
func (t *turn) owns(threadID, turnID string) bool {
	t.mu.Lock()
	defer t.mu.Unlock()
	return (threadID == "" || threadID == t.threadID) && (turnID == "" || t.id == "" || turnID == t.id)
}

// clock is the turn's call timer (nil before its request went out).
func (t *turn) clock() *runturn.Calls {
	t.mu.Lock()
	defer t.mu.Unlock()
	return t.calls
}

func (t *turn) completed(status string, turnErr *TurnError) {
	t.background()
	t.mu.Lock()
	if t.finished {
		t.mu.Unlock()
		return
	}
	text := t.text.String()
	wanted := t.interruptWanted
	failure := turnErr
	if failure == nil {
		failure = t.failure
	}
	if t.goal && status == "completed" && !wanted && t.goalStatus == "active" {
		// Codex goes on with the goal in a turn of its own.
		t.id, t.lastMessage, t.failure = "", "", nil
		t.waitForGoalTurn()
		t.mu.Unlock()
		return
	}
	t.mu.Unlock()
	switch {
	case status == "interrupted", status == "completed" && wanted:
		// A turn that completes right after a stop counts as stopped, as the person asked.
		t.finish(runturn.Result{Outcome: runturn.OutcomeAborted, Text: text})
	case status == "completed":
		t.finish(runturn.Result{Outcome: runturn.OutcomeCompleted, Text: text})
	default:
		code, msg := executor.ErrRuntimeError, "Codex ended this turn with an error."
		if failure != nil {
			if failure.Message != "" {
				msg = failure.Message
			}
			if failure.Kind() == "unauthorized" {
				code = executor.ErrRuntimeLoginRequired
			}
		}
		t.finish(runturn.Result{Outcome: runturn.OutcomeFailed, Text: text, ErrorCode: code, ErrorMessage: msg})
	}
}

// background hands the commands still running as the turn completes over to the client: their ends come later, with
// no turn, and go to this turn's sink. Each is reported as running in the background.
func (t *turn) background() {
	t.mu.Lock()
	var moved []*bgCommand
	for id, cmd := range t.commands {
		moved = append(moved, &bgCommand{Command: cmd, threadID: t.threadID, name: t.tools[id], sink: t.sink})
		delete(t.commands, id)
		delete(t.tools, id)
	}
	t.mu.Unlock()
	if len(moved) == 0 || t.sink == nil {
		return
	}
	t.c.mu.Lock()
	for _, b := range moved {
		t.c.background[b.ItemID] = b
	}
	obs := t.c.observer
	t.c.mu.Unlock()
	if bo, ok := obs.(BackgroundObserver); ok {
		for _, b := range moved {
			bo.CommandBackgrounded(b.Command)
		}
	}
}

func (t *turn) fail(code, msg string) {
	t.mu.Lock()
	text := t.text.String()
	t.mu.Unlock()
	t.finish(runturn.Result{Outcome: runturn.OutcomeFailed, Text: text, ErrorCode: code, ErrorMessage: msg})
}

// exited ends the turn when the process exits during it.
func (t *turn) exited() {
	t.mu.Lock()
	t.unpaused = false // there will be no answer
	if t.held != nil {
		t.finishLocked(*t.held)
	}
	t.mu.Unlock()
	t.fail(executor.ErrRuntimeExited, "The Codex process exited.")
}

// over reports that the turn has ended, also when its reply still waits for the goal to be paused.
func (t *turn) over() bool {
	t.mu.Lock()
	defer t.mu.Unlock()
	return t.finished || t.held != nil
}

func (t *turn) finish(r runturn.Result) {
	t.mu.Lock()
	defer t.mu.Unlock()
	t.finishLocked(r)
}

// finishLocked is finish with t.mu held. The reply to a stopped goal ends once Codex has paused the goal: whatever is
// sent after the reply finds it paused.
func (t *turn) finishLocked(r runturn.Result) {
	if t.finished {
		return
	}
	if t.unpaused {
		if t.held == nil {
			t.held = &r
		}
		return
	}
	t.finished = true
	t.result = r
	close(t.done)
}

func rpcMessage(err error) string {
	var e *RPCError
	if errors.As(err, &e) {
		return e.Message
	}
	return err.Error()
}

// target reports what a file change or a web search works on (the paths of its changes, its query), once per item: at
// its start when known there, else at its end. Diffs and results never go out.
func (t *turn) target(id, name, kind string, item map[string]any) {
	var paths []string
	query := ""
	switch kind {
	case "fileChange":
		changes, _ := item["changes"].([]any)
		for _, c := range changes {
			if change, ok := c.(map[string]any); ok {
				if path, _ := change["path"].(string); path != "" {
					paths = append(paths, path)
				}
			}
		}
	case "webSearch":
		query, _ = item["query"].(string)
	}
	if len(paths) == 0 && query == "" {
		return
	}
	t.mu.Lock()
	done := t.targeted[id]
	t.targeted[id] = true
	t.mu.Unlock()
	if done {
		return
	}
	if len(paths) > 0 {
		runturn.ToolFiles(t.sink, id, name, paths...)
	} else {
		runturn.ToolQuery(t.sink, id, name, query)
	}
}
