// Package executor defines the executor interface. Conversation coordination depends only on this package, not on the
// details of the local executor; an E2B executor added later only has to implement the same interface.
package executor

import (
	"context"
	"errors"
	"loop-now/internal/server/messageimage"
	"slices"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/google/uuid"
)

// Run outcomes.
const (
	OutcomeCompleted   = "completed"
	OutcomeFailed      = "failed"
	OutcomeInterrupted = "interrupted"
)

// Run phases (valid while the run state is starting), matching RunPhase in the OpenAPI spec.
const (
	PhaseWaitingSlot = "waiting_slot"
	PhasePreparing   = "preparing"
	PhaseLaunching   = "launching"
)

// Failure reasons, matching RunErrorCode in the OpenAPI spec.
const (
	ErrCredentialUnavailable = "credential_unavailable"
	ErrCLIInstallFailed      = "cli_install_failed"
	ErrWorkspaceSyncFailed   = "workspace_sync_failed"
	ErrSessionMissing        = "session_missing"
	ErrPiStartFailed         = "pi_start_failed"
	ErrPiExited              = "pi_exited"
	ErrPiError               = "pi_error"
	ErrInternal              = "internal_error"
	ErrImageUnsupported      = "image_unsupported"
	ErrPluginBlocked         = "plugin_blocked"
	// ErrModelNotListed: the Agent's model (or its thinking level) is not in its runtime's model list; the CLI has not
	// listed it lately.
	ErrModelNotListed = "model_not_listed"
	// The following are failures of runtimes other than Pi (Claude Code); Pi still uses pi_*.
	ErrRuntimeUnavailable   = "runtime_unavailable"
	ErrRuntimeLoginRequired = "runtime_login_required"
	ErrRuntimeStartFailed   = "runtime_start_failed"
	ErrRuntimeExited        = "runtime_exited"
	ErrRuntimeError         = "runtime_error"
)

// Process states, matching ProcessState in the OpenAPI spec.
const (
	ProcessStopped  = "stopped"
	ProcessStarting = "starting"
	ProcessIdle     = "idle"
	ProcessBusy     = "busy"
)

// Tool states.
const (
	ToolStarted   = "started"
	ToolSucceeded = "succeeded"
	ToolFailed    = "failed"
	// ToolNoResult is a tool still open when its turn ended: the runtime never said how it ended.
	ToolNoResult = "no_result"
)

// OriginConsoleCompact is a manual compaction from the console; it uses a real run but produces no conversation
// message.
const OriginConsoleCompact = "console_compact"

// OriginBackground is a reply the runtime's CLI gave by itself after background work it started had ended. Its run sends
// nothing to the runtime: the executor records the reply the CLI is giving (or gave) as this run.
const OriginBackground = "background"

// OriginImported is a turn of a conversation imported from a CLI on this computer: shown in the chat, never run.
const OriginImported = "imported"

// OutcomeMerged is the outcome of a run of origin background whose reply went into another run (the person's message
// that was starting when the CLI began it); the run did nothing.
const OutcomeMerged = "merged"

// Background task kinds, statuses and stop reasons, matching BackgroundTask in the OpenAPI spec.
const (
	BackgroundCommand  = "command"
	BackgroundSubagent = "subagent"
	BackgroundOther    = "other"

	BackgroundRunning   = "running"
	BackgroundCompleted = "completed"
	BackgroundFailed    = "failed"
	BackgroundStopped   = "stopped"
	BackgroundUnknown   = "unknown"

	StopByPerson        = "person"
	StopReplyStopped    = "reply_stopped"
	StopSettingsChanged = "settings_changed"
	StopRuntimeSwitched = "runtime_switched"
	StopSessionReset    = "session_reset"
	StopAgentDeleted    = "agent_deleted"
	StopTaskStarted     = "task_started"
	StopShutdown        = "shutdown"
	StopTaskLimit       = "task_limit"
)

// BackgroundStopReasons are all the reasons a background task can be stopped for; BackgroundTask.stopReason in openapi
// must list them all (checked by the api contract test).
var BackgroundStopReasons = []string{StopByPerson, StopReplyStopped, StopSettingsChanged, StopRuntimeSwitched, StopSessionReset,
	StopAgentDeleted, StopTaskStarted, StopShutdown, StopTaskLimit}

// BackgroundOutputLimit is how many bytes of the end of a background task's output are kept; BackgroundLabelLimit is how
// many characters of its label.
const (
	BackgroundOutputLimit = 4096
	BackgroundLabelLimit  = 4096
)

