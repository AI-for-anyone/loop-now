package local

import (
	"context"
	"encoding/json"
	"errors"
	"log/slog"
	"maps"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/google/uuid"

	"loop-now/internal/procgroup"
	"loop-now/internal/server/agentconfig"
	"loop-now/internal/server/claudecli"
	"loop-now/internal/server/cliauth"
	"loop-now/internal/server/clicredential"
	"loop-now/internal/server/clitemplate"
	"loop-now/internal/server/executor"
	"loop-now/internal/server/executor/local/runturn"
	"loop-now/internal/server/modelcatalog"
	"loop-now/internal/server/pluginhost"
	"loop-now/internal/server/store"
	"loop-now/internal/server/toolcommand"
)

// Source is the data source the executor reads config from and writes state back to; agentconfig.Service implements it.
type Source interface {
	ExecutionSnapshot(ctx context.Context, agentID uuid.UUID) (agentconfig.Snapshot, error)
	ReadBlob(ctx context.Context, sha string) ([]byte, error)
	SourceFilesForSync(ctx context.Context, sourceID uuid.UUID) ([]store.SyncFile, error)
	MarkSourceSynced(ctx context.Context, sourceID uuid.UUID, processed []store.SyncFile) error
	// RecordSessionFile records a session file confirmed written by the given runtime (the driver's runtime id).
	RecordSessionFile(ctx context.Context, agentID uuid.UUID, runtime, path string) error
	MarkSessionMissing(ctx context.Context, agentID uuid.UUID, runID *uuid.UUID) error
	DeletedAgentIDs(ctx context.Context) ([]uuid.UUID, error)
	LocalDirectoryPaths(ctx context.Context) ([]string, error)
}

// Options are the local executor's parameters, all taken from the config and the startup checks.
type Options struct {
	Models modelcatalog.Reader
	// Hooks calls the plugins' run.before_start before each turn starts; nil means it is not called.
	Hooks pluginhost.Hooker
	// Permissions records what a runtime asks to do in a mode other than full and waits for a person's answer; when
	// nil, every such request is rejected.
	Permissions               executor.PermissionAsker
	LarkFactory               func(context.Context, LarkRuntimeRequest) (LarkRuntime, error)
	GoogleResolver            cliauth.GrantResolver
	GoogleRuntimeEntry        string
	CodexServiceTierExtension string
	// PiPermissionGateExtension is Loop Now's permission gate for Pi (auth-helper/pi-permission-gate.mjs), loaded in the
	// permission modes other than Full access; Pi does not start in them when it is missing or not this build's.
	PiPermissionGateExtension string
	// PiToolsExtension is Loop Now's own tools for Pi (auth-helper/pi-loop-now-tools.mjs), loaded for an Agent that is
	// given some; Pi does not start for one when it is missing or not this build's.
	PiToolsExtension string
	WorkRoot         string
	// PiBin is the pi executable (tests); empty means look it up on the PATH of the user's login shell (UserPath).
	PiBin        string
	GitBin       string
	ExecBasePath string
	Passthrough  []string
	Getenv       func(string) string
	Username     string
	MaxProcesses int
	IdleTimeout  time.Duration
	StartTimeout time.Duration
	StopGrace    time.Duration
	AbortTimeout time.Duration
	CloneTimeout time.Duration
	InstanceID   uuid.UUID
	Hostname     string
	// StderrTailBytes is how much of the end of Pi's stderr goes into error messages and run records; 0 means 1000.
	StderrTailBytes int
	// SessionCheckInterval is how often, while a turn runs, the executor asks whether the runtime has saved the session
	// yet, to record it before the turn ends (so a turn that never ends, for example when the app quits, is not
	// forgotten); 0 means one second.
	SessionCheckInterval time.Duration
	// Observer receives run records; nil means they are discarded.
	Observer executor.Observer
	// Tokens issues an Agent token for every Pi process started; nil means no token is injected (for tests).
	Tokens TokenIssuer
	// AgentURL is the LOOPCTL_AGENT_URL injected into Pi: the full base URL of the Agent-only API on the loopback
	// listener.
	AgentURL string
	// LoopctlBinDir is the directory of the installed loopctl of the same version, put at the front of the Agent's run
	// PATH; empty means it is not added (for tests).
	LoopctlBinDir string
	// ContextDir is the root of the project and global context folders; empty means no context entry and no path notes
	// are injected (for tests).
	ContextDir string
	// UserPath returns the directories of the user's PATH (appended after the run PATH when
	// “用本机的 CLI” ("Use local CLIs") is on); nil means nothing is appended.
	UserPath func(context.Context) []string
	// RealHome returns the real home directory of the user running the server process (used as Pi's HOME when
	// “用本机的登录状态” ("Use local logins") is on; the Claude Code runtime always uses it); nil means os.UserHomeDir.
	RealHome func() (string, error)
	// ClaudeBin is the claude executable; empty means look it up on the PATH of the user's login shell (UserPath).
	ClaudeBin string
	// CodexBin is the codex executable; empty means look it up on the PATH of the user's login shell (UserPath).
	CodexBin string
	// GrokBin and AntigravityBin are the grok and agy executables; empty means look them up on the PATH of the user's
	// login shell (UserPath).
	GrokBin, AntigravityBin string
	// BackgroundStopWait is how long stopping background tasks waits for the runtime to report their end before
	// returning them as they are; 0 means 3 seconds.
	BackgroundStopWait time.Duration
	// BackgroundStopSettle is how long after a stop was asked for a background task still running ends as unknown:
	// the runtime did not confirm the end (or did not answer); 0 means 30 seconds.
	BackgroundStopSettle time.Duration
	// ACPBackgroundWait is how long a task instance's turn that waits for its background tasks (after its prompt has
	// returned, on any runtime) may hear nothing from the runtime before it stops them (task_limit) and ends; 0 means 30
	// minutes.
	ACPBackgroundWait time.Duration
	// TextTempDir is where "Write with AI" makes the empty folder each run of a CLI works in (removed afterwards); empty
	// means the system's temporary folder.
	TextTempDir string
	// BrowserRelease is told when an Agent or a task instance is released (deleted, or its task ended), so its browser
	// tabs close; nil does nothing.
	BrowserRelease func(id uuid.UUID)
	// ModelRetryWait waits before a start tries again a model its runtime did not know yet (see acpModelRetryDelays);
	// nil waits for the time, or until ctx ends (tests pass their own).
	ModelRetryWait func(ctx context.Context, d time.Duration) error
}

// TokenIssuer issues and revokes Agent tokens. A token is issued before Pi starts and revoked when the process stops,
// exits or is discarded.
type TokenIssuer interface {
	IssueAgentToken(ctx context.Context, agentID uuid.UUID) (id uuid.UUID, token string, err error)
	RevokeAgentToken(ctx context.Context, id uuid.UUID) error
}

// Executor is the local executor.
type Executor struct {
	sessionCache sync.Map     // session file path -> sessionMeta (for the /resume list)
	acpLogins    sync.Map     // ACP runtime id -> its last login conclusion (acpcli.LoggedIn, LoggedOut or Unknown)
	piLogin      atomic.Value // Pi's last login conclusion (acpcli.LoggedIn or LoggedOut), a string
	claudeSizes  claudeSizes  // the context windows of Claude Code's models, asked once per version of the CLI
	o            Options
	src          Source
	tmpl         *clitemplate.Catalog
	inst         *clitemplate.Installer
	log          *slog.Logger
	obs          executor.Observer

	mu       sync.Mutex
	procs    map[uuid.UUID]*proc
	starting int
	runs     map[uuid.UUID]*run
	waiters  []chan struct{}
	closed   bool
	handoffs map[uuid.UUID]*RuntimeHandoff
	live     map[*proc]struct{} // includes detached processes until stop/bridge cleanup is confirmed
	pending  map[uuid.UUID]int
	closedCh chan struct{}
	claude   *claudecli.Probe // cache of claude's version and session record directory
	// followUps turns the replies a CLI gives by itself into runs (see SetFollowUps); nil until set.
	followUps atomic.Pointer[executor.FollowUpHost]
	// followUpQueue holds, per Agent, the replies its CLI began by itself that no run has taken yet (guarded by mu).
	followUpQueue map[uuid.UUID][]*followUp
}

