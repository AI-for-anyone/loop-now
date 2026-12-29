// Package ccstream drives a long-running Claude Code process: claude -p --input-format stream-json --output-format
// stream-json --verbose --include-partial-messages. One process handles many turns in a row: each turn writes one user
// message to stdin and reads stdout until that turn's result. An interrupt first sends a control_request (interrupt),
// and sends SIGINT if no confirmation arrives. Unknown types in the output are always ignored, never treated as errors.
package ccstream

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"regexp"
	"runtime"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"loop-now/internal/server/executor"
	"loop-now/internal/server/executor/local/runturn"
	"loop-now/internal/server/messageimage"
)

const (
	// exitGrace is the longest wait after the process exits for stdout/stderr to reach EOF, so a grandchild that
	// inherited the pipes cannot block reading forever.
	exitGrace = 2 * time.Second
	// stderrLimit is the number of bytes the stderr ring buffer keeps.
	stderrLimit = 64 << 10
	// defaultInterruptGrace is the default wait for confirmation after sending the interrupt control message.
	defaultInterruptGrace = 2 * time.Second
	// maxLine is the limit for one line of output (images and long tool results are all on one line).
	maxLine = 64 << 20
	// exitWait is how long a new message waits for a process that is exiting (sent SIGINT or already ended) to exit;
	// after the timeout the process is ended.
	exitWait = 5 * time.Second
)

// Options are the client's parameters.
type Options struct {
	// InterruptGrace is how long to wait for control_response after sending the interrupt control message; after the
	// timeout SIGINT is sent instead. 0 means 2 seconds.
	InterruptGrace time.Duration
	// InitTimeout is the limit on waiting for system/init after the process writes its first message: on timeout it
	// counts as a start failure and the process is ended. 0 means no limit.
	InitTimeout time.Duration
	// Kill ends the process (together with its process group); nil means only the process itself is ended.
	Kill func(pid int) error
	// MaxLine is the limit for one line of output; 0 means 64 MiB (images and long tool results are all on one line).
	MaxLine int
	// SelfQuiet ends a turn Claude Code began by itself once no output has come for this long (its result may be
	// lost), so the next message does not wait for it for good; 0 means 10 minutes.
	SelfQuiet time.Duration
	// Clock tells when each line of output was read, which times the model calls; nil is the wall clock.
	Clock runturn.Clock
}

// Observer receives usage and events whether or not a turn is in progress; inTurn tells whether it happened during a
// turn. Calls happen on the reader goroutine; implementations must return quickly and must not call Client methods
// synchronously from a callback. One that is also a runturn.CompactionObserver hears of the compactions Claude Code
// reports.
type Observer interface {
	// Usage is the per-model usage given at the end of a turn (model_usage_since_last_result in result, one per model).
	Usage(u Usage, inTurn bool)
	// RateLimit is the rate_limit_info of rate_limit_event, passed on as is.
	RateLimit(info map[string]any, inTurn bool)
}

// BackgroundObserver is an Observer that also hears of background tasks: work Claude Code runs in the background (a
// Bash command with run_in_background, a sub-agent) that outlives the turn that started it.
type BackgroundObserver interface {
	// TaskStarted is a task moved to the background (once per task).
	TaskStarted(t Task)
	// TaskEnded is its end (once per task).
	TaskEnded(e TaskEnd)
}

// Task is a background task as Claude Code reports it. Command is the Bash command that started it, when it is one.
type Task struct {
	ID, ToolUseID, Type, Description, Command string
}

// TaskEnd is how a background task ended: Status is completed, failed or stopped; OutputFile is where Claude Code wrote
// its output; Summary is Claude Code's one-line account. InTurn is whether a turn was going on when the end came (the
// client's, or one of Claude Code's own); after an end between turns, Claude Code begins a turn of its own about it.
type TaskEnd struct {
	ID, Status, OutputFile, Summary string
	InTurn                          bool
}

