// Package acp is a client of the Agent Client Protocol (protocol version 1): JSON-RPC 2.0 over stdio, one JSON message
// per line, with the agent as the server. It opens or loads a session, sends prompts and streams session/update
// notifications until the prompt's response gives the stop reason. Permission requests from the agent are granted
// with the agent's own "allow" option, so a turn never waits for a person (or all turned down, see
// Options.RejectPermissions); the client offers no file system or terminal of its own. Unknown notifications and fields are ignored.
package acp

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

// ErrExited means the agent process has exited or its output has ended.
var ErrExited = runturn.ErrExited

// ProtocolVersion is the protocol version the client speaks.
const ProtocolVersion = 1

// Options are the client's parameters.
type Options struct {
	// Kill ends the process together with its process group; nil ends only the process itself.
	Kill func(pid int) error
	// MaxLine is the limit for one line of output; 0 means 64 MiB.
	MaxLine int
	// LoadQuiet is how long a session/load that keeps replaying but never answers may stay quiet before it counts as
	// loaded (some agents never answer it); 0 means 2 seconds.
	LoadQuiet time.Duration
	// Background, when set, lets commands still running when a prompt ends go on in the background, and takes the
	// replies the agent gives by itself after they end (see Background); nil closes them with the prompt.
	Background *Background
	// RejectPermissions turns down every permission request (the agent's own reject option, else cancelled) instead of
	// granting it.
	RejectPermissions bool
	// Hidden are texts the agent writes into its replies for itself (Antigravity's goal markers): they are left out of
	// the reply and of what streams.
	Hidden []string
	// CallCounts, when set, turns a prompt's usage into the counts of its model call, for a prompt that made a single
	// call (see Client.promptCalls); the agent's counts differ in what they include, so the caller maps them.
	CallCounts func(Usage) runturn.CallCounts
	// Clock tells when each message from the agent was read, which times the model calls; nil is the wall clock.
	Clock runturn.Clock
}

// Background is how an agent's work after a prompt is followed. Antigravity moves a command that takes longer than its
// wait to the background and answers the prompt; the command's end comes later, with no prompt open, and the agent
// then replies by itself, each reply ending with usage_update.
type Background struct {
	// Holds reports whether a tool still open when the prompt ends goes on in the background and reports its end later;
	// kind is its ACP kind and rawInput its raw input.
	Holds func(kind string, rawInput json.RawMessage) bool
	// Settle is how long a reply the agent gives by itself stays open after its usage_update, for more to come.
	Settle time.Duration
	// ReplyQuietLimit ends such a reply once nothing has come for this long (its usage_update may be lost).
	ReplyQuietLimit time.Duration
}

// RPCError is an error response from the agent.
type RPCError struct {
	Code    int             `json:"code"`
	Message string          `json:"message"`
	Data    json.RawMessage `json:"data,omitempty"`
}

func (e *RPCError) Error() string { return fmt.Sprintf("acp: %s (%d)", e.Message, e.Code) }

// IsAuthRequired reports whether err says the agent needs a login (the protocol's auth_required error, -32000).
func IsAuthRequired(err error) bool {
	var e *RPCError
	return errors.As(err, &e) && (e.Code == -32000 || strings.Contains(strings.ToLower(e.Message), "auth"))
}

// IsUnknownModel reports whether err says the agent does not know the model it was asked for (invalid params,
// -32602, "Unknown model ID: <id>" as agy 1.5.20 answers session/set_model, also while it has no model list).
func IsUnknownModel(err error) bool {
	var e *RPCError
	return errors.As(err, &e) && e.Code == -32602 && strings.Contains(strings.ToLower(e.Message), "unknown model")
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
	at     time.Time // when the answer was read
}

// Client is the client of one agent process.
type Client struct {
	o       Options
	stdin   io.WriteCloser
	writeMu sync.Mutex
	process *os.Process
	pid     int
	stderr  *ring
	nextID  atomic.Int64

	mu      sync.Mutex
	pending map[int64]chan reply
	turn    *turn
	loading *loading
	// asking cancels both permissions and forms still waiting for a reply, by request ID.
	permit   PermissionFunc
	elicit   ElicitFunc
	asking   map[string]context.CancelCauseFunc
	closed   bool
	observer Observer
	// selfTurns receives the prompts the agent runs by itself; session is the session the client runs (set by its
	// first prompt), whose background tasks and own prompts count.
	selfTurns func(about string) runturn.SelfTurn
	session   string
	// background are the tools that went on in the background when their prompt ended, by tool call id.
	background map[string]*bgTool
	// ours are the ids the agent gave the client's own prompts (the last few), so a late announcement of one is not
	// taken for a prompt of the agent's own.
	ours []string
	// answered are the sessions whose prompt the agent has begun to answer (it has the session saved by then).
	answered map[string]bool
	// commands hears the commands the agent advertises.
	commands func(sessionID string, commands []Command)

	done    chan struct{}
	exitErr error
}