type proc struct {
	recoveryIdentity   *RuntimeProcessIdentity // immutable kernel identity captured at launch
	larkRuntime        *larkResource
	larkBinding        *clicredential.LarkBinding
	googleBridge       *cliauth.Broker
	log                *slog.Logger
	agentID            uuid.UUID
	rt                 runtimeProcess // runtime process; the driver knows its concrete type, everything else uses only this
	drv                driver
	runtimeIdentity    string      // runtime name plus its own fingerprint; a change means restart
	sessionStale       atomic.Bool // runtime switched: do not record its session file back any more
	sessionUntracked   atomic.Bool // runtime's session record not found: not a save failure; next start opens a new session
	restartVersion     int64       // the config's restart version at start (see agentconfig.Snapshot.RestartVersion)
	promptIdentity     string
	localIdentity      string // fingerprint of local mode (directory and PATH switches); a change means restart with the new config
	credentialIdentity string
	provider           string // the model provider: a change of it restarts the process
	// cli is the executable it was started from: a turn finding the runtime's CLI changed since restarts it while it
	// is idle (see Executor.renewal).
	cli cliFile
	// startModels are the models listed for its provider when it started (nil: not known); a switch to another one
	// restarts it (see Executor.renewal).
	startModels map[string]bool
	// choice is the model, thinking level and service tier its turns run on; it changes when the process switches to
	// another in place (see modelSwitcher). Read from any goroutine.
	choice      atomic.Pointer[modelChoice]
	startedAt   time.Time
	sessionFile string // session file path reported by Pi
	sessMu      sync.Mutex
	recorded    string // session file path already written to the database (guarded by sessMu)
	busy        bool
	lastUsed    time.Time
	idleTimer   *time.Timer
	dirs        agentDirs
	cwd         string       // where the CLI works (workDir)
	mode        string       // the permission mode the runtime runs in (permissionMode)
	ownConfig   bool         // the runtime loads the person's own CLI configuration (localConfig)
	toolServers []toolServer // Loop Now's own tools the Agent is given (toolServersOf)
	openTools   *openTools   // the tool calls of its replies still open (finds a call of an own tool by name)
	stopOnce    sync.Once
	exitOnce    sync.Once
	stopping    atomic.Bool               // stopped on purpose by the platform; the exit is not unexpected
	curRun      atomic.Pointer[uuid.UUID] // the run currently replying on this process
	exitRun     atomic.Pointer[uuid.UUID] // the run during which the process exited (set before curRun is cleared)
	tokenID     uuid.UUID                 // Agent token issued for this process; zero value when none was issued
	revokeOnce  sync.Once
	revokeErr   error
	stopDone    chan struct{}
	stopErr     error
	bg          procBackground // the background tasks its CLI started
	// commandsRead is closed once the reading and saving of its command list has ended (nil when its runtime has
	// none): stopping waits for it, so nothing writes in the Agent's folder for a process that has stopped.
	commandsRead chan struct{}
	// commandsMu guards writing its command list; commandsClosed is set once it has stopped, after which a list its CLI
	// still reports (an ACP agent's update) is not written.
	commandsMu     sync.Mutex
	commandsClosed bool
	// replyStopping: a reply on it is being stopped; if the process ends meanwhile, its background tasks were stopped
	// with the reply.
	replyStopping atomic.Bool
	// selfTurn is the reply its CLI is giving by itself, if any (guarded by Executor.mu).
	selfTurn *followUp
	// task: it runs a task instance.
	task bool
	// compacting: a manual compaction (/compact) runs on it; compactions counts the compactions recorded for it (see
	// Executor.notice).
	compacting  atomic.Bool
	compactions atomic.Int64
}

// modelChoice is what a process runs its turns on: the model, the thinking level and the service tier, and the config
// version they were chosen in.
type modelChoice struct {
	model    string
	thinking *string
	tier     *string
	version  int64
}

func choiceOf(snap agentconfig.Snapshot) *modelChoice {
	return &modelChoice{model: snap.ModelID, thinking: snap.ThinkingLevel, tier: snap.ServiceTier, version: snap.ConfigVersion}
}

// same reports whether the choice is snap's model, thinking level and service tier.
func (c *modelChoice) same(snap agentconfig.Snapshot) bool {
	return c.model == snap.ModelID && sameValue(c.thinking, snap.ThinkingLevel) && sameValue(c.tier, snap.ServiceTier)
}

func sameValue(a, b *string) bool { return a == nil && b == nil || a != nil && b != nil && *a == *b }

// value is *s, or empty when s is nil.
func value(s *string) string {
	if s == nil {
		return ""
	}
	return *s
}

type run struct {
	id          uuid.UUID
	cancel      context.CancelFunc
	done        chan struct{}
	interrupted atomic.Bool
	mu          sync.Mutex
	proc        *proc
	prompting   bool
	// cliUpdate is set when its process was started in place of an idle one because the runtime's CLI changed on this
	// computer (see Executor.renewal); the turn reports it with its selection.
	cliUpdate *executor.CLIUpdate
}

// stopCause says why a process is stopped; an empty reason means no stop event is recorded (for example when startup
// failed or the process has already exited).
type stopCause struct {
	reason   string
	runID    *uuid.UUID
	forAgent *uuid.UUID // the Agent a slot is freed for (when reason is evicted)
	// bg is the reason the process's running background tasks are recorded as stopped for; empty decides it from
	// reason (see backgroundStopReason).
	bg string
}

// Stop reasons (the reason of pi.stopped).
const (
	stopIdleTimeout   = "idle_timeout"
	stopConfigChanged = "config_changed"
	stopEvicted       = "evicted"
	stopReleased      = "released"
	stopShutdown      = "shutdown"
	stopAbortTimeout  = "abort_timeout"
	stopForkSnapshot  = "fork_snapshot"
	// Platform commands that stop an idle process: /new, /reload, /resume. console_export was the process that /export
	// html used to start temporarily for an export; exports now use pi --export and no longer start a process, and the
	// value is kept for old records.
	stopSessionReset   = "session_reset"
	stopConsoleReload  = "console_reload"
	stopSessionResumed = "session_resumed"
	stopConsoleExport  = "console_export"
	// stopCLIUpdated: before a turn, the idle process was found running a CLI that has changed on this computer since
	// it started (it updated itself); the turn starts a new process on the CLI found now. It is also the start reason
	// of that process.
	stopCLIUpdated = "cli_updated"
)

// StopReasons are all the reasons pi.stopped can carry; ProcessExit.reason and TimelinePiStopped.reason in openapi must
// list them all (checked by the api contract test).
var StopReasons = []string{stopIdleTimeout, stopConfigChanged, stopEvicted, stopReleased, stopShutdown, stopAbortTimeout, stopForkSnapshot,
	stopSessionReset, stopConsoleReload, stopSessionResumed, stopConsoleExport, stopCLIUpdated}

// idleStopReasons are the reasons StopIdle accepts.
var idleStopReasons = []string{stopSessionReset, stopConsoleReload, stopSessionResumed}

var (
	_ executor.Executor           = (*Executor)(nil)
	_ executor.IdleProcessStopper = (*Executor)(nil)
	_ executor.SessionExporter    = (*Executor)(nil)
	_ executor.SessionLister      = (*Executor)(nil)
)

// New creates the local executor.
func New(o Options, src Source, tmpl *clitemplate.Catalog, inst *clitemplate.Installer, log *slog.Logger) *Executor {
	if o.RealHome == nil {
		o.RealHome = os.UserHomeDir
	}
	if o.Getenv == nil {
		o.Getenv = os.Getenv
	}
	if o.StderrTailBytes <= 0 {
		o.StderrTailBytes = 1000
	}
	obs := o.Observer
	if obs == nil {
		obs = executor.NopObserver{}
	}
	return &Executor{o: o, src: src, tmpl: tmpl, inst: inst, log: log, obs: obs,
		procs: map[uuid.UUID]*proc{}, runs: map[uuid.UUID]*run{}, handoffs: map[uuid.UUID]*RuntimeHandoff{},
		live: map[*proc]struct{}{}, pending: map[uuid.UUID]int{}, closedCh: make(chan struct{}), claude: &claudecli.Probe{},
		followUpQueue: map[uuid.UUID][]*followUp{}}
}

// SetFollowUps sets who turns the replies a runtime's CLI gives by itself (after background tasks ended) into runs; it
// is set once the conversation service exists. Until then such replies are dropped.
func (e *Executor) SetFollowUps(h executor.FollowUpHost) { e.followUps.Store(&h) }

func (e *Executor) event(agentID uuid.UUID, runID *uuid.UUID, typ string, data map[string]any) {
	if runID != nil && *runID == uuid.Nil {
		runID = nil // maintenance such as export has no conversation run; must not write a dangling run foreign key
	}
	e.obs.Event(agentID, runID, executor.Event{Type: typ, At: time.Now(), Data: data})
}

// ---- Execute ----

// runSnapshot reads the settings a run starts with. Right after the server's start the CLI may not have listed its models
// yet: then it waits for the list and takes the settings as they are by then.
func (e *Executor) runSnapshot(ctx context.Context, agentID uuid.UUID) (agentconfig.Snapshot, error) {
	for {
		snap, err := e.src.ExecutionSnapshot(ctx, agentID)
		notListed := (*modelcatalog.NotListedError)(nil)
		if !errors.As(err, &notListed) || e.o.Models == nil || !e.o.Models.AwaitModel(ctx, notListed.Provider, notListed.ModelID) {
			return snap, err
		}
		if ctx.Err() != nil {
			return agentconfig.Snapshot{}, ctx.Err()
		}
	}
}