// Usage is one model's usage in a turn. Calls is how many model calls of the session itself used the model (a
// sub-Agent's calls are counted in the tokens but are not the session's context), and Context the sum of the context
// each of them was sent (input with cache reads and writes, as its assistant message says).
type Usage struct {
	Model      string
	Input      int64
	Output     int64
	CacheRead  int64
	CacheWrite int64
	Reasoning  *int64
	Calls      *int64
	Context    *int64
}

// Init holds the fields of the process's system/init report that the platform cares about. SlashCommands are the
// names of every command and Skill, Skills those of the Skills, TerminalCommands those that only work in Claude Code's
// own terminal screen.
type Init struct {
	SessionID        string
	Model            string
	Version          string
	Tools            []string
	Skills           []string
	SlashCommands    []string
	TerminalCommands []string
	MCPServers       []MCPServer
}

// Command is one command or Skill in Claude Code's answer to initialize: its name, description, argument hint and
// aliases, and whether it is part of Claude Code itself.
type Command struct {
	Name         string   `json:"name"`
	Description  string   `json:"description"`
	ArgumentHint string   `json:"argumentHint"`
	Aliases      []string `json:"aliases"`
	Builtin      bool     `json:"builtin"`
}

// Compaction is what Claude Code says of a compaction it did (system/compact_boundary): its trigger (manual for
// /compact, auto for one it did by itself) and the context before and after.
type Compaction struct {
	Trigger    string `json:"trigger"`
	PreTokens  int64  `json:"pre_tokens"`
	PostTokens *int64 `json:"post_tokens"`
}

// report is the compaction as the platform records it; a trigger other than manual is Claude Code's own doing.
func (c Compaction) report() runturn.Compaction {
	out := runturn.Compaction{Reason: runturn.CompactionAuto, TokensAfter: c.PostTokens}
	if c.Trigger == runturn.CompactionManual {
		out.Reason = runturn.CompactionManual
	}
	if c.PreTokens > 0 {
		before := c.PreTokens
		out.TokensBefore = &before
	}
	return out
}

// controlReply is Claude Code's answer to a control request: success with its response, or the error it gave.
type controlReply struct {
	ok       bool
	response json.RawMessage
	err      string
}

// MCPServer is the state of one MCP server in init.
type MCPServer struct {
	Name   string `json:"name"`
	Status string `json:"status"`
}

// ResultInfo holds the raw fields of the latest turn's result, so the caller can further work out the failure reason
// (for example, not logged in).
type ResultInfo struct {
	Subtype        string
	IsError        bool
	TerminalReason string
	APIErrorStatus *int
	Result         string
}

// Client is the client of one Claude Code process.
type Client struct {
	o       Options
	stdin   io.WriteCloser
	writeMu sync.Mutex
	process *os.Process
	pid     int
	stderr  *ringBuffer
	nextID  atomic.Uint64

	mu       sync.Mutex
	turn     *turn
	observer Observer
	// selfTurns receives the turns Claude Code begins by itself (its reply after background work ended); nil drops them.
	selfTurns func() runturn.SelfTurn
	// selfOpening is closed once the turn Claude Code has begun by itself is open (its place is made by selfTurns
	// meanwhile); nil when none is opening. A message waits for it like for the turn.
	selfOpening chan struct{}
	// commands are the Bash commands of recent tool calls, by tool_use id (to label background tasks); tasks are the
	// background tasks reported, foreground the tasks not (yet) in the background, ended those whose end was reported.
	// All are used by the reader goroutine only.
	commands   map[string]string
	tasks      map[string]bool
	foreground map[string]Task
	ended      map[string]bool
	// stale counts the task notifications of tasks this process never started (an earlier process left them running)
	// that Claude Code has not settled yet: it settles them with turns of its own that show no output, before it reads
	// the next message. staleSeen are their ids; turnOutput tells whether the turn under way has shown output. All are
	// used by the reader goroutine only.
	stale      int
	staleSeen  map[string]bool
	turnOutput bool
	// calls are the session's own model calls since the last result, by model (see callModel), and callIDs the ids of
	// their messages; used by the reader goroutine only.
	calls   map[string]*modelCalls
	callIDs map[string]bool
	// windows are the context windows Claude Code last reported, by model (see callModel); reader goroutine only.
	windows  map[string]int64
	init     *Init
	initSeen chan struct{} // closed once the first init has come
	last     ResultInfo
	controls map[string]chan controlReply // request_id of a control request the client sent -> Claude Code's answer
	// compaction is the latest compaction Claude Code reported (see TakeCompaction).
	compaction *Compaction
	// permit answers can_use_tool requests; asking cancels each request still waiting for its answer, by request_id.
	permit  PermissionFunc
	asking  map[string]context.CancelCauseFunc
	closed  bool // stdout has ended
	exiting bool // SIGINT sent or process ended: it is sure to exit, so no new messages are written

	done    chan struct{}
	exitErr error
}