// BackgroundTask is work the runtime's CLI started in the background during a reply that outlives the reply. Key
// identifies its record (made when it starts); ID is the runtime's own id; RunID is the run (for a task instance, the
// task turn) that started it.
type BackgroundTask struct {
	Key             uuid.UUID
	ID              string
	Runtime         string
	Kind            string
	Label           string
	RunID           uuid.UUID
	ToolCallID      string
	StartedAt       time.Time
	Status          string
	EndedAt         *time.Time
	ExitCode        *int64
	StopReason      string
	StopRequestedAt *time.Time
	Output          *string
}

// BackgroundEnd is how a background task ended.
type BackgroundEnd struct {
	Status     string // completed / failed / stopped / unknown
	ExitCode   *int64
	StopReason string
	Output     *string
}

// TailOutput returns the last BackgroundOutputLimit bytes of output, cut at a character boundary.
func TailOutput(output string) string {
	if len(output) <= BackgroundOutputLimit {
		return output
	}
	cut := len(output) - BackgroundOutputLimit
	for cut < len(output) && !utf8.RuneStart(output[cut]) {
		cut++
	}
	return output[cut:]
}

// ClipLabel returns label cut to BackgroundLabelLimit characters.
func ClipLabel(label string) string {
	if utf8.RuneCountInString(label) <= BackgroundLabelLimit {
		return label
	}
	return string([]rune(label)[:BackgroundLabelLimit])
}

// BackgroundObserver is an Observer that also keeps background tasks: the executor reports a task when it starts, when
// a stop is asked for and when it ends (the first end reported is its end). agentID is the executor's Agent (for a task
// instance, its runtime id).
type BackgroundObserver interface {
	BackgroundTask(agentID uuid.UUID, t BackgroundTask)
}

// ModelCall is one model call of a run as its CLI reports it: Seq numbers the run's calls from 1; a figure the CLI
// does not give is nil (see runturn.Call).
type ModelCall struct {
	Seq int
	// Provider and ModelID are the model the run was sent with (its Selection); empty when not known.
	Provider, ModelID                                     string
	StartedAt, FirstTokenAt, EndedAt                      *time.Time
	Input, CacheRead, CacheWrite, Output, Context, Window *int64
}

// CallObserver is an Observer that also keeps model calls: the executor reports a call of a run when it starts giving
// output and again when it ends (the same Seq). agentID is the executor's Agent (for a task instance, its runtime id).
type CallObserver interface {
	ModelCall(agentID, runID uuid.UUID, c ModelCall)
}

// Expected failures of stopping background tasks.
var (
	// ErrBackgroundNotFound: no task with this id runs on the Agent's runtime process.
	ErrBackgroundNotFound = errors.New("no such background task is running")
)

// BackgroundStopper is implemented by executors whose runtimes start background tasks. StopBackground stops one of the
// Agent's running tasks (ErrBackgroundNotFound when none with this id runs), StopAllBackground every one; both return
// the tasks as they are after the stop was asked for, waiting a little for the runtime to confirm the end.
type BackgroundStopper interface {
	StopBackground(ctx context.Context, agentID uuid.UUID, id, reason string) (BackgroundTask, error)
	StopAllBackground(ctx context.Context, agentID uuid.UUID, reason string) ([]BackgroundTask, error)
}

// BackgroundFollower is implemented by executors that follow background tasks on their runtimes' processes.
// FollowedBackground returns the record keys (BackgroundTask.Key) of the Agent's tasks running on a runtime process it
// follows: a task recorded as running that is not among them is followed by no process any more (its process went
// away without its end being recorded). agentID is the executor's Agent (for a task instance, its runtime id).
type BackgroundFollower interface {
	FollowedBackground(agentID uuid.UUID) map[uuid.UUID]bool
}

// RestartChecker is implemented by executors that can tell whether an Agent's next message restarts its runtime
// process (its settings changed since the process started).
type RestartChecker interface {
	RestartOnNextMessage(ctx context.Context, agentID uuid.UUID) (bool, error)
}

// FollowUpHost turns the replies a runtime's CLI gives by itself into runs. FollowUp is called (on its own goroutine)
// when the CLI of a regular Agent begins such a reply: the host creates the run runID, of origin background, whose
// Execute then records the reply; triggers are the background tasks whose end the reply follows.
type FollowUpHost interface {
	FollowUp(agentID, runID uuid.UUID, triggers []BackgroundTask)
}