// Execute implements executor.Executor.
func (e *Executor) Execute(ctx context.Context, req executor.Request, sink executor.Sink) (executor.Result, error) {
	runCtx, cancel := context.WithCancel(ctx)
	defer cancel()
	r := &run{id: req.RunID, cancel: cancel, done: make(chan struct{})}

	if err := e.admitRun(runCtx, req.AgentID, r); err != nil {
		close(r.done)
		return executor.Result{}, err
	}
	// The run leaves the table and is marked done in one step: whoever reads the table (Shutdown) sees it either still
	// going or ended, never gone but not done.
	defer func() {
		e.mu.Lock()
		delete(e.runs, req.AgentID)
		close(r.done)
		e.mu.Unlock()
	}()
	if req.Origin == executor.OriginBackground {
		return e.executeFollowUp(runCtx, r, req, sink)
	}

	snap, err := e.runSnapshot(runCtx, req.AgentID)
	if err != nil && r.interrupted.Load() {
		return executor.Result{Outcome: executor.OutcomeInterrupted}, nil
	}
	if errors.Is(err, agentconfig.ErrCredentialUnavailable) {
		return failed(executor.ErrCredentialUnavailable, "Some of this Agent's credentials are unavailable or need to be entered again. Enter them again and try again.", 0), nil
	}
	if notListed := (*modelcatalog.NotListedError)(nil); errors.As(err, &notListed) {
		if f := e.runtimeNotReady(runCtx, notListed.Provider); f != nil {
			return failed(f.code, f.msg, 0), nil
		}
		return failed(executor.ErrModelNotListed, notListed.Error(), 0), nil
	}
	if err != nil {
		return executor.Result{}, err
	}
	if _, ok := e.driverFor(snap).(compactor); req.Origin == executor.OriginConsoleCompact && !ok {
		return failed(executor.ErrRuntimeError, "The current runtime cannot compact the conversation.", snap.ConfigVersion), nil
	}
	if blocked, reason, err := e.beforeRun(runCtx, snap, req); err != nil {
		return executor.Result{}, err
	} else if blocked {
		return failed(executor.ErrPluginBlocked, reason, snap.ConfigVersion), nil
	}
	if len(req.Images) > 0 {
		// A task's step runs the model its task was made with, which nobody has looked for in the catalog yet.
		e.o.Models.AwaitModel(runCtx, snap.Provider, snap.ModelID)
		if r.interrupted.Load() {
			return executor.Result{Outcome: executor.OutcomeInterrupted, ConfigVersion: snap.ConfigVersion}, nil
		}
		if !e.o.Models.SupportsImages(snap.Provider, snap.ModelID) {
			return failed(executor.ErrImageUnsupported, "The model selected for this turn does not support images. The images were not sent.", snap.ConfigVersion), nil
		}
	}
	// Dynamic Lark credentials must never reach the legacy bot/direct launch
	// path. Keep this closed until the concrete captured-scope runtime factory
	// and private exec manager are wired; no boolean/mock readiness bypass.
	if snap.LarkBinding != nil && e.o.LarkFactory == nil {
		return failed(executor.ErrCredentialUnavailable, "The Lark user runtime channel is not wired up yet.", snap.ConfigVersion), nil
	}
	if snap.Session.State == "missing" {
		return failed(executor.ErrSessionMissing, "The session file is missing. Confirm reopening the session in the console first.", snap.ConfigVersion), nil
	}

	p, err := e.acquire(runCtx, r, snap, sink)
	if err != nil {
		if r.interrupted.Load() {
			return executor.Result{Outcome: executor.OutcomeInterrupted, ConfigVersion: snap.ConfigVersion}, nil
		}
		var f *failure
		if errors.As(err, &f) {
			return failed(f.code, f.msg, snap.ConfigVersion), nil
		}
		return executor.Result{}, err
	}

	r.mu.Lock()
	if r.interrupted.Load() {
		r.mu.Unlock()
		e.turnFinished(p)
		return executor.Result{Outcome: executor.OutcomeInterrupted, ConfigVersion: snap.ConfigVersion}, nil
	}
	r.proc, r.prompting = p, false
	r.mu.Unlock()

	runID := req.RunID
	p.curRun.Store(&runID)
	if err := p.drv.beforeTurn(runCtx, p, snap); err != nil {
		e.turnFinished(p)
		if r.interrupted.Load() || runCtx.Err() != nil {
			return executor.Result{Outcome: executor.OutcomeInterrupted, ConfigVersion: snap.ConfigVersion}, nil
		}
		var f *failure
		if errors.As(err, &f) {
			return failed(f.code, f.msg, snap.ConfigVersion), nil
		}
		return executor.Result{}, err
	}
	r.mu.Lock()
	if r.interrupted.Load() || runCtx.Err() != nil {
		r.mu.Unlock()
		e.turnFinished(p)
		return executor.Result{Outcome: executor.OutcomeInterrupted, ConfigVersion: snap.ConfigVersion}, nil
	}
	r.prompting = true
	r.mu.Unlock()
	sink.Running(snap.ConfigVersion, executor.Selection{Runtime: p.drv.runtime(), Provider: snap.Provider, ModelID: snap.ModelID, ThinkingLevel: snap.ThinkingLevel,
		CLIUpdate: r.cliUpdate})
	if req.Origin == executor.OriginConsoleCompact {
		return e.compact(ctx, p, r, req, snap), nil
	}
	adapter := sinkAdapter{s: sink, cwd: p.cwd, command: func(id, name, command string) { e.toolCommand(snap.AgentID, runID, id, name, command) },
		event: func(typ string, data map[string]any) { e.event(snap.AgentID, &runID, typ, data) }, open: p.openTools,
		calls: newRunCalls(func(c executor.ModelCall) {
			c.Provider, c.ModelID = snap.Provider, snap.ModelID
			e.modelCall(snap.AgentID, runID, c)
		})}
	// Replies the CLI began by itself and no run has taken came before this message: they go first in this reply. The
	// tasks that ended so far are the CLI's to tell about in this reply.
	before := e.absorbFollowUps(ctx, p, runID, adapter)
	e.bgTakeEnded(p)
	stopWatch := e.watchSession(p)
	var tr runturn.Result
	if cp, ok := p.rt.(commandPrompter); ok && req.Command != nil {
		tr, err = cp.PromptCommand(ctx, *req.Command, req.Message, adapter, req.Images...)
	} else {
		tr, err = p.rt.Prompt(ctx, req.Message, adapter, req.Images...)
	}
	stopWatch()
	if before != "" && err == nil {
		tr.Text = before + "\n\n" + tr.Text
	}
	if p.task && err == nil && tr.Outcome == runturn.OutcomeCompleted {
		// A task instance's turn waits for the background work it started and the CLI's own reply about it.
		after, stopped := e.holdForBackground(ctx, p, r, runID, adapter)
		if after != "" {
			tr.Text = appendReply(tr.Text, after)
		}
		if stopped {
			tr.Outcome = runturn.OutcomeAborted
		}
	}
	exitCode, exitMsg := p.drv.exited()
	if errors.Is(err, runturn.ErrExited) {
		tr, err = runturn.Result{Outcome: runturn.OutcomeFailed, ErrorCode: exitCode, ErrorMessage: exitMsg}, nil
	}
	if err == nil {
		tr = p.drv.afterTurn(p, tr)
	}
	switch {
	case exiting(p) && tr.ErrorCode != exitCode:
		// A process that retires after an interrupt (Claude Code, sent SIGINT) is sure to exit afterwards: remove it
		// from the process table, so the next message continues the session in a new process instead of being written
		// to this one and failing.
		e.retire(p)
	case tr.ErrorCode == exitCode, !alive(p):
		// The process has exited: remove it from the process table right away, so the next message starts a new process
		// (without waiting for the reader goroutine to confirm EOF).
		e.discard(p, &runID)
	}
	sessionErr := e.turnFinished(p)
	if err == nil && sessionErr != nil && tr.Outcome == runturn.OutcomeCompleted {
		return failed(executor.ErrInternal, "Could not save the session record.", snap.ConfigVersion), nil
	}
	if err != nil {
		return executor.Result{}, err
	}
	res := executor.Result{Text: tr.Text, ConfigVersion: snap.ConfigVersion}
	switch {
	case tr.Outcome == runturn.OutcomeAborted, r.interrupted.Load() && tr.Outcome == runturn.OutcomeFailed:
		res.Outcome = executor.OutcomeInterrupted
	case tr.Outcome == runturn.OutcomeCompleted:
		res.Outcome, res.CommandHandled = executor.OutcomeCompleted, tr.Handled
	default:
		res.Outcome = executor.OutcomeFailed
		res.ErrorCode, res.ErrorMessage = tr.ErrorCode, tr.ErrorMessage
		if res.ErrorCode == exitCode {
			// When stdout reaches EOF, stderr may still be being copied into the buffer by the os/exec goroutine: wait
			// for the process to end (with a limit, as in recordExit) before taking the tail.
			select {
			case <-p.rt.Done():
			case <-time.After(e.o.StopGrace):
			}
			res.ErrorMessage = strings.TrimSpace(p.drv.crashMessage(p, tail(p.rt.Stderr(), e.o.StderrTailBytes)))
		}
	}
	return res, nil
}

// appendReply adds more to a reply's text after a blank line, as the stream gave it: white space at the end of the text
// does not count, the indentation it starts with does (four spaces start a Markdown code block).
func appendReply(text, more string) string {
	if strings.TrimSpace(text) == "" {
		return more
	}
	return strings.TrimRight(text, " \t\r\n") + "\n\n" + more
}

// toolCommand records the command of a shell tool call (Bash, shell, execute, bash) on the run, in its safe display
// form.
func (e *Executor) toolCommand(agentID, runID uuid.UUID, id, name, command string) {
	if command = toolcommand.Display(command); command != "" {
		e.event(agentID, &runID, "tool.command", map[string]any{"toolCallId": id, "toolName": name, "command": command})
	}
}

