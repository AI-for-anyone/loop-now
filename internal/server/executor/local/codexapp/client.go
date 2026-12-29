// Package codexapp drives `codex app-server`, the protocol the local Codex CLI offers to applications: JSON-RPC 2.0
// over stdio, one JSON message per line. Methods of the stable protocol are used, and one of the experimental API,
// which initialize asks for: thread/backgroundTerminals/terminate, the only way to stop a command Codex runs in the
// background. One process holds one thread (a conversation) at a time: a turn sends the message with
// turn/start and reads notifications until turn/completed. Requests the server sends to the client (approvals, user
// input, elicitation) are answered at once, so a turn never waits for a person. Unknown notifications and unknown
// fields are ignored.
package codexapp

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"loop-now/internal/server/executor"
	"loop-now/internal/server/executor/local/runturn"
)

const (
	// exitGrace is the longest wait after the process exits for its output to reach EOF.
	exitGrace = 2 * time.Second
	// stderrLimit is how many bytes of the error output are kept.
	stderrLimit = 64 << 10
	// maxLine is the default limit for one line of output (images and long tool output are on one line).
	maxLine = 64 << 20
)

// ErrExited means the app-server process has exited or its output has ended.
var ErrExited = runturn.ErrExited

// Options are the client's parameters.
type Options struct {
	// Kill ends the process together with its process group; nil ends only the process itself.
	Kill func(pid int) error
	// MaxLine is the limit for one line of output; 0 means 64 MiB.
	MaxLine int
	// GoalGrace is how long a goal waits for Codex to start its next turn (RunGoal); 0 means 20 seconds.
	GoalGrace time.Duration
	// OwnTurnWait is how long a message waits for a turn Codex started by itself, which the client stopped, to end;
	// 0 means 10 seconds.
	OwnTurnWait time.Duration
	// Clock tells when each message from the app-server was read, which times the model calls; nil is the wall clock.
	Clock runturn.Clock
}

// Observer receives usage and rate limits whether or not a turn is in progress; inTurn tells whether it happened during
// a turn. Calls happen on the reader goroutine and must return quickly. One that is also a runturn.CompactionObserver
// hears of the compactions Codex reports.
type Observer interface {
	// Usage is the usage of one model call (thread/tokenUsage/updated, its last breakdown).
	Usage(u Usage, inTurn bool)
	// RateLimit is an account/rateLimits/updated notification, passed on as is.
	RateLimit(info map[string]any, inTurn bool)
}

// BackgroundObserver is an Observer that also hears of commands that outlive their turn: Codex completes a turn while a
// command it started still runs, and reports the command's end later, with no turn of its own.
type BackgroundObserver interface {
	// CommandBackgrounded is a command still running when its turn completed.
	CommandBackgrounded(c Command)
	// CommandEnded is its end: Codex's status (completed, failed, declined), exit code and output, when given.
	CommandEnded(c Command, status string, exitCode *int64, output *string)
}

// OwnTurnObserver is an Observer that also hears of a turn Codex started by itself while no turn of the client ran (a
// goal it went on with); the client has stopped it and paused the goal.
type OwnTurnObserver interface {
	OwnTurnStopped(threadID, turnID string)
}

// ServiceTierObserver is an Observer that also hears when Codex runs the thread at another service tier than before
// (thread/settings/updated; default is Standard). from is empty when Codex had not said.
type ServiceTierObserver interface {
	ServiceTierChanged(threadID, from, to string)
}

// Command is a command item: its id (the tool call's), the command line and Codex's id of its process.
type Command struct {
	ItemID, Command, ProcessID string
}

// bgCommand is a command running in the background: its end goes to the sink of the turn that started it.
type bgCommand struct {
	Command
	threadID, name string
	sink           runturn.Sink
}

// TerminateCommand stops a command running in the background (thread/backgroundTerminals/terminate) and reports
// whether Codex terminated it (false: the app-server does not run it any more); its end comes as usual. A command not
// running in the background is not terminated; one Codex gave no process id cannot be (an error).
func (c *Client) TerminateCommand(ctx context.Context, itemID string) (bool, error) {
	c.mu.Lock()
	b := c.background[itemID]
	c.mu.Unlock()
	if b == nil {
		return false, nil
	}
	if b.ProcessID == "" {
		return false, errors.New("codexapp: Codex gave command " + itemID + " no process id to terminate it by")
	}
	var out struct {
		Terminated bool `json:"terminated"`
	}
	err := c.Call(ctx, "thread/backgroundTerminals/terminate", map[string]any{"threadId": b.threadID, "processId": b.ProcessID}, &out)
	return out.Terminated, err
}