// Start starts cmd with stdin/stdout pipes (the caller has set Path/Args/Env/Dir/SysProcAttr), writing stderr into a
// bounded ring buffer. When cmd.WaitDelay is zero it is set to exitGrace.
func Start(cmd *exec.Cmd, o Options) (*Client, error) {
	if cmd.Stdin != nil || cmd.Stdout != nil {
		return nil, errors.New("ccstream: cmd.Stdin and cmd.Stdout must be nil; the client takes them over")
	}
	if o.InterruptGrace <= 0 {
		o.InterruptGrace = defaultInterruptGrace
	}
	if o.MaxLine <= 0 {
		o.MaxLine = maxLine
	}
	if o.SelfQuiet <= 0 {
		o.SelfQuiet = 10 * time.Minute
	}
	stdin, err := cmd.StdinPipe()
	if err != nil {
		return nil, err
	}
	stdout, err := cmd.StdoutPipe()
	if err != nil {
		return nil, err
	}
	ring := newRingBuffer(stderrLimit)
	if cmd.Stderr != nil {
		cmd.Stderr = io.MultiWriter(cmd.Stderr, ring)
	} else {
		cmd.Stderr = ring
	}
	if cmd.WaitDelay == 0 {
		cmd.WaitDelay = exitGrace
	}
	if err := cmd.Start(); err != nil {
		return nil, err
	}
	c := &Client{o: o, stdin: stdin, process: cmd.Process, pid: cmd.Process.Pid, stderr: ring, controls: map[string]chan controlReply{}, done: make(chan struct{}), initSeen: make(chan struct{}),
		commands: map[string]string{}, tasks: map[string]bool{}, foreground: map[string]Task{}, ended: map[string]bool{}, staleSeen: map[string]bool{},
		calls: map[string]*modelCalls{}, callIDs: map[string]bool{}, windows: map[string]int64{}}
	readerDone := make(chan struct{})
	go func() {
		defer close(readerDone)
		c.readLoop(stdout)
	}()
	go func() {
		err := cmd.Wait()
		select {
		case <-readerDone:
		case <-time.After(exitGrace):
		}
		// Announce that the process has exited (Done) first, then end the turn in progress: by the time the caller gets
		// this turn's result, the process is known to be gone.
		finish := c.shutdown(err)
		close(c.done)
		finish()
	}()
	return c, nil
}

// Done is closed after the process exits (and its output has been read in full or the grace period has passed).
func (c *Client) Done() <-chan struct{} { return c.done }

// ExitErr returns the process's exit error; nil when the process has not exited or exited normally.
func (c *Client) ExitErr() error {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.exitErr
}

// Pid returns the process ID.
func (c *Client) Pid() int { return c.pid }

// Stderr returns the end of the error output.
func (c *Client) Stderr() string { return c.stderr.String() }

// CloseStdin closes stdin: claude exits after finishing the turn at hand.
func (c *Client) CloseStdin() error { return c.stdin.Close() }