func failed(code, msg string, version int64) executor.Result {
	return executor.Result{Outcome: executor.OutcomeFailed, ErrorCode: code, ErrorMessage: msg, ConfigVersion: version}
}

type sinkAdapter struct {
	s       executor.Sink
	command func(string, string, string)
	// cwd is where the CLI works; file targets inside it are recorded relative to it.
	cwd string
	// event records a run event of this turn.
	event func(typ string, data map[string]any)
	// open keeps the process's open tool calls (nil: none kept).
	open *openTools
	// calls numbers the run's model calls and passes them on (nil: none kept).
	calls *runCalls
}

// runCalls numbers the model calls of one run, from 1, across the CLI turns the run takes in (a reply that follows
// another in the same turn continues the numbers), and passes each on.
type runCalls struct {
	mu   sync.Mutex
	seqs map[uint64]int
	keep func(executor.ModelCall)
}

func newRunCalls(keep func(executor.ModelCall)) *runCalls {
	return &runCalls{seqs: map[uint64]int{}, keep: keep}
}

// ModelCall passes on a call of the run under its number in the run.
func (a sinkAdapter) ModelCall(c runturn.Call) {
	if a.calls == nil || a.calls.keep == nil {
		return
	}
	a.calls.mu.Lock()
	seq, ok := a.calls.seqs[c.Key]
	if !ok {
		seq = len(a.calls.seqs) + 1
		a.calls.seqs[c.Key] = seq
	}
	a.calls.mu.Unlock()
	a.calls.keep(executor.ModelCall{Seq: seq, StartedAt: c.StartedAt, FirstTokenAt: c.FirstTokenAt, EndedAt: c.EndedAt, Input: c.Input,
		CacheRead: c.CacheRead, CacheWrite: c.CacheWrite, Output: c.Output, Context: c.Context, Window: c.Window})
}

// modelCall reports a model call of a run to the observer, when it keeps calls.
func (e *Executor) modelCall(agentID, runID uuid.UUID, c executor.ModelCall) {
	if o, ok := e.obs.(executor.CallObserver); ok {
		o.ModelCall(agentID, runID, c)
	}
}

func (a sinkAdapter) ToolCommand(id, name, command string) {
	if a.command != nil {
		a.command(id, name, command)
	}
}

// ToolFiles records the files a file tool (read, edit, write) worked on, in their display form.
func (a sinkAdapter) ToolFiles(id, name string, paths []string) {
	a.toolTarget(id, name, "files", toolcommand.Files(a.cwd, paths))
}

// ToolQuery records the pattern or query of a search tool, in its display form.
func (a sinkAdapter) ToolQuery(id, name, query string) {
	a.toolTarget(id, name, "query", toolcommand.Query(query))
}

func (a sinkAdapter) toolTarget(id, name, kind, target string) {
	if target != "" && a.event != nil {
		a.event("tool.target", map[string]any{"toolCallId": id, "toolName": name, "kind": kind, "target": target})
	}
}

func (a sinkAdapter) TextDelta(d string) { a.s.TextDelta(d) }
func (a sinkAdapter) ToolStarted(id, name string) {
	a.open.started(id, name)
	a.s.Tool(id, name, executor.ToolStarted)
}
func (a sinkAdapter) ToolEnded(id, name string, isError bool) {
	a.open.ended(id)
	state := executor.ToolSucceeded
	if isError {
		state = executor.ToolFailed
	}
	a.s.Tool(id, name, state)
}

// ToolNoResult closes a tool that was still open when the turn ended.
func (a sinkAdapter) ToolNoResult(id, name string) {
	a.open.ended(id)
	a.s.Tool(id, name, executor.ToolNoResult)
}

// BackgroundWaitTimedOut records that the turn stopped waiting for the runtime's background commands.
func (a sinkAdapter) BackgroundWaitTimedOut(limit time.Duration) {
	if a.event != nil {
		a.event(store.EventBackgroundWaitTimeout, map[string]any{"limitMs": limit.Milliseconds()})
	}
}

// acquire returns a process usable for the Agent: it reuses the live process when nothing that needs a restart changed
// (switching it to another model, thinking level or service tier in place when its driver can) and nothing makes it
// renew an idle one (see renewal), or else starts a new one within the slot limit.
func (e *Executor) acquire(ctx context.Context, r *run, snap agentconfig.Snapshot, sink executor.Sink) (*proc, error) {
	waitingReported := false
	startReason := "no_process"
	// The CLI a live process would be compared with, found before taking the lock (it reads the file system).
	var cliNow cliFile
	e.mu.Lock()
	live := e.procs[snap.AgentID] != nil
	e.mu.Unlock()
	if live {
		cliNow = e.cliNow(ctx, snap)
	}
	// replaced is the file of the Agent's process this turn's new one replaces, whatever the reason: when the CLI changed
	// since, the turn names the update (see cliUpdateOf).
	var replaced *cliFile
	for {
		e.mu.Lock()
		if p := e.procs[snap.AgentID]; p != nil {
			how := e.reuseOf(p, snap)
			renew := ""
			if how != reuseNone && !p.bgBusyLocked() {
				renew = e.renewal(p, snap, how, cliNow)
			}
			if how != reuseNone && renew == "" {
				p.busy = true
				if p.idleTimer != nil {
					p.idleTimer.Stop()
				}
				e.mu.Unlock()
				if err := e.syncCredentialFiles(snap, p.dirs); err != nil {
					e.turnFinished(p)
					return nil, fail(executor.ErrCredentialUnavailable, "Could not rebuild the CLI credential cache.")
				}
				if how == reuseSwitch {
					if err := e.switchModel(ctx, p, snap); err != nil {
						// The process may be halfway between two choices: it ends, and a new one starts with the new
						// choice (an interrupted message does not start one).
						e.mu.Lock()
						if e.procs[snap.AgentID] == p {
							delete(e.procs, snap.AgentID)
						}
						e.mu.Unlock()
						if ctx.Err() == nil {
							p.log.Warn("could not switch "+p.drv.name()+" to the new model in place; restarting the process", "model", snap.ModelID,
								"thinkingLevel", value(snap.ThinkingLevel), "serviceTier", value(snap.ServiceTier), "err", err)
						}
						e.stop(p, stopCause{reason: stopConfigChanged, runID: &r.id})
						if ctx.Err() != nil {
							return nil, ctx.Err()
						}
						startReason = stopConfigChanged
						continue
					}
				} else {
					p.choice.Store(choiceOf(snap))
				}
				e.event(snap.AgentID, &r.id, store.EventPiReused, map[string]any{"pid": p.rt.Pid(), "startedAt": p.startedAt, "runtime": p.drv.runtime()})
				e.obs.ProcessChanged(snap.AgentID)
				return p, nil
			}
			delete(e.procs, snap.AgentID)
			if p.drv.runtime() != e.driverFor(snap).runtime() {
				// The runtime changed: the session has been reset in the database, so the old process must not record
				// its session file back when it stops.
				p.sessionStale.Store(true)
			} else {
				replaced = &p.cli // another runtime's CLI is no update of this one's
			}
			e.mu.Unlock()
			switch {
			case !alive(p):
				// The process has exited but watch has not removed it yet: record the unexpected exit, then clean up.
				e.recordExit(p, nil)
				e.stop(p, stopCause{})
			case renew == stopCLIUpdated:
				p.log.Info(p.drv.name()+" on this computer changed since its process started; restarting it on the one found now",
					"pid", p.rt.Pid(), "version", p.cli.version, "binary", p.cli.path, "now", cliNow.path)
				e.stop(p, stopCause{reason: stopCLIUpdated, runID: &r.id})
				startReason = stopCLIUpdated
			case renew != "":
				p.log.Info(p.drv.name()+" did not list the model when its process started; restarting it with the model", "pid", p.rt.Pid(),
					"model", snap.ModelID, "from", p.choice.Load().model)
				e.stop(p, stopCause{reason: renew, runID: &r.id})
				startReason = renew
			default:
				// The config changed: stop the old process, then restart with the new config.
				e.stop(p, stopCause{reason: stopConfigChanged, runID: &r.id})
				startReason = stopConfigChanged
			}
			continue
		}
		if e.o.MaxProcesses == 0 || len(e.procs)+e.starting < e.o.MaxProcesses {
			e.starting++
			e.mu.Unlock()
			break
		}
		if victim := e.lruIdleLocked(); victim != nil {
			delete(e.procs, victim.agentID)
			e.mu.Unlock()
			victim.log.Info("process limit reached; closing the least recently used idle " + victim.drv.name() + " process")
			e.stop(victim, stopCause{reason: stopEvicted, forAgent: &snap.AgentID})
			continue
		}
		ch := make(chan struct{}, 1)
		if waitingReported {
			e.waiters = append([]chan struct{}{ch}, e.waiters...) // woken but still got no slot: keep its place in line
		} else {
			e.waiters = append(e.waiters, ch)
		}
		e.mu.Unlock()
		if !waitingReported {
			sink.Phase(executor.PhaseWaitingSlot, e.driverFor(snap).runtime())
			waitingReported = true
		}
		select {
		case <-ch:
		case <-ctx.Done():
			e.removeWaiter(ch)
			return nil, ctx.Err()
		}
	}

	p, err := e.launch(ctx, snap, sink, r.id, startReason)
	e.mu.Lock()
	e.starting--
	if err == nil {
		if e.closed {
			e.mu.Unlock()
			e.stop(p, stopCause{reason: stopShutdown})
			return nil, errors.New("the executor is closed")
		}
		p.busy = true
		e.procs[snap.AgentID] = p
	}
	e.mu.Unlock()
	if err != nil {
		e.wakeOne()
		return nil, err
	}
	if replaced != nil {
		r.cliUpdate = cliUpdateOf(*replaced, p)
	}
	go e.watch(p)
	e.obs.ProcessChanged(snap.AgentID)
	return p, nil
}