// commandEnded ends a command running in the background when Codex completes its item; false when the item is not one.
func (c *Client) commandEnded(params json.RawMessage) bool {
	var p struct {
		Item struct {
			ID               string  `json:"id"`
			Type             string  `json:"type"`
			Status           string  `json:"status"`
			ExitCode         *int64  `json:"exitCode"`
			AggregatedOutput *string `json:"aggregatedOutput"`
		} `json:"item"`
	}
	if json.Unmarshal(params, &p) != nil || p.Item.Type != "commandExecution" {
		return false
	}
	c.mu.Lock()
	b := c.background[p.Item.ID]
	delete(c.background, p.Item.ID)
	obs := c.observer
	c.mu.Unlock()
	if b == nil {
		return false
	}
	failed := p.Item.Status == "failed" || p.Item.Status == "declined" || p.Item.ExitCode != nil && *p.Item.ExitCode != 0
	b.sink.ToolEnded(b.ItemID, b.name, failed)
	if bo, ok := obs.(BackgroundObserver); ok {
		bo.CommandEnded(b.Command, p.Item.Status, p.Item.ExitCode, p.Item.AggregatedOutput)
	}
	return true
}

// Usage is the token usage of one model call.
type Usage struct {
	Input, CachedInput, Output, Reasoning, Total int64
}

// RPCError is an error response from the server.
type RPCError struct {
	Code    int             `json:"code"`
	Message string          `json:"message"`
	Data    json.RawMessage `json:"data,omitempty"`
}

func (e *RPCError) Error() string { return fmt.Sprintf("codex app-server: %s (%d)", e.Message, e.Code) }

// IsThreadNotFound reports whether err says the thread has no saved conversation (it never had a turn, or it was
// deleted or archived).
func IsThreadNotFound(err error) bool {
	var e *RPCError
	return errors.As(err, &e) && strings.Contains(e.Message, "no rollout found")
}

type wire struct {
	ID     *json.RawMessage `json:"id,omitempty"`
	Method string           `json:"method,omitempty"`
	Params json.RawMessage  `json:"params,omitempty"`
	Result json.RawMessage  `json:"result,omitempty"`
	Error  *RPCError        `json:"error,omitempty"`
}

type reply struct {
	result json.RawMessage
	err    error
}

// call is a request waiting for its response: ch gets it, or then takes it on the reader goroutine.
type call struct {
	ch   chan reply
	then func(reply)
}

// Client is the client of one app-server process.
type Client struct {
	o       Options
	stdin   io.WriteCloser
	writeMu sync.Mutex
	process *os.Process
	pid     int
	stderr  *ring
	nextID  atomic.Int64

	mu       sync.Mutex
	pending  map[int64]*call
	turn     *turn
	observer Observer
	closed   bool
	// background are the commands still running after the turn that started them completed, by item id.
	background map[string]*bgCommand
	// lastStarted reports whether the latest turn started (the server gave it an id).
	lastStarted bool
	// own are the turns Codex started by itself that the client stopped and that have not ended yet; ownIdle is closed
	// when the last of them ends (nil while there is none).
	own     map[string]bool
	ownIdle chan struct{}
	// approve answers approval requests; asking cancels each one still waiting for its answer, by request id.
	approve ApprovalFunc
	asking  map[string]context.CancelCauseFunc
	// fileChanges are the changes of the file change items started and not yet completed, by item id.
	fileChanges map[string]json.RawMessage
	// threadID is the thread last opened; serviceTier is the tier Codex last said it runs at, empty when it did not say.
	threadID, serviceTier string

	done    chan struct{}
	exitErr error
}