// SetObserver sets the observer.
func (c *Client) SetObserver(o Observer) {
	c.mu.Lock()
	c.observer = o
	c.mu.Unlock()
}

// SetSelfTurns sets where the turns Claude Code begins by itself go.
func (c *Client) SetSelfTurns(f func() runturn.SelfTurn) {
	c.mu.Lock()
	c.selfTurns = f
	c.mu.Unlock()
}

// StopTask asks Claude Code to stop a background task (control request stop_task) and waits for its answer; the end
// is reported to the observer as Claude Code gives it. A task Claude Code does not have running is a
// *TaskNotRunningError.
func (c *Client) StopTask(ctx context.Context, taskID string) error {
	r, err := c.control(ctx, "loop-now-stop-task-", map[string]any{"subtype": "stop_task", "task_id": taskID})
	if err != nil {
		return err
	}
	if !r.ok {
		if e := taskNotRunning(taskID, r.err); e != nil {
			return e
		}
		return fmt.Errorf("ccstream: Claude Code refused to stop task %s: %s", taskID, r.err)
	}
	return nil
}

// TaskNotRunningError is Claude Code's answer to a stop of a background task it does not have running: it does not
// know the task (Status empty), or the task has ended without a word to the client (Status is how, as Claude Code keeps
// it: completed, failed, killed).
type TaskNotRunningError struct {
	ID, Status string
}

func (e *TaskNotRunningError) Error() string {
	if e.Status == "" {
		return "ccstream: Claude Code does not know task " + e.ID
	}
	return "ccstream: task " + e.ID + " is not running in Claude Code (status: " + e.Status + ")"
}

// notRunningStatus finds the status in Claude Code's refusal of a stop of a task that has ended.
var notRunningStatus = regexp.MustCompile(`is not running \(status: ([A-Za-z_]+)\)`)

// taskNotRunning reads Claude Code's refusal of a stop (as claude 2.1.337 words it: "No task found with ID: <id>. …",
// "Task <id> is not running (status: <status>)"); nil for any other refusal.
func taskNotRunning(id, refusal string) error {
	if m := notRunningStatus.FindStringSubmatch(refusal); m != nil {
		return &TaskNotRunningError{ID: id, Status: m[1]}
	}
	if strings.Contains(refusal, "No task found with ID") {
		return &TaskNotRunningError{ID: id}
	}
	return nil
}

// initialize sends the control request initialize (which also answers after the first turn began, and needs no model
// call) and reads its answer into out.
func (c *Client) initialize(ctx context.Context, out any) error {
	r, err := c.control(ctx, "loop-now-initialize-", map[string]any{"subtype": "initialize"})
	if err != nil {
		return err
	}
	if !r.ok {
		return fmt.Errorf("ccstream: Claude Code refused initialize: %s", r.err)
	}
	if err := json.Unmarshal(r.response, out); err != nil {
		return fmt.Errorf("ccstream: parse the answer to initialize: %w", err)
	}
	return nil
}

// Commands asks Claude Code for its commands and Skills.
func (c *Client) Commands(ctx context.Context) ([]Command, error) {
	var out struct {
		Commands []Command `json:"commands"`
	}
	if err := c.initialize(ctx, &out); err != nil {
		return nil, err
	}
	return out.Commands, nil
}

// Model is one row of the models Claude Code offers its login: Value is what --model takes (a name such as opus, or a
// version's id), ResolvedModel the id of the version it runs; Efforts are its --effort values, none when it has none.
type Model struct {
	Value         string   `json:"value"`
	ResolvedModel string   `json:"resolvedModel"`
	DisplayName   string   `json:"displayName"`
	Efforts       []string `json:"supportedEffortLevels"`
}

// ModelList is what Claude Code offers. LoggedOut means that it has no login: the list is then not an account's. An older
// claude gives no models.
type ModelList struct {
	Version   string
	LoggedOut bool
	Models    []Model
}