// reuse is how a live process can take a message with a config.
type reuse int

const (
	reuseNone   reuse = iota // something that needs a restart changed
	reuseAsIs                // nothing changed
	reuseSwitch              // only the model, thinking level or service tier changed, and the driver switches to them in place
)

// reuseOf decides how the live process p can take a message with the config snap: nothing that needs a restart may
// have changed since it started, the folder it works in included (a task instance moving to a parallel branch's
// worktree), and it must run on snap's model choice already or be able to switch to it in place.
func (e *Executor) reuseOf(p *proc, snap agentconfig.Snapshot) reuse {
	if p.cwd != workDir(snap, p.dirs) || p.runtimeIdentity != runtimeIdentity(e.driverFor(snap), snap) || p.restartVersion != snap.RestartVersion ||
		p.provider != snap.Provider || p.credentialIdentity != snap.CredentialIdentity ||
		p.promptIdentity != promptIdentity(snap) || p.localIdentity != snap.Local.Identity() || !sameLarkBinding(p.larkBinding, snap.LarkBinding) || !alive(p) {
		return reuseNone
	}
	from := p.choice.Load()
	if from.same(snap) {
		return reuseAsIs
	}
	if sw, ok := p.drv.(modelSwitcher); ok && sw.canSwitch(from, snap) {
		return reuseSwitch
	}
	return reuseNone
}

// switchModel switches the live process p to snap's model, thinking level and service tier for its next turn.
func (e *Executor) switchModel(ctx context.Context, p *proc, snap agentconfig.Snapshot) error {
	from := p.choice.Load()
	ctx, cancel := context.WithTimeout(ctx, e.o.StartTimeout)
	defer cancel()
	if err := p.drv.(modelSwitcher).switchModel(ctx, p, from, snap); err != nil {
		return err
	}
	p.choice.Store(choiceOf(snap))
	p.log.Info(p.drv.name()+" switched its model, thinking level or service tier in place", "pid", p.rt.Pid(), "model", snap.ModelID,
		"thinkingLevel", value(snap.ThinkingLevel), "serviceTier", value(snap.ServiceTier), "from", from.model, "fromThinkingLevel", value(from.thinking))
	return nil
}

func alive(p *proc) bool {
	select {
	case <-p.rt.Done():
		return false
	default:
		return true
	}
}

func (e *Executor) lruIdleLocked() *proc {
	var victim *proc
	for _, p := range e.procs {
		if p.busy || e.handoffs[p.agentID] != nil || p.bgBusyLocked() {
			continue
		}
		if victim == nil || p.lastUsed.Before(victim.lastUsed) {
			victim = p
		}
	}
	return victim
}

func (e *Executor) wakeOne() {
	e.mu.Lock()
	defer e.mu.Unlock()
	if len(e.waiters) == 0 {
		return
	}
	ch := e.waiters[0]
	e.waiters = e.waiters[1:]
	ch <- struct{}{}
}

func (e *Executor) removeWaiter(ch chan struct{}) {
	e.mu.Lock()
	defer e.mu.Unlock()
	for i, w := range e.waiters {
		if w == ch {
			e.waiters = append(e.waiters[:i], e.waiters[i+1:]...)
			return
		}
	}
	// Woken up but gave the slot up: pass it on to the next waiter.
	select {
	case <-ch:
		if len(e.waiters) > 0 {
			next := e.waiters[0]
			e.waiters = e.waiters[1:]
			next <- struct{}{}
		}
	default:
	}
}

// launch prepares the config and starts the Pi process; startReason is no_process, config_changed or cli_updated.
func (e *Executor) launch(ctx context.Context, snap agentconfig.Snapshot, sink executor.Sink, runID uuid.UUID, startReason string) (result *proc, err error) {
	d := e.dirs(snap.AgentID)
	sink.Phase(executor.PhasePreparing, e.driverFor(snap).runtime())
	if err := d.ensure(); err != nil {
		return nil, err
	}
	lark, shim, larkEnv, err := e.openLarkRuntime(ctx, snap, d)
	if err != nil {
		return nil, err
	}
	attached := false
	defer func() {
		if !attached && e.closeLarkRuntime(lark) != nil {
			result, err = nil, fail(executor.ErrCredentialUnavailable, "Release of the Lark user runtime channel was not confirmed.")
		}
	}()
	prep, err := e.prepare(ctx, snap, d, runID, shim)
	if err != nil {
		return nil, err
	}
	sink.Phase(executor.PhaseLaunching, e.driverFor(snap).runtime())
	sessionFile := ""
	if snap.Session.State == "active" && snap.Session.SessionFile != "" {
		// The session reference is the runtime's own (a file path, a thread id): its driver says whether it is still
		// there. Given a session file path that does not exist, Pi silently creates a new session, so we must check
		// first.
		if !e.driverFor(snap).sessionSaved(snap.Session.SessionFile) {
			if mErr := e.src.MarkSessionMissing(ctx, snap.AgentID, &runID); mErr != nil {
				return nil, mErr
			}
			return nil, fail(executor.ErrSessionMissing, "The recorded session file %s no longer exists; the next message starts a new session with the saved conversation.", snap.Session.SessionFile)
		}
		sessionFile = snap.Session.SessionFile
	}
	env := append(slices.Clone(prep.env), larkEnv...)
	var tokenID uuid.UUID
	if e.o.Tokens != nil {
		id, tok, err := e.o.Tokens.IssueAgentToken(ctx, snap.AgentID)
		if err != nil {
			return nil, fail(executor.ErrInternal, "Could not issue the Agent token: %v", err)
		}
		tokenID = id
		env = append(slices.Clone(env), "LOOPCTL_AGENT_URL="+e.o.AgentURL, "LOOPCTL_AGENT_TOKEN="+tok)
	}
	var googleBridge *cliauth.Broker
	if snap.GoogleBinding != nil {
		if !filepath.IsAbs(e.o.GoogleRuntimeEntry) {
			e.revokeToken(tokenID, e.snapshotLog(snap))
			return nil, fail(executor.ErrCredentialUnavailable, "The Google refresh channel is not configured.")
		}
		googleBridge, err = cliauth.NewBroker(*snap.GoogleBinding, e.o.GoogleResolver)
		if err != nil {
			e.revokeToken(tokenID, e.snapshotLog(snap))
			return nil, fail(executor.ErrCredentialUnavailable, "The Google refresh channel is not available.")
		}
		for key, value := range googleBridge.Environment() {
			env = append(env, key+"="+value)
		}
		env = append(env, "LOOP_NOW_GCLOUD_RUNTIME_ENTRY="+e.o.GoogleRuntimeEntry)
	}
	drv := e.driverFor(snap)
	spec := startSpec{snap: snap, d: d, prep: prep, env: env, sessionFile: sessionFile, runID: runID}
	begin := time.Now()
	st, err := drv.start(ctx, spec)
	if err != nil {
		if googleBridge != nil {
			closeGoogleBroker(googleBridge)
		}
		e.revokeToken(tokenID, e.snapshotLog(snap))
		return nil, err
	}
	client := st.rt
	p := &proc{larkRuntime: lark, googleBridge: googleBridge, log: e.snapshotLog(snap), agentID: snap.AgentID, rt: client, drv: drv, runtimeIdentity: runtimeIdentity(drv, snap),
		restartVersion: snap.RestartVersion, promptIdentity: promptIdentity(snap), localIdentity: snap.Local.Identity(), credentialIdentity: snap.CredentialIdentity, provider: snap.Provider,
		startedAt: begin, dirs: d, cwd: workDir(snap, d), mode: permissionMode(snap), ownConfig: localConfig(snap), toolServers: toolServersOf(snap), lastUsed: time.Now(), recorded: snap.Session.SessionFile, tokenID: tokenID, stopDone: make(chan struct{}), openTools: newOpenTools(),
		task: snap.TaskID != uuid.Nil}
	p.choice.Store(choiceOf(snap))
	p.cli, p.startModels = readCLIFile(st.binary, st.version), e.listedModels(snap)
	if identity, identityErr := readRecoveryProcess(client.Pid()); identityErr == nil && validRecoveryProcess(&identity) {
		p.recoveryIdentity = &identity
	}
	if snap.LarkBinding != nil {
		binding := *snap.LarkBinding
		p.larkBinding = &binding
	}
	attached = true
	e.mu.Lock()
	e.live[p] = struct{}{}
	e.mu.Unlock()
	drv.attach(p)
	e.writePidFile(p)
	if err := drv.ready(ctx, p, spec); err != nil {
		e.stop(p, stopCause{})
		return nil, err
	}
	if nc, ok := drv.(nativeCommander); ok {
		p.commandsRead = make(chan struct{})
		go func() {
			defer close(p.commandsRead)
			e.cacheCommands(p, nc)
		}()
	}
	startup := time.Since(begin)
	e.event(snap.AgentID, &runID, store.EventPiStarted, map[string]any{
		"pid": client.Pid(), "configVersion": snap.ConfigVersion, "startupMs": startup.Milliseconds(), "reason": startReason, "runtime": drv.runtime()})
	e.snapshotLog(snap).Info(drv.name()+" process started", "runId", runID, "pid", client.Pid(), "startup", startup, "reason", startReason)
	return p, nil
}