// Start starts cmd (the caller sets Path, Args, Env, Dir and SysProcAttr) with pipes for stdin and stdout and a bounded
// buffer for stderr. It does not initialize the connection; call Initialize.
func Start(cmd *exec.Cmd, o Options) (*Client, error) {
	if cmd.Stdin != nil || cmd.Stdout != nil {
		return nil, errors.New("codexapp: cmd.Stdin and cmd.Stdout must be nil; the client takes them over")
	}
	if o.MaxLine <= 0 {
		o.MaxLine = maxLine
	}
	stdin, err := cmd.StdinPipe()
	if err != nil {
		return nil, err
	}
	stdout, err := cmd.StdoutPipe()
	if err != nil {
		return nil, err
	}
	c := &Client{o: o, stdin: stdin, stderr: &ring{limit: stderrLimit}, pending: map[int64]*call{}, done: make(chan struct{}),
		background: map[string]*bgCommand{}}
	cmd.Stderr = c.stderr
	if cmd.WaitDelay == 0 {
		cmd.WaitDelay = exitGrace
	}
	if err := cmd.Start(); err != nil {
		return nil, err
	}
	c.process, c.pid = cmd.Process, cmd.Process.Pid
	readDone := make(chan struct{})
	go func() {
		defer close(readDone)
		c.readLoop(stdout)
	}()
	go func() {
		err := cmd.Wait()
		<-readDone
		c.shutdown(err)
	}()
	return c, nil
}

// Pid returns the process id.
func (c *Client) Pid() int { return c.pid }

// Done is closed after the process has exited and its output has been read.
func (c *Client) Done() <-chan struct{} { return c.done }

// ExitErr returns the process's exit error; nil before it exits or when it exited normally.
func (c *Client) ExitErr() error {
	select {
	case <-c.done:
		return c.exitErr
	default:
		return nil
	}
}

// Stderr returns the end of the error output.
func (c *Client) Stderr() string { return c.stderr.String() }

// CloseStdin closes stdin: the app-server exits when its input ends.
func (c *Client) CloseStdin() error { return c.stdin.Close() }

// Kill ends the process.
func (c *Client) Kill() {
	if c.o.Kill != nil {
		_ = c.o.Kill(c.pid)
		return
	}
	if c.process != nil {
		_ = c.process.Kill()
	}
}

// SetObserver sets the observer of usage and rate limits.
func (c *Client) SetObserver(o Observer) {
	c.mu.Lock()
	c.observer = o
	c.mu.Unlock()
}

// Call sends a request and waits for its response, decoded into result when it is not nil.
func (c *Client) Call(ctx context.Context, method string, params, result any) error {
	ch, err := c.request(method, params)
	if err != nil {
		return err
	}
	select {
	case r := <-ch:
		if r.err != nil {
			return r.err
		}
		if result != nil && len(r.result) > 0 {
			if err := json.Unmarshal(r.result, result); err != nil {
				return fmt.Errorf("codexapp: decode the %s response: %w", method, err)
			}
		}
		return nil
	case <-ctx.Done():
		return ctx.Err()
	}
}

// request sends a request and returns the channel its response arrives on.
func (c *Client) request(method string, params any) (chan reply, error) {
	ch := make(chan reply, 1)
	if err := c.sendRequest(method, params, &call{ch: ch}); err != nil {
		return nil, err
	}
	return ch, nil
}

// requestThen sends a request whose response then takes on the reader goroutine, before anything Codex sent after it
// is read: Codex answers a request before the notifications it causes, and a goroutine waiting for the response could
// get it only after some of those were handled. then is not called when the process exits first.
func (c *Client) requestThen(method string, params any, then func(reply)) error {
	return c.sendRequest(method, params, &call{then: then})
}

// sendRequest sends a request and keeps it waiting for its response.
func (c *Client) sendRequest(method string, params any, p *call) error {
	id := c.nextID.Add(1)
	c.mu.Lock()
	if c.closed {
		c.mu.Unlock()
		return ErrExited
	}
	c.pending[id] = p
	c.mu.Unlock()
	if err := c.send(map[string]any{"jsonrpc": "2.0", "id": id, "method": method, "params": params}); err != nil {
		c.mu.Lock()
		delete(c.pending, id)
		c.mu.Unlock()
		return ErrExited
	}
	return nil
}

func (c *Client) notify(method string, params any) error {
	msg := map[string]any{"jsonrpc": "2.0", "method": method}
	if params != nil {
		msg["params"] = params
	}
	return c.send(msg)
}