// Models asks Claude Code for the models it offers. A claude started with a --model it does not know adds that name to
// the list (measured on 2.1.356), so ask one started without.
func (c *Client) Models(ctx context.Context) (ModelList, error) {
	var out struct {
		Version string  `json:"claude_code_version"`
		Models  []Model `json:"models"`
		Account struct {
			TokenSource  string `json:"tokenSource"`
			APIKeySource string `json:"apiKeySource"`
			APIProvider  string `json:"apiProvider"`
		} `json:"account"`
	}
	if err := c.initialize(ctx, &out); err != nil {
		return ModelList{}, err
	}
	a := out.Account
	// Signed out, 2.1.356 says tokenSource none and nothing of a key. With an API key it says none too, with the key's
	// source beside it; on another provider (Amazon Bedrock) it names the provider only.
	none := func(source string) bool { return source == "" || source == "none" }
	return ModelList{Version: out.Version, Models: out.Models,
		LoggedOut: a.TokenSource == "none" && none(a.APIKeySource) && (a.APIProvider == "" || a.APIProvider == "firstParty")}, nil
}

// ContextWindow asks Claude Code how large the context of a model is; 0 when it does not say. The model is chosen for the
// question by the session's flag settings, which change nothing on disk: set_model would do too, but sends a model
// request to check a version's id (measured on 2.1.356), and this must cost nothing.
func (c *Client) ContextWindow(ctx context.Context, model string) (int, error) {
	r, err := c.control(ctx, "loop-now-size-model-", map[string]any{"subtype": "apply_flag_settings", "settings": map[string]any{"model": model}})
	if err != nil || !r.ok {
		return 0, err
	}
	if r, err = c.control(ctx, "loop-now-size-", map[string]any{"subtype": "get_context_usage"}); err != nil || !r.ok {
		return 0, err
	}
	var out struct {
		RawMaxTokens int `json:"rawMaxTokens"`
	}
	if json.Unmarshal(r.response, &out) != nil {
		return 0, nil
	}
	return max(out.RawMaxTokens, 0), nil
}

// AppliedModel is the id of the model the session really runs, as Claude Code has worked it out from --model, its
// settings and the versions it has retired; empty when it does not say.
func (c *Client) AppliedModel(ctx context.Context) (string, error) {
	r, err := c.control(ctx, "loop-now-settings-", map[string]any{"subtype": "get_settings"})
	if err != nil || !r.ok {
		return "", err
	}
	var out struct {
		Applied struct {
			Model string `json:"model"`
		} `json:"applied"`
	}
	_ = json.Unmarshal(r.response, &out)
	return out.Applied.Model, nil
}

// SetModel switches the model of the session's next turns (control request set_model, as the Agent SDK's setModel
// sends it; measured on claude 2.1.333) and returns the id of the model they run on, as Claude Code answers it (empty
// when it does not say). An unknown model is refused.
func (c *Client) SetModel(ctx context.Context, model string) (string, error) {
	r, err := c.control(ctx, "loop-now-set-model-", map[string]any{"subtype": "set_model", "model": model})
	if err != nil {
		return "", err
	}
	if !r.ok {
		return "", fmt.Errorf("ccstream: Claude Code refused set_model %s: %s", model, r.err)
	}
	var out struct {
		Model string `json:"model"`
	}
	_ = json.Unmarshal(r.response, &out)
	return out.Model, nil
}

// SetEffort switches the effort of the session's next turns (control request apply_flag_settings with effortLevel, which
// overrides --effort; measured on claude 2.1.333); empty goes back to the model's default.
func (c *Client) SetEffort(ctx context.Context, effort string) error {
	var level any
	if effort != "" {
		level = effort
	}
	r, err := c.control(ctx, "loop-now-set-effort-", map[string]any{"subtype": "apply_flag_settings", "settings": map[string]any{"effortLevel": level}})
	if err != nil {
		return err
	}
	if !r.ok {
		return fmt.Errorf("ccstream: Claude Code refused effort %q: %s", effort, r.err)
	}
	return nil
}