// runtimeIdentity is the runtime fingerprint compared when reusing a process: the runtime name plus its own
// fingerprint.
func runtimeIdentity(drv driver, snap agentconfig.Snapshot) string {
	return drv.name() + "\x00" + drv.identity(snap)
}

// exiting reports whether the process is retiring after an interrupt (see retiringProcess): such a process must not be
// given new messages.
func exiting(p *proc) bool {
	x, ok := p.rt.(retiringProcess)
	return ok && x.Exiting()
}

// retire removes a process that is exiting at the platform's request from the process table and finishes it off; its
// exit is not unexpected, and no exit event is recorded.
func (e *Executor) retire(p *proc) {
	p.stopping.Store(true)
	e.mu.Lock()
	if e.procs[p.agentID] == p {
		delete(e.procs, p.agentID)
	}
	e.mu.Unlock()
	go e.stop(p, stopCause{bg: executor.StopReplyStopped})
}

// discard removes an exited process from the process table, records the unexpected exit, and makes sure its process
// group ends.
func (e *Executor) discard(p *proc, runID *uuid.UUID) {
	p.exitRun.Store(runID)
	e.mu.Lock()
	if e.procs[p.agentID] == p {
		delete(e.procs, p.agentID)
	}
	e.mu.Unlock()
	go func() {
		if !p.stopping.Load() { // ended on purpose by the platform (e.g. interrupt timeout): not an unexpected exit
			e.recordExit(p, runID)
		}
		e.stop(p, stopCause{})
	}()
}

// recordExit waits for the process to end, then records one unexpected exit (at most once per process).
func (e *Executor) recordExit(p *proc, runID *uuid.UUID) {
	p.exitOnce.Do(func() {
		select {
		case <-p.rt.Done():
		case <-time.After(e.o.StopGrace):
		}
		exit := "the process has not exited yet"
		if !alive(p) {
			exit = "exit status 0"
			if err := p.rt.ExitErr(); err != nil {
				exit = err.Error()
			}
		}
		stderr := tail(p.rt.Stderr(), e.o.StderrTailBytes)
		e.event(p.agentID, runID, store.EventPiExited, map[string]any{
			"pid": p.rt.Pid(), "uptimeMs": time.Since(p.startedAt).Milliseconds(), "exit": exit, "stderrTail": stderr, "runtime": p.drv.runtime()})
		p.log.Warn(p.drv.name()+" process exited unexpectedly", "runId", runID, "pid", p.rt.Pid(), "exit", exit)
		e.obs.ProcessChanged(p.agentID)
	})
}

// turnFinished records the session file after a turn ends, marks the process idle and starts the idle timer.
func (e *Executor) turnFinished(p *proc) error {
	sessionErr := e.recordSession(p)
	p.curRun.Store(nil)
	if alive(p) && !exiting(p) {
		p.replyStopping.Store(false)
	}
	e.mu.Lock()
	p.busy = false
	p.lastUsed = time.Now()
	if e.procs[p.agentID] == p && alive(p) {
		if p.idleTimer == nil {
			p.idleTimer = time.AfterFunc(e.o.IdleTimeout, func() { e.idleExpired(p) })
		} else {
			p.idleTimer.Reset(e.o.IdleTimeout)
		}
	}
	e.mu.Unlock()
	e.wakeOne()
	e.obs.ProcessChanged(p.agentID)
	return sessionErr
}

// recordSession records the session reference only once the runtime has saved the session (for a file, once it is on
// disk).
func (e *Executor) recordSession(p *proc) error {
	if p.sessionStale.Load() {
		return nil
	}
	p.sessMu.Lock()
	defer p.sessMu.Unlock()
	if p.sessionFile == "" && p.sessionUntracked.Load() {
		return nil
	}
	if p.sessionFile == "" {
		return errors.New("session_file_unconfirmed")
	}
	if !p.drv.sessionSaved(p.sessionFile) {
		return errors.New("session_file_unconfirmed")
	}
	if p.sessionFile == p.recorded {
		return nil
	}
	ctx, cancel := context.WithTimeout(context.Background(), e.o.StartTimeout)
	defer cancel()
	if err := e.src.RecordSessionFile(ctx, p.agentID, p.drv.runtime(), p.sessionFile); err != nil {
		p.log.Error("failed to record the session file", "runId", p.curRun.Load(), "code", "session_record_failed")
		return errors.New("session_record_failed")
	}
	p.recorded = p.sessionFile
	return nil
}

// noteSession takes the session reference the runtime has saved so far, if it reports one, and records it.
func (e *Executor) noteSession(p *proc) error {
	if ref := p.drv.savedSession(p); ref != "" {
		p.sessMu.Lock()
		p.sessionFile = ref
		p.sessMu.Unlock()
	}
	return e.recordSession(p)
}

// watchSession records the session while a turn runs, as soon as the runtime has saved it, checking every
// SessionCheckInterval until it is recorded or the returned function is called (when the turn ends).
func (e *Executor) watchSession(p *proc) (stop func()) {
	every := e.o.SessionCheckInterval
	if every <= 0 {
		every = time.Second
	}
	done, finished := make(chan struct{}), make(chan struct{})
	go func() {
		defer close(finished)
		t := time.NewTicker(every)
		defer t.Stop()
		for {
			select {
			case <-done:
				return
			case <-t.C:
				if e.noteSession(p) == nil && e.sessionRecorded(p) {
					return
				}
			}
		}
	}()
	return func() { close(done); <-finished }
}

// sessionRecorded reports whether the process's session reference is the one recorded.
func (e *Executor) sessionRecorded(p *proc) bool {
	p.sessMu.Lock()
	defer p.sessMu.Unlock()
	return p.sessionFile != "" && p.sessionFile == p.recorded
}

func (e *Executor) idleExpired(p *proc) {
	e.mu.Lock()
	if e.procs[p.agentID] != p || p.busy || e.handoffs[p.agentID] != nil {
		e.mu.Unlock()
		return
	}
	if p.bgBusyLocked() {
		// Not idle while background tasks run (they would end with the process): look again after another timeout.
		p.idleTimer.Reset(e.o.IdleTimeout)
		e.mu.Unlock()
		return
	}
	delete(e.procs, p.agentID)
	e.mu.Unlock()
	e.stop(p, stopCause{reason: stopIdleTimeout})
}

// watch removes the process from the table when it exits unexpectedly, records the exit, and gives up the slot.
func (e *Executor) watch(p *proc) {
	<-p.rt.Done()
	e.revokeProcToken(p)
	e.mu.Lock()
	removed := e.procs[p.agentID] == p
	if removed {
		delete(e.procs, p.agentID)
	}
	e.mu.Unlock()
	if !p.stopping.Load() && !exiting(p) {
		// Read curRun first: discard sets exitRun before clearing curRun, so at least one of them matches.
		run := p.curRun.Load()
		if run == nil {
			run = p.exitRun.Load()
		}
		e.recordExit(p, run)
	}
	if removed {
		e.removeProcPidFile(p)
		e.wakeOne()
	}
	e.stop(p, stopCause{})
}

// stop ends the process group by closing stdin, then SIGTERM, then SIGKILL, moving to the next step only if the
// previous one did not work; when the reason is not empty, it records one stop event after the process has ended.
func (e *Executor) stop(p *proc, why stopCause) {
	p.stopOnce.Do(func() {
		defer func() {
			e.mu.Lock()
			if p.stopErr == nil {
				delete(e.live, p)
			}
			e.mu.Unlock()
			close(p.stopDone)
		}()
		if p.larkRuntime != nil {
			defer func() {
				if e.closeLarkRuntime(p.larkRuntime) != nil {
					p.stopErr = ErrRuntimeStopUnconfirmed
				}
			}()
		}
		if p.googleBridge != nil {
			defer func() {
				ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
				defer cancel()
				if p.googleBridge.Close(ctx) != nil {
					p.stopErr = ErrRuntimeStopUnconfirmed
				}
			}()
		}
		begin := time.Now() // the stop event is recorded at the time stopping began, not after the process ended
		// The background tasks end with the process: record why first, so it is their end even if the runtime reports
		// one as it goes.
		e.bgEndAll(p, backgroundStopReason(p, why))
		p.stopping.Store(true)
		e.revokeProcToken(p) // revoke the token first: once the process starts stopping it must not call the Agent API any more
		if p.revokeErr != nil {
			p.stopErr = ErrRuntimeStopUnconfirmed
		}
		if p.idleTimer != nil {
			p.idleTimer.Stop()
		}
		// Record the session before the process ends, also when the turn that saved it never finished.
		e.noteSession(p)
		_ = p.rt.CloseStdin()
		if !waitDone(p, e.o.StopGrace) {
			_ = procgroup.Terminate(p.rt.Pid())
			if !waitDone(p, e.o.StopGrace) {
				_ = procgroup.Kill(p.rt.Pid())
				if !waitDone(p, e.o.StopGrace) {
					p.stopErr = ErrRuntimeStopUnconfirmed
				}
			}
		}
		if p.commandsRead != nil {
			select {
			case <-p.rt.Done():
				<-p.commandsRead // the process has ended, so the read has its answer or its error by now
			default: // it did not end: the read gives up at its own timeout
			}
		}
		p.commandsMu.Lock()
		p.commandsClosed = true
		p.commandsMu.Unlock()
		e.removeProcPidFile(p)
		e.endFollowUps(p)
		if why.reason != "" {
			e.recordStop(p, why, begin)
		}
		e.obs.ProcessChanged(p.agentID)
	})
	e.wakeOne()
}