func (c *Client) send(msg any) error {
	b, err := json.Marshal(msg)
	if err != nil {
		return err
	}
	c.writeMu.Lock()
	defer c.writeMu.Unlock()
	_, err = c.stdin.Write(append(b, '\n'))
	return err
}

// readLoop reads the output line by line. When reading stops with an error (such as a line over the limit) rather
// than EOF, it ends the process, so a turn cannot wait for output that will never be read.
func (c *Client) readLoop(r io.Reader) {
	sc := bufio.NewScanner(r)
	sc.Buffer(make([]byte, 64<<10), c.o.MaxLine)
	for sc.Scan() {
		c.handle(sc.Bytes())
	}
	if sc.Err() != nil {
		c.Kill()
	}
}

func (c *Client) handle(line []byte) {
	var m wire
	if json.Unmarshal(line, &m) != nil {
		return
	}
	switch {
	case m.Method != "" && m.ID != nil:
		c.answer(*m.ID, m.Method, m.Params)
	case m.Method != "":
		c.notification(m.Method, m.Params, c.o.Clock.At(line))
	case m.ID != nil:
		var id int64
		if json.Unmarshal(*m.ID, &id) != nil {
			return
		}
		c.mu.Lock()
		p := c.pending[id]
		delete(c.pending, id)
		c.mu.Unlock()
		if p == nil {
			return
		}
		r := reply{result: m.Result}
		if m.Error != nil {
			r = reply{err: m.Error}
		}
		if p.then != nil {
			p.then(r)
		} else {
			p.ch <- r
		}
	}
}

// answer replies to a request from the server. Nobody watches an Agent's turn to answer prompts, so approvals are
// granted (the thread already runs with full access and approval policy never; anything that still asks is allowed),
// and questions to the user and MCP elicitations are declined; any other request gets "method not found".
func (c *Client) answer(id json.RawMessage, method string, params json.RawMessage) {
	if approvalMethods[method] && c.askApproval(id, method, params) {
		return
	}
	var result any
	switch method {
	case "item/commandExecution/requestApproval", "item/fileChange/requestApproval":
		result = map[string]any{"decision": "accept"}
	case "execCommandApproval", "applyPatchApproval":
		result = map[string]any{"decision": "approved"}
	case "item/permissions/requestApproval":
		var p struct {
			Permissions json.RawMessage `json:"permissions"`
		}
		_ = json.Unmarshal(params, &p)
		granted := p.Permissions
		if len(granted) == 0 {
			granted = json.RawMessage(`{}`)
		}
		result = map[string]any{"permissions": granted, "scope": "turn"}
	case "item/tool/requestUserInput":
		result = map[string]any{"answers": map[string]any{}}
	case "mcpServer/elicitation/request":
		result = map[string]any{"action": "decline"}
	default:
		_ = c.send(map[string]any{"jsonrpc": "2.0", "id": id, "error": map[string]any{"code": -32601, "message": "not supported by this client: " + method}})
		return
	}
	_ = c.send(map[string]any{"jsonrpc": "2.0", "id": id, "result": result})
}