// control sends a control request and waits for Claude Code's answer; runturn.ErrExited when the process ends first.
func (c *Client) control(ctx context.Context, prefix string, request map[string]any) (controlReply, error) {
	id := prefix + strconv.FormatUint(c.nextID.Add(1), 10)
	ack := make(chan controlReply, 1)
	c.mu.Lock()
	if c.closed {
		c.mu.Unlock()
		return controlReply{}, runturn.ErrExited
	}
	c.controls[id] = ack
	c.mu.Unlock()
	defer func() {
		c.mu.Lock()
		delete(c.controls, id)
		c.mu.Unlock()
	}()
	b, _ := json.Marshal(map[string]any{"type": "control_request", "request_id": id, "request": request})
	if err := c.write(b); err != nil {
		return controlReply{}, err
	}
	select {
	case r, open := <-ack:
		if !open {
			return controlReply{}, runturn.ErrExited
		}
		return r, nil
	case <-ctx.Done():
		return controlReply{}, ctx.Err()
	case <-c.done:
		return controlReply{}, runturn.ErrExited
	}
}

// InitSeen is closed once Claude Code has sent its first init (at the start of the first turn).
func (c *Client) InitSeen() <-chan struct{} { return c.initSeen }

// TakeCompaction returns the compaction Claude Code reported since the last call, and forgets it; nil when none.
func (c *Client) TakeCompaction() *Compaction {
	c.mu.Lock()
	defer c.mu.Unlock()
	out := c.compaction
	c.compaction = nil
	return out
}

// Init returns the latest system/init; nil when none has been received yet.
func (c *Client) Init() *Init {
	c.mu.Lock()
	defer c.mu.Unlock()
	if c.init == nil {
		return nil
	}
	i := *c.init
	return &i
}

// LastResult returns the raw fields of the latest turn's result.
func (c *Client) LastResult() ResultInfo {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.last
}

// Prompt sends one message and waits for the turn to end. When the process has already exited it returns
// runturn.ErrExited; when the process exits during the turn it returns a failed result (runtime_start_failed if it
// exits before the first turn's init, runtime_exited after that). When ctx ends it stops waiting (the turn carries on
// in the process as usual).
func (c *Client) Prompt(ctx context.Context, text string, sink runturn.Sink, images ...messageimage.Content) (runturn.Result, error) {
	if sink == nil {
		sink = nopSink{}
	}
	line, err := userLine(text, images)
	if err != nil {
		return runturn.Result{}, err
	}
	c.mu.Lock()
	if c.closed {
		c.mu.Unlock()
		return c.exitedBeforeTurn()
	}
	if c.exiting {
		// A process that was sent SIGINT on interrupt is sure to exit afterwards, and a message written to it would be
		// lost: do not write; wait for it to exit and let the caller start a new process with --resume.
		c.mu.Unlock()
		c.awaitExit()
		return runturn.Result{}, runturn.ErrExited
	}
	if wait := c.selfOpening; wait != nil || (c.turn != nil && c.turn.self) {
		// Claude Code is in a turn of its own (or has begun one that is being opened): the message would only be read
		// after it. Wait for it to end, so its output is not taken for the reply to this message.
		if wait == nil {
			wait = c.turn.done
		}
		c.mu.Unlock()
		select {
		case <-wait:
		case <-ctx.Done():
			return runturn.Result{}, ctx.Err()
		}
		return c.Prompt(ctx, text, sink, images...)
	}
	if c.turn != nil {
		c.mu.Unlock()
		return runturn.Result{}, errors.New("ccstream: the previous turn has not ended yet")
	}
	t := newTurn(sink)
	sent := c.o.Clock.At(nil)
	t.calls = runturn.NewCalls(sink, &sent)
	c.turn = t
	waitInit := c.init == nil && c.o.InitTimeout > 0
	c.mu.Unlock()
	if err := c.write(line); err != nil {
		// Failing to write most likely means the process has already exited: wait for the wrap-up (with a limit) before
		// deciding, so that exiting right at startup is reliably reported as a start failure.
		select {
		case <-c.done:
		case <-time.After(exitGrace):
		}
		c.mu.Lock()
		closed := c.closed
		if c.turn == t {
			c.turn = nil
		}
		c.mu.Unlock()
		if closed {
			return c.exitedBeforeTurn()
		}
		return runturn.Result{}, fmt.Errorf("ccstream: write the message: %w", err)
	}
	if waitInit {
		timer := time.AfterFunc(c.o.InitTimeout, func() { c.initTimedOut(t) })
		defer timer.Stop()
	}
	select {
	case <-t.done:
		return t.result, nil
	case <-ctx.Done():
		c.mu.Lock()
		if c.turn == t {
			t.detached = true
		}
		c.mu.Unlock()
		return runturn.Result{}, ctx.Err()
	}
}