// revokeProcToken revokes the process's Agent token, at most once per process.
func (e *Executor) revokeProcToken(p *proc) {
	p.revokeOnce.Do(func() { p.revokeErr = e.revokeToken(p.tokenID, p.log) })
}

func (e *Executor) revokeToken(tokenID uuid.UUID, log *slog.Logger) error {
	if e.o.Tokens == nil || tokenID == uuid.Nil {
		return nil
	}
	ctx, cancel := context.WithTimeout(context.Background(), e.handoffTimeout())
	defer cancel()
	if err := e.o.Tokens.RevokeAgentToken(ctx, tokenID); err != nil {
		log.Error("failed to revoke the Agent token", "tokenId", tokenID, "err", err)
		return ErrRuntimeStopUnconfirmed
	}
	return nil
}

// recordStop records one stop of a process by the platform, timed at the moment stopping began.
func (e *Executor) recordStop(p *proc, why stopCause, at time.Time) {
	data := map[string]any{"pid": p.rt.Pid(), "reason": why.reason, "uptimeMs": at.Sub(p.startedAt).Milliseconds(), "runtime": p.drv.runtime()}
	if why.forAgent != nil {
		data["forAgentId"] = why.forAgent.String()
	}
	e.obs.Event(p.agentID, why.runID, executor.Event{Type: store.EventPiStopped, At: at, Data: data})
	p.log.Info(p.drv.name()+" process stopped", "runId", why.runID, "pid", p.rt.Pid(), "reason", why.reason)
}

func waitDone(p *proc, d time.Duration) bool {
	select {
	case <-p.rt.Done():
		return true
	case <-time.After(d):
		return false
	}
}

// notice records a runtime notice (see runturn.Notice) as a run event: one during a turn is tied to the current run,
// the rest only to the Agent. A compaction its CLI calls its own while a manual compaction runs is the one a person
// asked for; the compactions that succeeded are counted on the process (see Executor.compact).
func (e *Executor) notice(p *proc, n runturn.Notice, inTurn bool) {
	var runID *uuid.UUID
	if inTurn {
		runID = p.curRun.Load()
	}
	e.noticeOf(p, n, runID)
}

// noticeOf records a runtime notice as an event of the run runID (nil: of the Agent only).
func (e *Executor) noticeOf(p *proc, n runturn.Notice, runID *uuid.UUID) {
	typ := ""
	switch n.Type {
	case runturn.NoticeRetryStarted:
		typ = store.EventModelRetryStarted
	case runturn.NoticeRetryEnded:
		typ = store.EventModelRetryEnded
	case runturn.NoticeCompaction:
		// The runtime that compacted is kept with it: the usage stats judge by it which compactions a window can count.
		typ = store.EventContextCompaction
		n.Data = maps.Clone(n.Data)
		n.Data["runtime"] = p.drv.runtime()
		if p.compacting.Load() && n.Data["reason"] == runturn.CompactionAuto {
			n.Data["reason"] = runturn.CompactionManual
		}
		if n.Data["result"] == compactionSucceeded {
			p.compactions.Add(1)
		}
	default:
		return
	}
	e.event(p.agentID, runID, typ, n.Data)
}

// compactionSucceeded is the result of a compaction that was done (store.EventContextCompaction data result).
const compactionSucceeded = "succeeded"

// compaction records a compaction a runtime's CLI reported having done, as Pi's are recorded (see notice).
func (e *Executor) compaction(p *proc, c runturn.Compaction, inTurn bool) {
	e.notice(p, compactionNotice(c), inTurn)
}

// compactionNotice is the notice of a compaction that was done, with the data Pi's compaction_end gives.
func compactionNotice(c runturn.Compaction) runturn.Notice {
	data := map[string]any{"reason": c.Reason, "result": compactionSucceeded}
	if c.TokensBefore != nil {
		data["tokensBefore"] = *c.TokensBefore
	}
	if c.TokensAfter != nil {
		data["estimatedTokensAfter"] = *c.TokensAfter
	}
	return runturn.Notice{Type: runturn.NoticeCompaction, Data: data}
}

// ---- Interrupt / Release / state / shutdown ----

// Interrupt implements executor.Executor: it works asynchronously and returns at once. It only interrupts the run whose
// ID is runID.
func (e *Executor) Interrupt(_ context.Context, agentID, runID uuid.UUID) error {
	e.mu.Lock()
	r := e.runs[agentID]
	e.mu.Unlock()
	if r == nil || r.id != runID {
		return nil // no run, or the current run is a different one: a late interrupt does not apply to it
	}
	r.mu.Lock()
	if r.interrupted.Swap(true) {
		r.mu.Unlock()
		return nil // already being interrupted
	}
	p, prompting := r.proc, r.prompting
	r.mu.Unlock()
	if !prompting {
		r.cancel() // still waiting for a slot or preparing: just give up
		return nil
	}
	go e.abort(r, p)
	return nil
}

// abort first clears Pi's internal queue, then aborts the current run; it keeps trying within the interrupt timeout and
// force-kills the process after the timeout (the session file is kept).
func (e *Executor) abort(r *run, p *proc) {
	p.replyStopping.Store(true)
	deadline := time.Now().Add(e.o.AbortTimeout)
	for time.Now().Before(deadline) {
		ctx, cancel := context.WithDeadline(context.Background(), deadline)
		err := p.rt.Abort(ctx)
		cancel()
		if err == nil {
			select {
			case <-r.done:
				return
			case <-time.After(300 * time.Millisecond):
				// The Prompt may just not have been sent yet; try again.
				continue
			}
		}
		select {
		case <-r.done:
			return
		default:
		}
		if errors.Is(err, runturn.ErrExited) {
			return
		}
	}
	select {
	case <-r.done:
		return
	default:
	}
	p.log.Warn("interrupt timed out; force-ending the "+p.drv.name()+" process", "runId", r.id)
	e.mu.Lock()
	if e.procs[p.agentID] == p {
		delete(e.procs, p.agentID)
	}
	e.mu.Unlock()
	// Record the stop before force-killing: after the kill the run may end first with a process exit and clean up the
	// process, so the stop event cannot rely on a later stop call.
	e.recordStop(p, stopCause{reason: stopAbortTimeout, runID: &r.id}, time.Now())
	p.stopping.Store(true)
	_ = procgroup.Kill(p.rt.Pid())
	e.stop(p, stopCause{})
}

// Release stops the process, cleans up runtime sessions and removes the Agent's built-in folder.
func (e *Executor) Release(ctx context.Context, agentID uuid.UUID) error {
	free, err := e.reserveMaintenance(ctx, agentID)
	if err != nil {
		return err
	}
	defer free()
	e.mu.Lock()
	p := e.procs[agentID]
	delete(e.procs, agentID)
	e.mu.Unlock()
	if p != nil {
		e.stop(p, stopCause{reason: stopReleased})
	}
	if e.o.BrowserRelease != nil {
		e.o.BrowserRelease(agentID)
	}
	owners, err := e.localFolderOwners(ctx)
	if err != nil {
		return err
	}
	if owners[agentID] {
		e.log.Warn("keeping an Agent folder that contains a local directory", "agentId", agentID)
		return nil
	}
	if err := checkCleanupPath(e.dirs(agentID)); err != nil {
		return err
	}
	// Remove the subscription account links an earlier version made first, so deleting the directory afterwards cannot
	// follow one.
	if err := clearProviderLinks(e.dirs(agentID)); err != nil {
		return err
	}
	// What runtimes keep outside the Agent's directories (for Claude Code, the session records under ~/.claude: first
	// archived into the Agent's own sessions directory, then deleted with claude purge). Every runtime is asked, since
	// the Agent may have used another runtime before; a failure is only logged and does not block deletion and cleanup.
	for _, drv := range e.allDrivers() {
		if pg, ok := drv.(purger); ok {
			pg.purge(ctx, agentID)
		}
	}
	return releaseHome(e.o.WorkRoot, agentID)
}