// notification handles a notification from the app-server, read at at.
func (c *Client) notification(method string, params json.RawMessage, at time.Time) {
	switch method {
	case "thread/tokenUsage/updated":
		var p struct {
			ThreadID   string `json:"threadId"`
			TurnID     string `json:"turnId"`
			TokenUsage struct {
				Last struct {
					InputTokens           *int64 `json:"inputTokens"`
					CachedInputTokens     *int64 `json:"cachedInputTokens"`
					OutputTokens          *int64 `json:"outputTokens"`
					ReasoningOutputTokens *int64 `json:"reasoningOutputTokens"`
					TotalTokens           *int64 `json:"totalTokens"`
				} `json:"last"`
				ModelContextWindow *int64 `json:"modelContextWindow"`
			} `json:"tokenUsage"`
		}
		if json.Unmarshal(params, &p) != nil {
			return
		}
		l := p.TokenUsage.Last
		c.mu.Lock()
		obs, t := c.observer, c.turn
		c.mu.Unlock()
		// Usage is the turn's only when it names the turn's thread (and turn, when both are known): a call of another
		// thread on this app-server belongs to no reply.
		inTurn := t != nil && t.owns(p.ThreadID, p.TurnID)
		if inTurn && !t.over() {
			// Each update is the usage of one model call, its last breakdown: the call ends. Codex's input count has
			// the cached part; it gives no cache writes. A count it leaves out stays unknown.
			n := runturn.CallCounts{CacheRead: l.CachedInputTokens, Output: l.OutputTokens, Context: l.InputTokens, Window: p.TokenUsage.ModelContextWindow}
			if l.InputTokens != nil && l.CachedInputTokens != nil {
				input := max(*l.InputTokens-*l.CachedInputTokens, 0)
				n.Input = &input
			}
			t.clock().End(at, n)
		}
		if obs != nil {
			v := func(p *int64) int64 {
				if p == nil {
					return 0
				}
				return *p
			}
			obs.Usage(Usage{Input: v(l.InputTokens), CachedInput: v(l.CachedInputTokens), Output: v(l.OutputTokens), Reasoning: v(l.ReasoningOutputTokens), Total: v(l.TotalTokens)}, inTurn)
		}
		return
	case "account/rateLimits/updated":
		var info map[string]any
		if json.Unmarshal(params, &info) != nil {
			return
		}
		c.mu.Lock()
		obs, inTurn := c.observer, c.turn != nil
		c.mu.Unlock()
		if obs != nil {
			obs.RateLimit(info, inTurn)
		}
		return
	case "thread/settings/updated":
		c.settingsUpdated(params)
		return
	}
	if method == "item/completed" || method == "thread/compacted" {
		c.compacted(method, params)
	}
	if c.ownTurnEvent(method, params) {
		return
	}
	c.trackFileChange(method, params)
	if method == "item/completed" && c.commandEnded(params) {
		return
	}
	c.mu.Lock()
	t, obs := c.turn, c.observer
	c.mu.Unlock()
	// A turn that has ended may still be registered for a moment (Codex can start its next one right away), and one
	// whose request has not been sent yet waits for Codex's own turns to end: a turn starting then is Codex's own.
	if t != nil && !t.over() && (method != "turn/started" || t.requested()) {
		t.notification(c, method, params, at)
		return
	}
	if method == "turn/started" {
		c.stopOwnTurn(params, obs)
	}
}

// compacted reports a compaction Codex did in the turn of the client's in progress (its contextCompaction item ending,
// of the turn's thread and turn; the older thread/compacted notification it also sends is not counted again): manual
// in a turn that asked for one (thread/compact/start), otherwise Codex's own (auto). Another thread's compaction on
// this app-server (a review's) is not the session's, and Codex's own turns outside the client's are stopped at once.
// Codex gives no context counts for it. Either notification tells a turn that asked for a compaction that it was done.
func (c *Client) compacted(method string, params json.RawMessage) {
	var p struct {
		ThreadID string `json:"threadId"`
		TurnID   string `json:"turnId"`
		Item     struct {
			Type string `json:"type"`
		} `json:"item"`
	}
	if json.Unmarshal(params, &p) != nil || method == "item/completed" && p.Item.Type != "contextCompaction" {
		return
	}
	c.mu.Lock()
	t, obs := c.turn, c.observer
	c.mu.Unlock()
	if t == nil || t.over() || p.ThreadID == "" || !t.owns(p.ThreadID, p.TurnID) {
		return
	}
	if t.compact {
		t.mu.Lock()
		t.compacted = true
		t.mu.Unlock()
	}
	co, ok := obs.(runturn.CompactionObserver)
	if !ok || method != "item/completed" {
		return
	}
	reason := runturn.CompactionAuto
	if t.compact {
		reason = runturn.CompactionManual
	}
	co.Compaction(runturn.Compaction{Reason: reason}, true)
}