// TaskStartHandoff is what a task instance of a runtime that cannot copy the regular session starts from (its baseline
// file, snapshot ForkSessionFile): the regular conversation as it was when the task started, as a handoff block that
// goes with the instance's first message, and how much of it the block carries.
type TaskStartHandoff struct {
	Text             string `json:"text"`
	FromRuntime      string `json:"fromRuntime"`
	ToRuntime        string `json:"toRuntime"`
	IncludedMessages int    `json:"includedMessages"`
	OmittedMessages  int    `json:"omittedMessages"`
	Images           int    `json:"images"`
	Bytes            int    `json:"bytes"`
	BudgetBytes      int    `json:"budgetBytes"`
}

// TextRequest is one short text a runtime's local CLI writes with its own login ("Write with AI", such as a Prompt
// draft), outside any Agent: a new session in an empty temporary folder, without the platform's Skills, plugins, MCP
// servers or tools, and not kept in the CLI's history.
type TextRequest struct {
	Runtime string
	Model   string
	// ThinkingLevel is nil for the model's default.
	ThinkingLevel *string
	// Instructions say what to write and how; Prompt carries the material and the person's request.
	Instructions, Prompt string
}

// TextFailure is why a text was not written. Unavailable: the runtime's CLI cannot be used on this computer (not found,
// too old, cannot start); otherwise the CLI ran and failed. Message says so in plain words, with the CLI's own reason.
type TextFailure struct {
	Unavailable bool
	Message     string
}

func (f *TextFailure) Error() string { return f.Message }

// CompactionResult is the result of one manual compaction. A non-empty Skipped means Pi did not compact (the session is
// too short, was already compacted, or an extension cancelled it); this is still a normal completion and all token
// counts are 0. Otherwise the fields hold the token counts before and after compaction.
type CompactionResult struct {
	TokensBefore         int64
	EstimatedTokensAfter int64
	Skipped              string
	// NoCounts means the runtime compacted but reports no token counts (Codex).
	NoCounts bool
}

// SessionExport is session download content that has been read and whose origin has been verified.
type SessionExport struct {
	Filename    string
	ContentType string
	Data        []byte
}

// Expected failures of platform commands (maintenance operations). The executor wraps them in the error it returns, and
// the conversation service turns them into a 409.
var (
	// ErrMaintenanceBusy: the runtime still has a run in progress, or is doing another maintenance operation (such as a
	// task fork or a runtime handover).
	ErrMaintenanceBusy = errors.New("the runtime is busy")
	// ErrNoSession: there is no session to operate on.
	ErrNoSession = errors.New("there is no session to operate on")
	// ErrUnsupportedRuntime: this Agent's runtime does not support the command (for example, Claude Code has no Pi
	// session).
	ErrUnsupportedRuntime = errors.New("the current runtime does not support this command")
)

// IdleProcessStopper is implemented by local executors that support maintenance operations.
type IdleProcessStopper interface {
	StopIdle(ctx context.Context, agentID uuid.UUID, reason string) (bool, error)
}

// SessionExporter is implemented by executors that can export an Agent's session. runtime is the Agent's runtime id;
// sessionFile is the current session file recorded in the database; the caller has already confirmed that the runtime
// has the export session command and that the session is available.
type SessionExporter interface {
	ExportSession(ctx context.Context, agentID uuid.UUID, runtime, sessionFile, format string) (SessionExport, error)
}

// ManagedSession is a valid Pi session in the managed sessions directory; Path is used only inside the server.
type ManagedSession struct {
	ID        string
	Path      string
	Title     string
	Preview   string
	UpdatedAt time.Time
	Current   bool
}

// SessionLister enumerates an Agent's resumable sessions and must not start a process to do so. runtime is the Agent's
// runtime id. ResolveSession finds a session by its full ID (reading only the file header) and returns nil when there
// is none or the ID is ambiguous.
type SessionLister interface {
	ListSessions(ctx context.Context, agentID uuid.UUID, runtime, currentFile string) ([]ManagedSession, error)
	ResolveSession(ctx context.Context, agentID uuid.UUID, runtime, sessionID, currentFile string) (*ManagedSession, error)
}