// Start starts cmd (the caller sets Path, Args, Env, Dir and SysProcAttr) with pipes for stdin and stdout and a bounded
// buffer for stderr. Call Initialize next.
func Start(cmd *exec.Cmd, o Options) (*Client, error) {
	if cmd.Stdin != nil || cmd.Stdout != nil {
		return nil, errors.New("acp: cmd.Stdin and cmd.Stdout must be nil; the client takes them over")
	}
	if o.MaxLine <= 0 {
		o.MaxLine = 64 << 20
	}
	if o.LoadQuiet <= 0 {
		o.LoadQuiet = 2 * time.Second
	}
	stdin, err := cmd.StdinPipe()
	if err != nil {
		return nil, err
	}
	stdout, err := cmd.StdoutPipe()
	if err != nil {
		return nil, err
	}
	c := &Client{o: o, stdin: stdin, stderr: &ring{limit: 64 << 10}, pending: map[int64]chan reply{}, done: make(chan struct{}),
		background: map[string]*bgTool{}}
	cmd.Stderr = c.stderr
	if cmd.WaitDelay == 0 {
		cmd.WaitDelay = 2 * time.Second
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

func (c *Client) Pid() int              { return c.pid }
func (c *Client) Done() <-chan struct{} { return c.done }
func (c *Client) Stderr() string        { return c.stderr.String() }
func (c *Client) CloseStdin() error     { return c.stdin.Close() }

// ExitErr returns the process's exit error; nil before it exits or when it exited normally.
func (c *Client) ExitErr() error {
	select {
	case <-c.done:
		return c.exitErr
	default:
		return nil
	}
}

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
		if result != nil && len(r.result) > 0 && string(r.result) != "null" {
			if err := json.Unmarshal(r.result, result); err != nil {
				return fmt.Errorf("acp: decode the %s response: %w", method, err)
			}
		}
		return nil
	case <-ctx.Done():
		return ctx.Err()
	}
}

func (c *Client) request(method string, params any) (chan reply, error) {
	id := c.nextID.Add(1)
	ch := make(chan reply, 1)
	c.mu.Lock()
	if c.closed {
		c.mu.Unlock()
		return nil, ErrExited
	}
	c.pending[id] = ch
	c.mu.Unlock()
	if err := c.send(map[string]any{"jsonrpc": "2.0", "id": id, "method": method, "params": params}); err != nil {
		c.mu.Lock()
		delete(c.pending, id)
		c.mu.Unlock()
		return nil, ErrExited
	}
	return ch, nil
}

func (c *Client) notify(method string, params any) error {
	return c.send(map[string]any{"jsonrpc": "2.0", "method": method, "params": params})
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
	at := c.o.Clock.At(line) // when the message was read: the time of what it says
	switch {
	case m.Method != "" && m.ID != nil:
		c.answer(*m.ID, m.Method, m.Params)
	case m.Method != "":
		if m.Method == "session/update" {
			c.update(m.Params, at)
		} else if strings.HasPrefix(m.Method, "_x.ai/") {
			c.xai(m.Method, m.Params)
		}
	case m.ID != nil:
		var id int64
		if json.Unmarshal(*m.ID, &id) != nil {
			return
		}
		c.mu.Lock()
		ch := c.pending[id]
		delete(c.pending, id)
		c.mu.Unlock()
		if ch == nil {
			return
		}
		if m.Error != nil {
			ch <- reply{err: m.Error, at: at}
		} else {
			ch <- reply{result: m.Result, at: at}
		}
	}
}

// answer replies to a request from the agent: a permission request gets the agent's own allow option (allow always
// first, then allow once), or with RejectPermissions its reject option (reject once first, then reject always);
// forms ask the person in any mode. Anything else gets "method not found".
func (c *Client) answer(id json.RawMessage, method string, params json.RawMessage) {
	if method == "elicitation/create" {
		c.askElicitation(id, params)
		return
	}
	if method == "session/request_permission" && c.askPermission(id, params) {
		return
	}
	if method != "session/request_permission" {
		_ = c.send(map[string]any{"jsonrpc": "2.0", "id": id, "error": map[string]any{"code": -32601, "message": "not supported by this client: " + method}})
		return
	}
	var p struct {
		Options []struct {
			OptionID string `json:"optionId"`
			Kind     string `json:"kind"`
		} `json:"options"`
	}
	_ = json.Unmarshal(params, &p)
	choice, kinds := "", []string{"allow_always", "allow_once"}
	if c.o.RejectPermissions {
		kinds = []string{"reject_once", "reject_always"}
	}
	for _, kind := range kinds {
		for _, o := range p.Options {
			if o.Kind == kind && choice == "" {
				choice = o.OptionID
			}
		}
	}
	outcome := map[string]any{"outcome": "cancelled"}
	if choice != "" {
		outcome = map[string]any{"outcome": "selected", "optionId": choice}
	}
	_ = c.send(map[string]any{"jsonrpc": "2.0", "id": id, "result": map[string]any{"outcome": outcome}})
}

func (c *Client) shutdown(err error) {
	c.endPermissions(executor.CancelProcessExited)
	c.mu.Lock()
	c.closed = true
	pending := c.pending
	c.pending = map[int64]chan reply{}
	t := c.turn
	c.mu.Unlock()
	for _, ch := range pending {
		ch <- reply{err: ErrExited}
	}
	if t != nil {
		t.exited()
	}
	c.exitErr = err
	close(c.done)
}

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