// exitedBeforeTurn is the result when a message could not be handed to a process that has exited: if no init was ever
// received it counts as a start failure (for example, an unknown argument made it exit right at startup); otherwise it
// returns runturn.ErrExited.
func (c *Client) exitedBeforeTurn() (runturn.Result, error) {
	c.mu.Lock()
	started := c.init != nil
	c.mu.Unlock()
	if !started {
		return runturn.Result{Outcome: runturn.OutcomeFailed, ErrorCode: codeStartFailed, ErrorMessage: "Claude Code exited before the first turn started."}, nil
	}
	return runturn.Result{}, runturn.ErrExited
}

// initTimedOut ends the process when the first turn gets no init for too long: the turn ends as a start failure as the
// process exits.
func (c *Client) initTimedOut(t *turn) {
	c.mu.Lock()
	stuck := c.init == nil && c.turn == t
	if stuck {
		t.initTimeout = true
	}
	c.mu.Unlock()
	if stuck {
		c.kill()
	}
}

// Abort interrupts the turn in progress: it first sends the interrupt control message, and if there is no confirmation
// within InterruptGrace it sends SIGINT (not available on Windows, where the process is ended instead). When called
// again in the same turn: if the signal was already sent it does nothing; if the interrupt was confirmed but the turn
// still does not end, it sends the signal once more. With no turn in progress it does nothing.
func (c *Client) Abort(ctx context.Context) error {
	c.mu.Lock()
	t := c.turn
	if c.closed {
		c.mu.Unlock()
		return runturn.ErrExited
	}
	if t == nil {
		c.mu.Unlock()
		return nil
	}
	t.interrupted = true
	switch {
	case t.signalled:
		c.mu.Unlock()
		return nil
	case !t.ackedAt.IsZero():
		late := time.Since(t.ackedAt) > c.o.InterruptGrace
		if late {
			t.signalled = true
		}
		c.mu.Unlock()
		if late {
			c.interruptSignal()
		}
		return nil
	}
	id := "loop-now-interrupt-" + strconv.FormatUint(c.nextID.Add(1), 10)
	ack := make(chan controlReply, 1)
	c.controls[id] = ack
	c.mu.Unlock()
	defer func() {
		c.mu.Lock()
		delete(c.controls, id)
		c.mu.Unlock()
	}()
	b, _ := json.Marshal(map[string]any{"type": "control_request", "request_id": id, "request": map[string]any{"subtype": "interrupt"}})
	ok := false
	if c.write(b) == nil {
		timer := time.NewTimer(c.o.InterruptGrace)
		defer timer.Stop()
		select {
		case r := <-ack:
			ok = r.ok
		case <-timer.C:
		case <-ctx.Done():
		case <-c.done:
			return runturn.ErrExited
		}
	}
	c.mu.Lock()
	if ok {
		t.ackedAt = time.Now()
	} else {
		t.signalled = true
	}
	c.mu.Unlock()
	if !ok {
		c.interruptSignal()
	}
	return nil
}