// Request is the input of one run.
type Request struct {
	Images  []messageimage.Content
	AgentID uuid.UUID
	RunID   uuid.UUID
	Message string
	// Origin and MessageID are passed to plugins' run.before_start: the source and the message that triggered this turn
	// (for a platform reminder, that Inbox message).
	Origin    string
	MessageID uuid.UUID
	// Command is set when Message is a command or Skill of the Agent's CLI typed on the conversation page: Message is
	// then exactly what the person wrote (for Pi's /pi:<name>, rewritten to /<name>), and the runtime gets it first
	// thing, with nothing put in front of it.
	Command *RuntimeCommand
}

// RunIDLine is the line the platform puts at the very start of every message handed to Pi: the run ID of this turn
// (the Agent must pass it when it calls loopctl). In old sessions this line is in Chinese,
// “本轮运行ID：<ID>。” ("Run ID for this turn: <ID>."); that is not migrated, and the platform's production code does
// not parse this line.
func RunIDLine(id uuid.UUID) string { return "Run ID for this turn: " + id.String() + ".\n" }

// Result is the result of one run.
type Result struct {
	Outcome      string
	Text         string // final reply text (on failure or interrupt, the part produced so far)
	ErrorCode    string
	ErrorMessage string
	Compaction   *CompactionResult // set only when console_compact succeeds
	// ConfigVersion is the config version this run actually used.
	ConfigVersion int64
	// CommandHandled means Pi handled this message itself (a Pi command): it was not passed to the model and there
	// is no reply.
	CommandHandled bool
}

// Sink receives events during a run. Callbacks may come from goroutines inside the executor; implementations must
// return quickly.
type Sink interface {
	// Phase reports a change of startup phase; runtime is the id of the runtime the run is being started on.
	Phase(phase, runtime string)
	// Running means the message has been handed to the runtime and the reply has started; sel is who runs it.
	Running(configVersion int64, sel Selection)
	TextDelta(delta string)
	Tool(toolCallID, toolName, state string)
}

// Selection is who runs a turn: the runtime, model provider, model and thinking level the message was handed over with.
type Selection struct {
	Runtime       string
	Provider      string
	ModelID       string
	ThinkingLevel *string
	// CLIUpdate is set when the turn's idle process was replaced by one on the runtime's CLI found now, because that
	// CLI changed on this computer since the old process started (it updated itself); nil otherwise.
	CLIUpdate *CLIUpdate
}

// CLIUpdate names the versions of a runtime's CLI before and after it changed on this computer: the ones read when the
// old and the new process started, empty when the runtime's version is not read (a local command).
type CLIUpdate struct {
	FromVersion string
	ToVersion   string
}

// Executor runs Agent messages.
type Executor interface {
	// Execute handles one message until the turn ends. It installs the CLI, syncs the config and starts or restarts the
	// process as needed, and first waits for a slot when the process limit applies. It returns an error only for
	// infrastructure failures; expected failures (credential unavailable, clone failed, etc.) are returned with
	// Result.Outcome = failed.
	Execute(ctx context.Context, req Request, sink Sink) (Result, error)
	// Interrupt interrupts the Agent's run whose ID is runID; if that run has not started yet, it simply gives up. If
	// the Agent has no current run, or the current run is not runID, it does nothing: a late interrupt must not land on
	// the next run.
	Interrupt(ctx context.Context, agentID, runID uuid.UUID) error
	// Release stops the process and removes the built-in folder of a deleted Agent or retired task instance.
	Release(ctx context.Context, agentID uuid.UUID) error
	// Process returns the Agent's process state, with the PID and start time while the process is alive.
	Process(agentID uuid.UUID) ProcessInfo
	// Shutdown ends all processes.
	Shutdown(ctx context.Context) error
}

// ProcessInfo is an Agent's process state. PID and StartedAt are set only while the process is alive (idle, busy).
type ProcessInfo struct {
	State     string
	PID       int
	StartedAt *time.Time
}

// Event is a run record event reported by the executor; for the values of Type see the Event constants in the store
// package.
type Event struct {
	Type string
	At   time.Time // zero means the time of recording
	Data map[string]any
}

// Usage is one usage report from a runtime. Provider and Model both empty means an unknown model.
type Usage struct {
	Kind          string // assistant / tool / compaction / cache_warm / other
	Provider      string
	Model         string
	ResponseModel string
	StopReason    string
	Input         int64
	Output        int64
	CacheRead     int64
	CacheWrite    int64
	Reasoning     *int64
	DurationMs    *int64
	// Calls is how many model calls the report covers and Context the sum of the context each of them was sent (its
	// input with cache reads and writes); both nil when the runtime does not say, and the report then stays out of the
	// averages per model call.
	Calls   *int64
	Context *int64
}