// ownTurnEvent reports whether a notification is about a turn of Codex's own the client stopped: what it does goes to
// no turn of the client's, and its end is noted.
func (c *Client) ownTurnEvent(method string, params json.RawMessage) bool {
	var p struct {
		TurnID string `json:"turnId"`
		Turn   struct {
			ID string `json:"id"`
		} `json:"turn"`
	}
	if json.Unmarshal(params, &p) != nil {
		return false
	}
	id := p.TurnID
	if id == "" {
		id = p.Turn.ID
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	if id == "" || !c.own[id] {
		return false
	}
	if method == "turn/completed" {
		delete(c.own, id)
		if len(c.own) == 0 && c.ownIdle != nil {
			close(c.ownIdle)
			c.ownIdle = nil
		}
	}
	return true
}

// defaultOwnTurnWait is the longest a message waits for Codex's own turns the client stopped to end: Codex would take
// a message sent while one runs into that turn.
const defaultOwnTurnWait = 10 * time.Second

// ownTurnBusy is why a message was not sent: a turn Codex started by itself, which the client stopped, has not ended.
const ownTurnBusy = "Codex is still ending a turn it started by itself, so this message was not sent (Codex would take it into that turn). Send it again in a moment, or use /reload to restart Codex."

// waitOwnTurns waits until no turn of Codex's own the client stopped is running, or until t ends; false when such a
// turn is still running after the wait (OwnTurnWait).
func (c *Client) waitOwnTurns(ctx context.Context, t *turn) (bool, error) {
	wait := c.o.OwnTurnWait
	if wait <= 0 {
		wait = defaultOwnTurnWait
	}
	limit := time.NewTimer(wait)
	defer limit.Stop()
	for {
		c.mu.Lock()
		idle := c.ownIdle
		c.mu.Unlock()
		if idle == nil {
			return true, nil
		}
		select {
		case <-idle:
		case <-t.done:
			return true, nil
		case <-limit.C:
			return false, nil
		case <-ctx.Done():
			return false, ctx.Err()
		}
	}
}

// isOwnTurn reports whether id is a turn Codex started by itself that the client stopped and that has not ended.
func (c *Client) isOwnTurn(id string) bool {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.own[id]
}

// stopOwnTurn stops a turn Codex started by itself while no turn of the client runs: only a goal makes Codex do so,
// and nobody would see what it does. The goal is paused, so it starts no other.
func (c *Client) stopOwnTurn(params json.RawMessage, obs Observer) {
	var p struct {
		ThreadID string `json:"threadId"`
		Turn     struct {
			ID string `json:"id"`
		} `json:"turn"`
	}
	if json.Unmarshal(params, &p) != nil || p.ThreadID == "" || p.Turn.ID == "" {
		return
	}
	c.mu.Lock()
	if c.own == nil {
		c.own = map[string]bool{}
	}
	c.own[p.Turn.ID] = true
	if c.ownIdle == nil {
		c.ownIdle = make(chan struct{})
	}
	c.mu.Unlock()
	_, _ = c.request("thread/goal/set", map[string]any{"threadId": p.ThreadID, "status": "paused", "origin": "user"})
	_, _ = c.request("turn/interrupt", map[string]any{"threadId": p.ThreadID, "turnId": p.Turn.ID})
	if o, ok := obs.(OwnTurnObserver); ok {
		o.OwnTurnStopped(p.ThreadID, p.Turn.ID)
	}
}

// shutdown wraps up after the process exits: pending requests fail, a turn in progress ends as failed.
func (c *Client) shutdown(err error) {
	c.endApprovals(executor.CancelProcessExited)
	c.mu.Lock()
	c.closed = true
	pending := c.pending
	c.pending = map[int64]*call{}
	t := c.turn
	if c.ownIdle != nil {
		close(c.ownIdle)
		c.own, c.ownIdle = nil, nil
	}
	c.mu.Unlock()
	for _, p := range pending {
		if p.ch != nil {
			p.ch <- reply{err: ErrExited}
		}
	}
	if t != nil {
		t.exited()
	}
	c.exitErr = err
	close(c.done)
}

// ring keeps the last bytes written to it.
type ring struct {
	mu    sync.Mutex
	limit int
	buf   []byte
}

func (r *ring) Write(p []byte) (int, error) {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.buf = append(r.buf, p...)
	if over := len(r.buf) - r.limit; over > 0 {
		r.buf = append([]byte(nil), r.buf[over:]...)
	}
	return len(p), nil
}

func (r *ring) String() string {
	r.mu.Lock()
	defer r.mu.Unlock()
	return string(r.buf)
}