// beforeRun calls the intercepting Hook run.before_start (plugins/SPEC.md §4): when it blocks, this turn fails with
// plugin_blocked and Pi is not started.
func (e *Executor) beforeRun(ctx context.Context, snap agentconfig.Snapshot, req executor.Request) (bool, string, error) {
	if e.o.Hooks == nil {
		return false, "", nil
	}
	agent, run := snap.AgentID, req.RunID
	if snap.ConfigurationAgentID != uuid.Nil {
		agent = snap.ConfigurationAgentID
	}
	var task *uuid.UUID
	if snap.TaskID != uuid.Nil {
		t := snap.TaskID
		task = &t
	}
	fields := map[string]any{"origin": req.Origin, "messageId": nil}
	if req.MessageID != uuid.Nil {
		fields["messageId"] = req.MessageID
	}
	o, err := e.o.Hooks.Hook(ctx, pluginhost.Intercept, pluginhost.Event("run.before_start", snap.ContextProjectID, &agent, task, &run, fields), snap.ContextProjectID)
	if err != nil || !o.Blocked {
		return false, "", err
	}
	reason := o.Reason
	if reason == "" {
		reason = "No reason given."
	}
	return true, "Plugin " + o.Plugin + " blocked this turn: " + reason, nil
}

// FreezeForFork is called by the task preparer that holds the regular dispatch gate: it stops the idle Pi once the
// current turn ends, so the source session is stable. It is the same thing as the platform commands' StopIdle, only
// with the stop reason fork_snapshot. While another maintenance operation is running, the error wraps ErrRuntimeBusy;
// when the current turn has not ended yet, it is “常态轮次尚未完全结束” ("the regular turn has not fully finished").
func (e *Executor) FreezeForFork(ctx context.Context, agentID uuid.UUID) error {
	_, err := e.stopIdle(ctx, agentID, stopForkSnapshot)
	return err
}

// Process implements executor.Executor.
func (e *Executor) Process(agentID uuid.UUID) executor.ProcessInfo {
	e.mu.Lock()
	defer e.mu.Unlock()
	if p := e.procs[agentID]; p != nil {
		started := p.startedAt
		info := executor.ProcessInfo{State: executor.ProcessIdle, PID: p.rt.Pid(), StartedAt: &started}
		if p.busy {
			info.State = executor.ProcessBusy
		}
		return info
	}
	if e.runs[agentID] != nil {
		return executor.ProcessInfo{State: executor.ProcessStarting}
	}
	return executor.ProcessInfo{State: executor.ProcessStopped}
}

// Shutdown implements executor.Executor: it ends all processes. It also waits for the processes already taken out of
// the table and being stopped elsewhere (one that exited by itself and is wrapped up by watch, one retired after its
// reply was stopped): that wrap-up still writes in the Agent's folder, so Shutdown must not return before it ends.
// Likewise it waits for the turns it cut off to return: a turn ends once its process has, and its end still writes in
// the Agent's folder (an ACP session notes it has the platform prompt) and records the turn.
func (e *Executor) Shutdown(ctx context.Context) error {
	e.mu.Lock()
	if !e.closed {
		close(e.closedCh)
	}
	e.closed = true
	procs := make([]*proc, 0, len(e.procs))
	for id, p := range e.procs {
		procs = append(procs, p)
		delete(e.procs, id)
	}
	live := make([]*proc, 0, len(e.live))
	for p := range e.live {
		live = append(live, p)
	}
	runs := make([]*run, 0, len(e.runs))
	for _, r := range e.runs {
		r.cancel()
		runs = append(runs, r)
	}
	e.mu.Unlock()
	var wg sync.WaitGroup
	for _, p := range procs {
		wg.Go(func() { e.stop(p, stopCause{reason: stopShutdown}) })
	}
	done := make(chan struct{})
	go func() {
		wg.Wait()
		for _, p := range live {
			<-p.stopDone
		}
		for _, r := range runs {
			<-r.done
		}
		close(done)
	}()
	select {
	case <-done:
		return nil
	case <-ctx.Done():
		return ctx.Err()
	}
}

// ---- Cleanup of leftover processes and deleted Agents ----

type pidRecord struct {
	PID        int       `json:"pid"`
	StartedAt  time.Time `json:"startedAt"`
	InstanceID string    `json:"instanceId"`
	Hostname   string    `json:"hostname"`
	SessionDir string    `json:"sessionDir"`
	// ProcessStart is the process start time recorded by the kernel (see processStart); empty when the platform does
	// not support it.
	ProcessStart string `json:"processStart,omitempty"`
}

func (e *Executor) writePidFile(p *proc) {
	start, _ := processStart(p.rt.Pid())
	e.mu.Lock()
	defer e.mu.Unlock()
	b, _ := json.Marshal(pidRecord{PID: p.rt.Pid(), StartedAt: p.startedAt, InstanceID: e.o.InstanceID.String(), Hostname: e.o.Hostname, SessionDir: p.dirs.sessions, ProcessStart: start})
	if err := os.WriteFile(p.dirs.pidFile, b, 0o600); err != nil {
		p.log.Warn("failed to write pi.pid", "err", err)
	}
}

// A late watcher/stop may run after the next generation wrote its pid record.
// Serialize with writes and only unlink the exact process epoch's record.
func (e *Executor) removeProcPidFile(p *proc) {
	e.mu.Lock()
	defer e.mu.Unlock()
	raw, err := os.ReadFile(p.dirs.pidFile)
	if err != nil {
		return
	}
	var record pidRecord
	if json.Unmarshal(raw, &record) != nil || record.PID != p.rt.Pid() || !record.StartedAt.Equal(p.startedAt) || record.InstanceID != e.o.InstanceID.String() {
		return
	}
	_ = os.Remove(p.dirs.pidFile)
}

// CleanupStale runs at server startup: it ends Pi processes left over from the previous run that are still alive, and
// removes the built-in folders of deleted Agents.
func (e *Executor) CleanupStale(ctx context.Context) error {
	return e.CleanupStaleExceptPending(ctx, nil)
}

// CleanupStaleExceptPending preserves exact pending-switch runtime evidence for
// the separate strict recovery proof, before any workers are admitted. It does
// not turn the legacy best-effort cleanup into a death receipt.
func (e *Executor) CleanupStaleExceptPending(ctx context.Context, pending []PendingRuntimeHandoff) error {
	protected := make(map[uuid.UUID]bool)
	for _, p := range pending {
		if !validPending(p) {
			return ErrRuntimeStopUnconfirmed
		}
		for _, id := range p.RuntimeIDs {
			protected[id] = true
		}
	}
	owners, err := e.localFolderOwners(ctx)
	if err != nil {
		return err
	}
	matches, _ := filepath.Glob(filepath.Join(e.o.WorkRoot, "agents", "*", "pi.pid"))
	for _, f := range matches {
		id, err := uuid.Parse(filepath.Base(filepath.Dir(f)))
		if err != nil || protected[id] || owners[id] || checkCleanupPath(e.dirs(id)) != nil {
			continue
		}
		b, err := os.ReadFile(f)
		if err != nil {
			continue
		}
		var rec pidRecord
		if json.Unmarshal(b, &rec) == nil && rec.PID > 0 && rec.Hostname == e.o.Hostname && rec.InstanceID != e.o.InstanceID.String() {
			if isOurPi(rec) {
				e.log.Warn("ending a Pi process left over from the previous server run", "pid", rec.PID, "pidFile", f)
				_ = procgroup.Terminate(rec.PID)
				for i := 0; i < 20 && processAlive(rec.PID); i++ {
					time.Sleep(100 * time.Millisecond)
				}
				if processAlive(rec.PID) {
					_ = procgroup.Kill(rec.PID)
				}
			}
		}
		_ = os.Remove(f)
	}
	ids, err := e.src.DeletedAgentIDs(ctx)
	if err != nil {
		return err
	}
	for _, id := range ids {
		if protected[id] {
			continue
		}
		if owners[id] {
			e.log.Warn("keeping an Agent folder that contains a local directory", "agentId", id)
			continue
		}
		d := e.dirs(id)
		if _, err := os.Lstat(d.root); errors.Is(err, os.ErrNotExist) {
			continue
		}
		err := checkCleanupPath(d)
		if err == nil {
			err = clearProviderLinks(d)
		}
		if err == nil {
			err = releaseHome(e.o.WorkRoot, id)
		}
		if err != nil {
			e.log.Warn("failed to clean up a deleted Agent folder", "agentId", id, "err", err)
		}
	}
	return nil
}

func processAlive(pid int) bool { return procgroup.ProcessAlive(pid) }

// isOurPi confirms that the PID in the record is still the Pi process originally started, so that another process that
// reused the PID is not killed by mistake. When a start time was recorded it compares that (Pi changes its own process
// title, so the command line no longer contains --mode rpc and the session directory); when none was recorded (written
// by an old version, or the platform does not support it) it falls back to comparing the command line.
func isOurPi(rec pidRecord) bool {
	if !processAlive(rec.PID) {
		return false
	}
	if rec.ProcessStart != "" {
		start, err := processStart(rec.PID)
		return err == nil && start == rec.ProcessStart
	}
	cmd, err := processCommandLine(rec.PID)
	if err != nil {
		return false
	}
	return strings.Contains(cmd, "--mode rpc") && rec.SessionDir != "" && strings.Contains(cmd, rec.SessionDir)
}

func (e *Executor) snapshotLog(snap agentconfig.Snapshot) *slog.Logger {
	if snap.TaskID != uuid.Nil {
		return e.log.With("agentId", snap.ConfigurationAgentID, "runtimeId", snap.AgentID, "taskId", snap.TaskID, "instanceId", e.o.InstanceID)
	}
	return e.log.With("agentId", snap.AgentID, "instanceId", e.o.InstanceID)
}

func closeGoogleBroker(b *cliauth.Broker) {
	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()
	_ = b.Close(ctx)
}