// WithCalls says u covers n model calls and counts all of their input: the sum of their context is its input with
// cache reads and writes.
func (u Usage) WithCalls(n int64) Usage {
	context := u.Input + u.CacheRead + u.CacheWrite
	u.Calls, u.Context = &n, &context
	return u
}

// Observer receives the executor's run records: events, usage and process state changes. A nil runID means the record
// is not tied to a reply. Callbacks may come from goroutines inside the executor, so implementations must return
// quickly; a recording failure is only logged and does not affect the run.
type Observer interface {
	Event(agentID uuid.UUID, runID *uuid.UUID, e Event)
	Usage(agentID uuid.UUID, runID *uuid.UUID, u Usage)
	ProcessChanged(agentID uuid.UUID)
}

// NopObserver discards all run records.
type NopObserver struct{}

func (NopObserver) Event(uuid.UUID, *uuid.UUID, Event) {}
func (NopObserver) Usage(uuid.UUID, *uuid.UUID, Usage) {}
func (NopObserver) ProcessChanged(uuid.UUID)           {}

// reservedEnv lists the environment variables the executor controls, which credentials cannot override.
var reservedEnv = []string{"HOME", "PATH", "TMPDIR", "USER", "LOGNAME", "PI_CODING_AGENT_DIR", "PI_OFFLINE", "GIT_TERMINAL_PROMPT"}

// reservedEnvPrefix is the prefix of the environment variables loopctl reads. The executor injects LOOPCTL_AGENT_URL
// and LOOPCTL_AGENT_TOKEN; nothing with this prefix may be set by a credential or by pass-through, so that an Agent's
// loopctl cannot be pointed at another server.
const reservedEnvPrefix = "LOOPCTL_"

// IsReservedEnv reports whether an environment variable name is reserved by the executor.
func IsReservedEnv(name string) bool {
	return slices.Contains(reservedEnv, name) || strings.HasPrefix(name, reservedEnvPrefix)
}

// RuntimeCommand is one command or Skill an Agent's CLI reported for the "/" menu: Claude Code's command list, the
// commands an ACP agent advertises, Codex's Skills, Pi's get_commands (an extension command, a prompt template or a
// Skill command named skill:<name>).
type RuntimeCommand struct {
	// Name is the name without its "/" or "$".
	Name        string  `json:"name"`
	Description *string `json:"description"`
	// Skill: a Skill (the menu's Skills group) rather than a command.
	Skill bool `json:"skill,omitempty"`
	// Dollar: the CLI takes it as $<name> (Codex Skills, ACP names that start with $), not /<name>.
	Dollar bool `json:"dollar,omitempty"`
	// Hint is what it takes after its name, as the CLI says; empty when it takes nothing or does not say.
	Hint string `json:"hint,omitempty"`
	// Origin is where it comes from, when known: loop_now, builtin, project, user, plugin or mcp.
	Origin string `json:"origin,omitempty"`
	// Source is Pi's own word for it (extension, prompt, skill). Path is the file it comes from: for Pi the extension,
	// template or Skill (it tells which plugin a command belongs to), for Codex the Skill's SKILL.md (Codex needs it to
	// run the Skill).
	Source string `json:"source,omitempty"`
	Path   string `json:"path,omitempty"`
}

// Invocation is how a message starts to run the command: /<name>, or $<name> for one the CLI takes with a dollar.
func (c RuntimeCommand) Invocation() string {
	if c.Dollar {
		return "$" + c.Name
	}
	return "/" + c.Name
}

// RuntimeCommands is the list an Agent's CLI last reported.
type RuntimeCommands struct {
	CapturedAt time.Time `json:"capturedAt"`
	// Runtime is the runtime that reported the list (lists saved before it was recorded are Pi's).
	Runtime string `json:"runtime,omitempty"`
	// RestartVersion is the Agent's restart version (store.Agent.RestartVersion) when the process that reported the
	// list started: once the Agent's restart version has moved on, the list is from earlier settings. 0 for a list
	// saved before it was recorded.
	RestartVersion int64            `json:"restartVersion,omitempty"`
	Commands       []RuntimeCommand `json:"commands"`
}

// CommandReader reads the commands and Skills an Agent's CLI last reported; nil when it has reported none yet.
type CommandReader interface {
	Commands(agentID uuid.UUID) (*RuntimeCommands, error)
}