// interruptSignal sends SIGINT: the current turn ends with error_during_execution, then the process exits, and the
// caller starts a new process with --resume for the next message.
func (c *Client) interruptSignal() {
	if runtime.GOOS == "windows" {
		c.kill()
		return
	}
	c.markExiting()
	_ = c.process.Signal(os.Interrupt)
}

func (c *Client) kill() {
	c.markExiting()
	if c.o.Kill != nil {
		_ = c.o.Kill(c.pid)
		return
	}
	_ = c.process.Kill()
}

func (c *Client) markExiting() {
	c.mu.Lock()
	c.exiting = true
	c.mu.Unlock()
}

// Exiting reports whether the process is already exiting (SIGINT sent, or already ended): such a process must not be
// given new messages.
func (c *Client) Exiting() bool {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.exiting || c.closed
}

// awaitExit waits for an exiting process to exit; past the limit it ends the process and waits a little longer for the
// wrap-up.
func (c *Client) awaitExit() {
	select {
	case <-c.done:
		return
	case <-time.After(exitWait):
	}
	c.kill()
	select {
	case <-c.done:
	case <-time.After(exitGrace + time.Second):
	}
}

func (c *Client) write(line []byte) error {
	c.writeMu.Lock()
	defer c.writeMu.Unlock()
	_, err := c.stdin.Write(append(line, '\n'))
	return err
}

// readLoop reads the output line by line. When reading stops with an error (for example, a line over the limit) rather
// than EOF, it ends the process: otherwise the process would hang writing to stdout and the turn would never get a
// result; once the process exits, the turn ends with runtime_exited.
func (c *Client) readLoop(r io.Reader) {
	sc := bufio.NewScanner(r)
	sc.Buffer(make([]byte, 0, min(64<<10, c.o.MaxLine)), c.o.MaxLine)
	for sc.Scan() {
		c.handleLine(sc.Bytes())
	}
	if sc.Err() != nil {
		c.kill()
		_, _ = io.Copy(io.Discard, r)
	}
}

// shutdown wraps up after the process exits: it records the exit error, marks the client as ended, and returns a
// function that ends the turn in progress and gives up interrupts waiting for confirmation (called after Done is
// announced).
func (c *Client) shutdown(exitErr error) func() {
	c.mu.Lock()
	c.exitErr = exitErr
	c.closed = true
	c.cancelAskingLocked(executor.CancelProcessExited)
	t := c.turn
	c.turn = nil
	started := c.init != nil
	var pending []chan controlReply
	for id, ch := range c.controls {
		delete(c.controls, id)
		pending = append(pending, ch)
	}
	c.mu.Unlock()
	return func() {
		for _, ch := range pending {
			close(ch)
		}
		if t != nil {
			t.exited(started)
		}
	}
}

// userLine is one user message: the content is a string when there are no images, and a text block plus base64 image
// blocks when there are.
func userLine(text string, images []messageimage.Content) ([]byte, error) {
	var content any = text
	if len(images) > 0 {
		blocks := []map[string]any{{"type": "text", "text": text}}
		for _, img := range images {
			blocks = append(blocks, map[string]any{"type": "image", "source": map[string]any{"type": "base64", "media_type": img.MimeType, "data": img.Data}})
		}
		content = blocks
	}
	return json.Marshal(map[string]any{"type": "user", "message": map[string]any{"role": "user", "content": content}, "parent_tool_use_id": nil})
}

type nopSink struct{}

func (nopSink) TextDelta(string)               {}
func (nopSink) ToolStarted(string, string)     {}
func (nopSink) ToolEnded(string, string, bool) {}

// Failure codes, matching executor's RunErrorCode.
const (
	codeStartFailed = executor.ErrRuntimeStartFailed
	codeExited      = executor.ErrRuntimeExited
	codeError       = executor.ErrRuntimeError
)
