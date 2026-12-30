package local

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"maps"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/google/uuid"

	"loop-now/internal/procgroup"
	"loop-now/internal/server/acpcli"
	"loop-now/internal/server/agentconfig"
	"loop-now/internal/server/agentruntime"
	"loop-now/internal/server/executor"
	"loop-now/internal/server/executor/local/acp"
	"loop-now/internal/server/executor/local/runturn"
	"loop-now/internal/server/messageimage"
	"loop-now/internal/server/modelcatalog"
	"loop-now/internal/server/store"
)

// acpClientName is how the platform introduces itself to an ACP agent (initialize).
const acpClientName = "loop-now"

// acpFlavor is what differs between the Agent Client Protocol runtimes.
type acpFlavor struct {
	runtime string // registry id
	binary  string // executable name on the login shell's PATH
	login   string // the command that logs in, for messages
	// args are the arguments that start the agent on stdio.
	args func(snap agentconfig.Snapshot, d agentDirs) []string
	// modelInSession: the model is chosen with session/set_model; otherwise it is given when the process starts.
	modelInSession bool
	// pluginSkills: the Skills go in a plugin directory given when the process starts; otherwise the platform prompt
	// lists them with where their SKILL.md is.
	pluginSkills bool
	// killOnStop: a stop ends the process (the next message continues the session in a new one); otherwise the prompt
	// is cancelled (session/cancel) and the process stays.
	killOnStop bool
	// emptyLoadIsMissing: loading a session the agent does not have succeeds without history; otherwise it fails.
	emptyLoadIsMissing bool
	// bareServers: the agent starts a session's MCP servers without its own environment, so the session gives them the
	// Agent's identity (see acpToolServers).
	bareServers bool
	// command is set for a local ACP command a person added: its executable is command.Command (a name on the login
	// shell's PATH or an absolute path), its environment adds command.Env, and it has no version to check.
	command *agentruntime.LocalCommand
	// background: the agent goes on with commands after its prompt has returned and reports on them by itself, so a
	// turn waits for them (see acp.Background); holds says which open tools do that.
	background func(kind string, rawInput json.RawMessage) bool
	// writeArgs are the arguments that start the agent to write a text (see writeText): the model and effort when they
	// are given at start, and none of the flags that approve every tool; nil means args (a local command).
	writeArgs func(model, effort string) []string
	// forget removes what the CLI keeps under home for the session sessionID it opened in cwd (its history entry), after
	// a text run; nil when that is not known.
	forget func(home, cwd, sessionID string) error
	// inputCache is whether the input count the agent reports includes the cached part (see usageRecord).
	inputCache acpInputCache
	// sessionModes are the agent's session modes (session/set_mode) for the permission modes, used when its session
	// offers them.
	sessionModes map[string]string
	// liveModel is how the agent's live session switches to another model and effort between turns (see
	// acpDriver.switchModel); acpNoLiveModel when it cannot.
	liveModel acpLiveModel
	// hiddenCommands are the commands the agent advertises that the "/" menu leaves out (see the flavor).
	hiddenCommands []string
	// hiddenText are the texts the agent writes into its replies for itself, left out of what the person sees (see
	// acp.Options.Hidden).
	hiddenText []string
}

// acpLiveModel is how an ACP agent switches a live session to another model and effort.
type acpLiveModel int

const (
	// acpNoLiveModel: it cannot; a change restarts the process (a local command, whose model is its own).
	acpNoLiveModel acpLiveModel = iota
	// acpSetModel: session/set_model with the id that carries the thinking level (Antigravity; measured on agy 1.5.20:
	// its log says "Switching model in session" and the next prompt runs on it).
	acpSetModel
	// acpConfigOptions: session/set_config_option for the model and for reasoning_effort (Grok, as grok 2.0.5
	// documents in its binary; not run against a logged-in Grok). It cannot drop the effort for a level that has none
	// (off).
	acpConfigOptions
)

// acpInputCache is whether an agent's input token count includes the cached part (cache reads and writes, which it
// reports beside it).
type acpInputCache int

const (
	// cacheByTotal: it does when the input and output alone make the reported total.
	cacheByTotal acpInputCache = iota
	// cacheApart: it never does (Antigravity: Gemini's input count leaves out cache reads).
	cacheApart
	// cacheInside: it always does (Grok: input plus output is its total, with the cache reads inside the input).
	cacheInside
)

// localCommandFlavor runs a local ACP command: its own arguments, the program's default model, Skills listed in the
// platform prompt, a stop by session/cancel (then the executor's kill after the timeout), and a session that loads
// without history counted as missing (an agent replays the history of a session it has).
func localCommandFlavor(rt agentruntime.Runtime) acpFlavor {
	cmd := *rt.Command
	return acpFlavor{runtime: rt.ID, binary: cmd.Command, emptyLoadIsMissing: true, command: &cmd,
		args: func(agentconfig.Snapshot, agentDirs) []string { return slices.Clone(cmd.Args) }}
}

// grokFlavor: `grok agent --always-approve --model M --reasoning-effort E --plugin-dir D stdio`. Grok's cancel is not
// relied on: a stop ends the process. A change of model or effort is made in the live session. An MCP server has only
// HOME, PATH, SHELL and USER of Grok's environment and what the session gives it, which Grok writes into none of its
// files (measured on 2.0.25: new and loaded sessions, a server that does not start, a Grok that is killed).
var grokFlavor = acpFlavor{runtime: agentruntime.Grok, binary: "grok", login: "grok login", pluginSkills: true, killOnStop: true, bareServers: true, liveModel: acpConfigOptions,
	args: func(snap agentconfig.Snapshot, d agentDirs) []string {
		// Outside Full access Grok's own --permission-mode (before agent) decides what it asks about; without it Grok
		// uses the mode the person configured (measured on 1.0.92).
		var args []string
		if mode := permissionMode(snap); mode == executor.ModeFull {
			args = []string{"agent", "--always-approve"}
		} else {
			args = append(grokAllow(toolServersOf(snap)), "--permission-mode", grokModes[mode], "agent")
		}
		args = append(args, "--model", snap.ModelID)
		if effort := acpEffort(snap); effort != "" {
			args = append(args, "--reasoning-effort", effort)
		}
		return append(args, "--plugin-dir", d.acpPlugin, "stdio")
	},
	writeArgs: func(model, effort string) []string {
		args := []string{"--permission-mode", "default", "agent", "--model", model}
		if effort != "" {
			args = append(args, "--reasoning-effort", effort)
		}
		return append(args, "stdio")
	},
	forget:     forgetGrokSession,
	inputCache: cacheInside,
	// always-approve (measured on 2.0.5) turns asking off inside Grok: the Agent's permission mode in Loop Now decides
	// that.
	hiddenCommands: []string{"always-approve"}}

// grokModes are Grok's --permission-mode values for the modes other than Full access.
var grokModes = map[string]string{executor.ModeSupervised: "default", executor.ModeAcceptEdits: "acceptEdits", executor.ModeAuto: "auto"}

// antigravityFlavor: `agy acp --dangerously-skip-permissions`; the model is chosen in the session, by the id that carries
// the thinking level (see acpSessionModel), when it opens and again for a change.
var antigravityFlavor = acpFlavor{runtime: agentruntime.Antigravity, binary: "agy", login: "agy acp --login", modelInSession: true, emptyLoadIsMissing: true, liveModel: acpSetModel,
	args: func(snap agentconfig.Snapshot, _ agentDirs) []string {
		if permissionMode(snap) == executor.ModeFull {
			return []string{"acp", "--dangerously-skip-permissions"}
		}
		return []string{"acp"}
	},
	// Its session modes (1.5.14): default asks before edits and commands as the person's own agy permission settings
	// say (agy acp takes no settings of its own), accept-edits, auto (only when the account has it), plan.
	sessionModes: map[string]string{executor.ModeSupervised: "default", executor.ModeAcceptEdits: "accept-edits", executor.ModeAuto: "auto"},
	background:   antigravityBackgroundCommand,
	writeArgs:    func(string, string) []string { return []string{"acp"} },
	forget:       forgetAntigravitySession,
	inputCache:   cacheApart,
	// A /goal tells the model to write one of these when the goal is met or the person cancels it, for agy to stop
	// going on; agy has no other markers of this kind (looked for in its program, 1.5.20).
	hiddenText: []string{"<!-- GOAL_COMPLETE -->", "<!-- GOAL_CANCELLED -->"}}

// sessionIDPattern is what a session id must look like before it names a file or folder to remove.
var sessionIDPattern = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9_-]*$`)

// forgetGrokSession removes the folder Grok keeps for a working folder (.grok/sessions/<working folder, escaped>): the
// session's own folder and the prompt history, which holds what was sent. The working folder is a text run's own
// (see WriteText), so the whole folder is the run's; anything else is refused, so a mistake can never reach
// .grok/sessions itself or the sessions of another folder.
func forgetGrokSession(home, cwd, sessionID string) error {
	if !sessionIDPattern.MatchString(sessionID) {
		return fmt.Errorf("unexpected session id %q", sessionID)
	}
	if !filepath.IsAbs(home) || !filepath.IsAbs(cwd) || filepath.Base(cwd) != textWorkDir || !strings.HasPrefix(filepath.Base(filepath.Dir(cwd)), textDirPrefix) {
		return fmt.Errorf("not a text run's working folder: %q", cwd)
	}
	sessions := filepath.Join(home, ".grok", "sessions")
	name := url.PathEscape(cwd)
	target := filepath.Join(sessions, name)
	if name == "" || name == "." || name == ".." || strings.ContainsAny(name, `/\`) || filepath.Dir(target) != sessions || filepath.Base(target) != name {
		return fmt.Errorf("unexpected Grok session folder %q", name)
	}
	return os.RemoveAll(target)
}

// forgetAntigravitySession removes what agy keeps for a session under .gemini/antigravity-cli: its conversation
// database (conversations/<id>.db and the files beside it), brain/<id> and annotations/<id>.pbtxt.
func forgetAntigravitySession(home, _, sessionID string) error {
	if !sessionIDPattern.MatchString(sessionID) {
		return fmt.Errorf("unexpected session id %q", sessionID)
	}
	dir := filepath.Join(home, ".gemini", "antigravity-cli")
	var errs []error
	for _, p := range []string{
		filepath.Join(dir, "conversations", sessionID+".db"), filepath.Join(dir, "conversations", sessionID+".db-wal"),
		filepath.Join(dir, "conversations", sessionID+".db-shm"), filepath.Join(dir, "conversations", sessionID+".db-journal"),
		filepath.Join(dir, "brain", sessionID), filepath.Join(dir, "annotations", sessionID+".pbtxt"),
	} {
		if err := os.RemoveAll(p); err != nil {
			errs = append(errs, err)
		}
	}
	return errors.Join(errs...)
}

// antigravityBackgroundCommand reports whether an open tool is a command agy goes on running after the prompt: its
// run_command (kind execute) moves to the background when it outlasts WaitMsBeforeAsync, its end comes with no prompt
// open, and agy then replies by itself. A daemon (IsDaemon) may never end and does not hold the turn.
func antigravityBackgroundCommand(kind string, rawInput json.RawMessage) bool {
	var in struct {
		IsDaemon bool `json:"IsDaemon"`
	}
	_ = json.Unmarshal(rawInput, &in)
	return kind == "execute" && !in.IsDaemon
}

// Waiting for an agent's background commands (acp.Background): besides the background wait (Options.ACPBackgroundWait),
// a turn that only waits for the agent's own reply ends after acpReplyQuiet without a word, and one that waits for
// nothing after acpSettle (agy begins its reply about two seconds after a command ends).
const (
	defaultACPBackgroundWait = 30 * time.Minute
	acpReplyQuiet            = 2 * time.Minute
	acpSettle                = 3 * time.Second
)

// clientOptions are the ACP client's options for this flavor.
func (f acpFlavor) clientOptions(o Options) acp.Options {
	opts := acp.Options{Kill: procgroup.Kill, Hidden: f.hiddenText, CallCounts: f.callCounts}
	if f.background != nil {
		opts.Background = &acp.Background{Holds: f.background, ReplyQuietLimit: acpReplyQuiet, Settle: acpSettle}
	}
	return opts
}

func acpFlavorOf(runtime string) (acpFlavor, bool) {
	for _, f := range []acpFlavor{grokFlavor, antigravityFlavor} {
		if f.runtime == runtime {
			return f, true
		}
	}
	return acpFlavor{}, false
}

// acpSessionModel is the model id chosen in the session (Antigravity): agy lists a model once per thinking level, so
// the model runs by the id for the Agent's level (gemini-4-neon at xhigh is gemini-4-neon-xhigh). An id recorded before
// the levels were merged names its level already and comes with off or no level; it runs as it is.
func acpSessionModel(snap agentconfig.Snapshot) string {
	if snap.ThinkingLevel == nil {
		return snap.ModelID
	}
	return modelcatalog.LevelModelID(snap.ModelID, *snap.ThinkingLevel)
}

// acpEffort is the reasoning effort for the Agent's thinking level (the runtimes name them the same way); off or none
// leaves the model's default.
func acpEffort(snap agentconfig.Snapshot) string { return acpLevelEffort(snap.ThinkingLevel) }

func acpLevelEffort(level *string) string {
	if level == nil || *level == "off" {
		return ""
	}
	return *level
}

// acpDriver runs an Agent Client Protocol agent installed on the user's computer (Grok, Antigravity): an unmodified CLI
// found on the login shell's PATH, with this computer's login (the real HOME) and no API key. One process holds the
// Agent's one session; the session id is the session reference.
type acpDriver struct {
	e *Executor
	f acpFlavor
}

// acpProcess is an ACP agent process with the session it runs.
type acpProcess struct {
	*acp.Client
	f               acpFlavor
	binary, version string
	sessionID       string
	// started reports whether a prompt of this session has run (the agent then has the session saved).
	started atomic.Bool
	// instructions is the platform prompt block that goes with the next message (empty when the session has it);
	// instructionsSum is its fingerprint, recorded in instructionsFile once a message carried it.
	instructions, instructionsSum, instructionsFile string
	// handoff is the regular conversation a task instance's new session starts with (sent with the first message);
	// handoffSent is set once a message carried it, until afterTurn records it.
	handoff     *executor.TaskStartHandoff
	handoffSent bool
	exiting     atomic.Bool
	// advertised are the commands the agent last advertised; advertisedSeen is closed once it has advertised any.
	advertisedMu   sync.Mutex
	advertised     []acp.Command
	advertisedSeen chan struct{}
}

// advertise keeps the commands the agent advertised.
func (ap *acpProcess) advertise(commands []acp.Command) {
	ap.advertisedMu.Lock()
	defer ap.advertisedMu.Unlock()
	first := ap.advertised == nil
	ap.advertised = slices.Clone(commands)
	if ap.advertised == nil {
		ap.advertised = []acp.Command{}
	}
	if first {
		close(ap.advertisedSeen)
	}
}

// advertisedCommands returns the commands the agent last advertised (nil when it has not).
func (ap *acpProcess) advertisedCommands() []acp.Command {
	ap.advertisedMu.Lock()
	defer ap.advertisedMu.Unlock()
	return slices.Clone(ap.advertised)
}

// PromptCommand sends a command the agent advertised as typed: the platform prompt block and a task's handoff are not
// put in front of it, and wait for the next message.
func (ap *acpProcess) PromptCommand(ctx context.Context, _ executor.RuntimeCommand, text string, sink runturn.Sink, images ...messageimage.Content) (runturn.Result, error) {
	r, err := ap.Client.Prompt(ctx, ap.sessionID, text, sink, images...)
	if err != nil || (r.Outcome == runturn.OutcomeFailed && r.Text == "") {
		return r, err
	}
	ap.started.Store(true)
	return r, nil
}

func acpOf(p *proc) *acpProcess {
	ap, _ := p.rt.(*acpProcess)
	return ap
}

// Prompt sends one message to the session, with the platform prompt block first when the session does not have it.
func (ap *acpProcess) Prompt(ctx context.Context, text string, sink runturn.Sink, images ...messageimage.Content) (runturn.Result, error) {
	if ap.handoff != nil {
		text = ap.handoff.Text + "\n\n" + text
	}
	if ap.instructions != "" {
		text = ap.instructions + "\n\n" + text
	}
	r, err := ap.Client.Prompt(ctx, ap.sessionID, text, sink, images...)
	if err != nil || (r.Outcome == runturn.OutcomeFailed && r.Text == "") {
		return r, err
	}
	ap.started.Store(true)
	if ap.handoff != nil {
		ap.handoffSent = true
	}
	if ap.instructions != "" {
		b, _ := json.Marshal(acpInstructionsRecord{Session: ap.sessionID, Sum: ap.instructionsSum})
		if os.WriteFile(ap.instructionsFile, b, 0o600) == nil {
			ap.instructions = ""
		}
	}
	return r, nil
}

// Abort stops the prompt in progress: Grok's process is ended (after asking it to cancel, so the prompt ends as
// stopped), Antigravity's prompt is cancelled.
func (ap *acpProcess) Abort(context.Context) error {
	if !ap.f.killOnStop {
		return ap.Cancel()
	}
	if !ap.InPrompt() {
		return nil // not sent yet; the executor asks again
	}
	ap.exiting.Store(true)
	_ = ap.Cancel()
	ap.Kill()
	return nil
}

// Exiting reports whether the process is ending after a stop (see retiringProcess).
func (ap *acpProcess) Exiting() bool { return ap.exiting.Load() }

// acpInstructionsRecord is which platform prompt (by fingerprint) a session already has.
type acpInstructionsRecord struct {
	Session string `json:"session"`
	Sum     string `json:"sum"`
}

func (ad acpDriver) name() string    { return runtimeName(ad.f.runtime) }
func (ad acpDriver) runtime() string { return ad.f.runtime }

// identity: a local command restarts when the command changes. The model and effort are given when the process starts
// (Grok) or the session opens (Antigravity), and switched in the live session afterwards (see switchModel).
func (ad acpDriver) identity(agentconfig.Snapshot) string {
	if c := ad.f.command; c != nil {
		b, _ := json.Marshal(c)
		sum := sha256.Sum256(b)
		return hex.EncodeToString(sum[:])
	}
	return ""
}

// canSwitch: Antigravity switches model and level together; Grok switches either, but cannot drop the effort for a
// level that has none (off), so that change restarts. Neither has a service tier; a local command switches nothing.
func (ad acpDriver) canSwitch(from *modelChoice, snap agentconfig.Snapshot) bool {
	switch ad.f.liveModel {
	case acpSetModel:
		return sameValue(from.tier, snap.ServiceTier)
	case acpConfigOptions:
		return sameValue(from.tier, snap.ServiceTier) && (acpEffort(snap) != "" || acpLevelEffort(from.thinking) == "")
	}
	return false
}

// switchModel switches the live session: Antigravity to the id agy lists for the model at the level, Grok to the model
// and then, when it has one, the effort (again after a new model, which may reset it).
func (ad acpDriver) switchModel(ctx context.Context, p *proc, from *modelChoice, snap agentconfig.Snapshot) error {
	ap := acpOf(p)
	if ap == nil {
		return errors.New("not an ACP process")
	}
	switch ad.f.liveModel {
	case acpSetModel:
		return ap.SetModel(ctx, ap.sessionID, acpSessionModel(snap))
	case acpConfigOptions:
		if from.model != snap.ModelID {
			if err := ap.SetConfigOption(ctx, ap.sessionID, "model", snap.ModelID); err != nil {
				return err
			}
		}
		if effort := acpEffort(snap); effort != "" && (effort != acpLevelEffort(from.thinking) || from.model != snap.ModelID) {
			return ap.SetConfigOption(ctx, ap.sessionID, "reasoning_effort", effort)
		}
		return nil
	}
	return errors.New(ad.name() + " cannot switch its model in place")
}

// syncAssets puts the Skills (loopctl and the Agent's Skill copies) where the runtime finds them: Grok's plugin
// directory, or a Skill directory the platform prompt lists for Antigravity.
func (ad acpDriver) syncAssets(ctx context.Context, snap agentconfig.Snapshot, d agentDirs) ([]string, error) {
	if ad.f.pluginSkills {
		return nil, ad.e.writeSkillPlugin(ctx, snap, d.acpPlugin)
	}
	if err := os.RemoveAll(d.acpSkills); err != nil {
		return nil, err
	}
	return nil, ad.e.syncSkillDir(ctx, snap, d.acpSkills)
}

func (acpDriver) clearAssets(d agentDirs) error {
	if err := os.RemoveAll(d.acpPlugin); err != nil {
		return err
	}
	return os.RemoveAll(d.acpSkills)
}

// sessionSaved: a session id can only be checked by loading it; ready reports a missing session.
func (acpDriver) sessionSaved(string) bool { return true }

// savedSession is the session once a prompt of it has run, or once the agent has begun to answer one (the agent has it
// saved by then).
func (acpDriver) savedSession(p *proc) string {
	ap := acpOf(p)
	if ap == nil || ap.sessionID == "" || (!ap.started.Load() && !ap.Answered(ap.sessionID)) {
		return ""
	}
	return ap.sessionID
}

// keepsSessions: the runtime keeps its sessions itself, under the real HOME.
func (acpDriver) keepsSessions() bool { return true }

// acpBinary finds the runtime's executable: tests and explicit configuration use Options.GrokBin or AntigravityBin;
// otherwise it is looked up on the PATH of the user's login shell.
func (e *Executor) acpBinary(ctx context.Context, f acpFlavor) (string, error) {
	explicit := e.o.GrokBin
	switch {
	case f.command != nil && filepath.IsAbs(f.binary):
		explicit = f.binary
	case f.command != nil:
		explicit = ""
	case f.runtime == agentruntime.Antigravity:
		explicit = e.o.AntigravityBin
	}
	if explicit != "" {
		if info, err := os.Stat(explicit); err != nil || !info.Mode().IsRegular() {
			return "", acpcli.ErrNotFound
		}
		return explicit, nil
	}
	var dirs []string
	if e.o.UserPath != nil {
		dirs = e.o.UserPath(ctx)
	}
	return acpcli.Find(f.binary, dirs)
}

// ACPHelperEnv is the environment for running grok or agy outside an Agent (--version, the login state, the model
// list): the real HOME, USER, the base part of the run PATH plus the PATH of the user's login shell and the passed-through
// variables, without API keys. GET /runtimes uses it too; nil when the real home cannot be read.
func (e *Executor) ACPHelperEnv(ctx context.Context) []string {
	home, err := e.o.RealHome()
	if err != nil || !filepath.IsAbs(home) {
		return nil
	}
	var dirs []string
	if e.o.UserPath != nil {
		dirs = e.o.UserPath(ctx)
	}
	var extra []string
	for _, name := range e.o.Passthrough {
		if v := e.o.Getenv(name); v != "" && !executor.IsReservedEnv(name) && !e.modelSecretEnv(name) {
			extra = append(extra, name+"="+v)
		}
	}
	return acpcli.Env(acpcli.EnvOptions{Home: home, User: e.o.Username, Path: append(filepath.SplitList(e.o.ExecBasePath), dirs...), Extra: extra})
}

// acpVersion reads the version of bin and checks it is supported.
func (ad acpDriver) acpVersion(ctx context.Context, bin string) (string, error) {
	version, err := acpcli.Version(ctx, bin, ad.e.ACPHelperEnv(ctx))
	if err != nil {
		return "", fail(executor.ErrRuntimeUnavailable, "Could not read the version of %s on this computer (%s): %v", ad.name(), bin, err)
	}
	if rt, _ := agentruntime.ByID(ad.f.runtime); !acpcli.AtLeast(version, rt.MinVersion) {
		return version, fail(executor.ErrRuntimeUnavailable, "%s %s on this computer is older than %s, the oldest version Loop Now supports. Update it and try again.", ad.name(), version, rt.MinVersion)
	}
	return version, nil
}

func (ad acpDriver) errNotFound() error {
	return fail(executor.ErrRuntimeUnavailable, "%s was not found on this computer: %s is not on the login shell's PATH. Install it on this computer and log in first.", ad.name(), ad.f.binary)
}

// notReady says why the CLI cannot run now: not found, too old (a runtime of the registry), or its last model list or
// turn found it logged out.
func (ad acpDriver) notReady(ctx context.Context) error {
	bin, err := ad.e.acpBinary(ctx, ad.f)
	if err != nil {
		return ad.errNotFound()
	}
	if ad.f.command == nil {
		if _, err := ad.acpVersion(ctx, bin); err != nil {
			return err
		}
	}
	if ad.e.ACPLoginState(ad.f.runtime) == acpcli.LoggedOut {
		return fail(executor.ErrRuntimeLoginRequired, "%s", ad.loginMessage())
	}
	return nil
}

// start finds the CLI, checks its version and starts the agent in the Agent's workspace.
func (ad acpDriver) start(ctx context.Context, spec startSpec) (started, error) {
	e, snap, d := ad.e, spec.snap, spec.d
	bin, err := e.acpBinary(ctx, ad.f)
	if err != nil {
		return started{}, ad.errNotFound()
	}
	if home, err := e.o.RealHome(); err != nil || !filepath.IsAbs(home) {
		return started{}, fail(executor.ErrInternal, "Could not read the server user's home directory (%s needs this computer's login).", ad.name())
	}
	version := ""
	if ad.f.command == nil {
		if version, err = ad.acpVersion(ctx, bin); err != nil {
			return started{}, err
		}
	}
	cmd := exec.Command(bin, ad.f.args(snap, d)...)
	cmd.Env = acpEnv(spec.env)
	if c := ad.f.command; c != nil {
		// The environment a person gave the command is added as is (it may hold a key the program needs).
		for _, k := range slices.Sorted(maps.Keys(c.Env)) {
			cmd.Env = append(cmd.Env, k+"="+c.Env[k])
		}
	}
	if err := checkWorkDir(snap, d); err != nil {
		return started{}, err
	}
	cmd.Dir = workDir(snap, d)
	procgroup.Configure(cmd)
	if err := ctx.Err(); err != nil {
		return started{}, err
	}
	client, err := acp.Start(cmd, ad.f.clientOptions(e.o))
	if err != nil {
		return started{}, fail(executor.ErrRuntimeStartFailed, "Could not start %s %s: %v", ad.name(), version, err)
	}
	if err := procgroup.Started(cmd); err != nil {
		e.snapshotLog(snap).Warn(ad.name()+" process is not under group management; stopping can only end the process itself", "pid", client.Pid(), "err", err)
	}
	return started{rt: &acpProcess{Client: client, f: ad.f, binary: bin, version: version, instructionsFile: d.acpInstructions, advertisedSeen: make(chan struct{})},
		binary: bin, version: version}, nil
}

// locate finds the CLI as start does.
func (ad acpDriver) locate(ctx context.Context) (string, error) { return ad.e.acpBinary(ctx, ad.f) }

// acpEnv is the environment given to the agent: the platform's common environment without Pi's directory variables and
// without API keys, so only this computer's login is used.
func acpEnv(env []string) []string {
	out := make([]string, 0, len(env))
	for _, kv := range acpcli.StripEnv(env) {
		k, _, _ := strings.Cut(kv, "=")
		if k == "PI_CODING_AGENT_DIR" || k == "PI_OFFLINE" {
			continue
		}
		out = append(out, kv)
	}
	return out
}

// attach passes on the usage the agent reports for each prompt, its background tasks and the prompts it runs by itself.
func (ad acpDriver) attach(p *proc) {
	if ap := acpOf(p); ap != nil {
		ap.SetObserver(acpObserver{e: ad.e, p: p, f: ad.f})
		// The agent advertises its commands when the session opens and each time they change: each list is saved.
		ap.SetCommands(func(_ string, commands []acp.Command) {
			ap.advertise(commands)
			ad.e.storeCommands(p, ad.runtimeCommands(commands))
		})
		ap.SetSelfTurns(func(about string) runturn.SelfTurn { return ad.e.selfTurnBegan(p, about) })
		// Full access can grant an action, but only the person can answer a question.
		if asker := ad.e.o.Permissions; asker != nil {
			ap.SetElicitation(func(ctx context.Context, form acp.ElicitRequest) acp.ElicitAnswer {
				run := p.curRun.Load()
				if run == nil {
					return acp.ElicitAnswer{Cancelled: true}
				}
				return asker.AskPermission(ctx, executor.PermissionAsk{
					AgentID: p.agentID, RunID: *run, Runtime: p.drv.runtime(), Kind: executor.PermissionQuestion,
					Title: form.Title(), Question: &form,
				})
			})
		}
		if p.mode != executor.ModeFull {
			ap.SetPermissions(func(ctx context.Context, r acp.PermissionRequest) bool {
				if server := acpToolServer(r); server != "" && serverIn(p.toolServers, server) {
					// Loop Now's server decides about its own tools; one action never shows two cards.
					return true
				}
				kind, title, detail := acpPermission(r)
				return ad.e.askPermission(ctx, p, kind, title, detail, commandOf(kind, detail)).Approved
			})
		}
	}
}

// acpPermission is how an ACP permission request is shown: an execute tool is a command, an edit, delete or move a file
// change (its diff contents, or input in Claude Code's shape, as lines removed and added), a fetch network access,
// anything else a tool; input that is not read otherwise is shown as indented JSON.
func acpPermission(r acp.PermissionRequest) (kind, title, detail string) {
	var in struct {
		Command string `json:"command"`
	}
	_ = json.Unmarshal(r.RawInput, &in)
	detail = executor.PrettyJSON(r.RawInput)
	switch r.Kind {
	case "execute":
		kind = executor.PermissionCommand
		if in.Command != "" {
			detail = in.Command
		}
	case "edit", "delete", "move":
		kind = executor.PermissionFileChange
		if change, ok := acpContentChange(r.Content); ok {
			detail = change
		} else if change, ok := acpInputChange(r.RawInput); ok {
			detail = change
		} else if len(r.Content) > 0 && string(r.Content) != "null" {
			detail = executor.PrettyJSON(r.Content)
		}
	case "fetch":
		kind = executor.PermissionNetwork
	default:
		kind = executor.PermissionTool
	}
	title = firstLine(r.Title)
	if title == "" {
		title = firstLine(in.Command)
	}
	if title == "" {
		title = "Use a tool"
	}
	return kind, title, detail
}

// acpContentChange is a tool call's content when it holds diffs ({type: diff, path, oldText, newText}; no oldText is
// a new file), with its text contents as plain lines; false when it holds no diff.
func acpContentChange(content json.RawMessage) (string, bool) {
	var items []struct {
		Type    string  `json:"type"`
		Path    string  `json:"path"`
		OldText *string `json:"oldText"`
		NewText string  `json:"newText"`
		Content struct {
			Type string `json:"type"`
			Text string `json:"text"`
		} `json:"content"`
	}
	if json.Unmarshal(content, &items) != nil {
		return "", false
	}
	var d executor.ChangeDetail
	diffs := false
	for _, it := range items {
		switch {
		case it.Type == "diff" && it.Path != "":
			diffs = true
			d.File(it.Path)
			if it.OldText == nil {
				d.Note("New file")
				d.Added(it.NewText)
			} else {
				d.Diff(*it.OldText, it.NewText)
			}
		case it.Type == "content" && it.Content.Type == "text" && strings.TrimSpace(it.Content.Text) != "":
			d.Note(it.Content.Text)
		}
	}
	return d.String(), diffs
}

// acpInputChange is a tool's input in Claude Code's shape (Grok's edit tools): a file_path with edits, with old_string
// and new_string, or with content.
func acpInputChange(raw json.RawMessage) (string, bool) {
	var in struct {
		FilePath string          `json:"file_path"`
		Edits    json.RawMessage `json:"edits"`
		Old      *string         `json:"old_string"`
		New      *string         `json:"new_string"`
		Content  *string         `json:"content"`
	}
	if json.Unmarshal(raw, &in) != nil || in.FilePath == "" {
		return "", false
	}
	switch {
	case len(in.Edits) > 0 && string(in.Edits) != "null":
		return claudeFileChange("MultiEdit", raw)
	case in.Old != nil && in.New != nil:
		return claudeFileChange("Edit", raw)
	case in.Content != nil:
		return claudeFileChange("Write", raw)
	}
	return "", false
}

// stopBackground stops tasks with the agent's means: Grok kills each (_x.ai/task/kill), and one it does not have is
// gone, as stopped; Antigravity has no means to stop one, so session/cancel ends all of the session's background
// commands, each recorded with the reason of this stop.
func (ad acpDriver) stopBackground(ctx context.Context, p *proc, ids []string) (map[string]string, error) {
	ap := acpOf(p)
	if ap == nil || len(ids) == 0 {
		return nil, nil
	}
	if ad.f.background != nil {
		reason := p.bgStopReason(ids[0])
		for _, t := range ad.e.bgRunning(p) {
			p.bgSetStopReason(t.ID, reason)
		}
		return nil, ap.CancelBackground(ap.sessionID)
	}
	gone := map[string]string{}
	var errs []error
	for _, id := range ids {
		if has, err := ap.KillTask(ctx, ap.sessionID, id); err != nil {
			errs = append(errs, err)
		} else if !has {
			gone[id] = executor.BackgroundStopped
		}
	}
	return gone, errors.Join(errs...)
}

// stopsAllAtOnce: Antigravity's only means, session/cancel, ends all of the session's background commands.
func (ad acpDriver) stopsAllAtOnce(*proc) bool { return ad.f.background != nil }

// acpObserver records the usage an ACP agent reports with each prompt's result as one record of the turn, which covers
// the model calls the agent says the prompt made (Grok does, Antigravity does not). Only what the agent sends is used:
// Antigravity's own replies after its background commands end with usage_update, which has the context's size and no
// token counts, so they are not counted.
type acpObserver struct {
	e *Executor
	p *proc
	f acpFlavor
}

func (o acpObserver) Usage(u acp.Usage) {
	o.e.usage(o.p, o.f.usageRecord(u, o.p.provider, o.p.choice.Load().model), true)
}

// Compaction records a compaction the agent reported doing by itself (Grok's auto_compact_completed).
func (o acpObserver) Compaction(c runturn.Compaction, inTurn bool) { o.e.compaction(o.p, c, inTurn) }

// TaskStarted lists a command the agent moved to the background, labelled with the command.
func (o acpObserver) TaskStarted(t acp.Task) {
	label := t.Command
	if label == "" {
		label = t.Description
	}
	if label == "" {
		label = t.ID
	}
	o.e.bgStarted(o.p, executor.BackgroundTask{ID: t.ID, Kind: executor.BackgroundCommand, Label: label, ToolCallID: t.ToolCallID})
}

// TaskEnded records its end: failed with an exit code other than 0, else completed; killed is stopped, with the reason a stop was
// asked for (none when the agent killed it by itself).
func (o acpObserver) TaskEnded(t acp.TaskEnd) {
	end := executor.BackgroundEnd{Status: executor.BackgroundCompleted, ExitCode: t.ExitCode, Output: t.Output}
	switch {
	case t.Killed || o.p.bgStopReason(t.ID) != "":
		end.Status, end.StopReason = executor.BackgroundStopped, o.p.bgStopReason(t.ID)
		if end.StopReason == "" && o.p.replyStopping.Load() {
			end.StopReason = executor.StopReplyStopped // a reply's stop (session/cancel) ended it
		}
	case t.ExitCode != nil && *t.ExitCode != 0:
		end.Status = executor.BackgroundFailed
	}
	o.e.bgEnded(o.p, t.ID, end)
}

// usageRecord is the usage record for what an ACP agent reports for a prompt: the input leaves out the cached part,
// which is recorded as cache reads and writes (see acpInputCache); reasoning is part of output; the response model is
// the model the agent says it used, else the Agent's model.
func (f acpFlavor) usageRecord(u acp.Usage, provider, model string) executor.Usage {
	cache := u.CacheRead + u.CacheWrite
	inside := f.inputHasCache(u)
	input := u.Input
	if inside {
		input = max(u.Input-cache, 0)
	}
	var reasoning *int64
	if u.Thought != nil {
		r := min(*u.Thought, u.Output)
		reasoning = &r
	}
	response := u.Model
	if response == "" {
		response = model
	}
	r := executor.Usage{Kind: "assistant", Provider: provider, Model: model, ResponseModel: response, StopReason: u.StopReason,
		Input: input, Output: u.Output, CacheRead: u.CacheRead, CacheWrite: u.CacheWrite, Reasoning: reasoning}
	if u.Calls != nil {
		// The prompt's counts are the sum over its calls (Grok 1.0.92: the input of its four calls added up).
		r = r.WithCalls(*u.Calls)
	}
	return r
}

// inputHasCache reports whether the agent's input count includes the cached part (see acpInputCache).
func (f acpFlavor) inputHasCache(u acp.Usage) bool {
	return f.inputCache == cacheInside ||
		f.inputCache == cacheByTotal && u.CacheRead+u.CacheWrite > 0 && u.Total != nil && *u.Total == u.Input+u.Output
}

// callCounts are a prompt's counts as the counts of its one model call, as in its usage record (the input without the
// cached part); a count the agent left out stays unknown. When the agent's input includes the cache, that input is the
// call's context, and the input without it is known only when both cache counts are.
func (f acpFlavor) callCounts(u acp.Usage) runturn.CallCounts {
	given := func(v int64, ok bool) *int64 {
		if !ok {
			return nil
		}
		return &v
	}
	n := runturn.CallCounts{CacheRead: given(u.CacheRead, u.Given.CacheRead), CacheWrite: given(u.CacheWrite, u.Given.CacheWrite), Output: given(u.Output, u.Given.Output)}
	switch {
	case !u.Given.Input:
	case f.inputHasCache(u):
		n.Context = given(u.Input, true)
		if u.Given.CacheRead && u.Given.CacheWrite {
			n.Input = given(max(u.Input-u.CacheRead-u.CacheWrite, 0), true)
		}
	default:
		n.Input = given(u.Input, true)
	}
	return n
}

// ready opens the connection and the session: it loads the recorded session (its replayed history is not passed on) or
// opens a new one, chooses the model when the runtime takes it in the session, and decides whether the platform prompt
// goes with the next message. A recorded session the agent no longer has is a missing session.
func (ad acpDriver) ready(ctx context.Context, p *proc, spec startSpec) error {
	e, ap, snap, d := ad.e, acpOf(p), spec.snap, spec.d
	ctx, cancel := context.WithTimeout(ctx, e.o.StartTimeout)
	defer cancel()
	agent, err := ap.Initialize(ctx, acpClientName, "1")
	if err != nil {
		return ad.startFailure(p, err)
	}
	// Grok lists its commands in initialize (_meta.availableCommands) as well; the session's own list replaces them.
	var meta struct {
		AvailableCommands json.RawMessage `json:"availableCommands"`
	}
	if json.Unmarshal(agent.Meta, &meta) == nil && meta.AvailableCommands != nil {
		if commands := acp.ParseCommands(meta.AvailableCommands); commands != nil {
			ap.advertise(commands)
		}
	}
	// The platform gives the session only Loop Now's own tools.
	var identity map[string]string
	if ad.f.bareServers {
		identity = identityOf(spec.env)
	}
	loopctl, servers := e.toolServers(snap)
	mcp := acpToolServers(loopctl, servers, identity)
	var modes []string // the session modes the agent offers
	if spec.sessionFile != "" {
		lost := !agent.LoadSession
		if !lost {
			s, err := ap.LoadSession(ctx, spec.sessionFile, workDir(snap, d), mcp)
			modes = s.Modes
			lost = acpSessionNotFound(err) || (err == nil && ad.f.emptyLoadIsMissing && s.Replayed == 0)
			if err != nil && !lost {
				return ad.startFailure(p, err)
			}
		}
		if lost {
			if mErr := e.src.MarkSessionMissing(ctx, snap.AgentID, &spec.runID); mErr != nil {
				return mErr
			}
			return fail(executor.ErrSessionMissing, "The recorded %s session %s no longer exists; the next message starts a new session with the saved conversation.", ad.name(), spec.sessionFile)
		}
		ap.sessionID = spec.sessionFile
		ap.started.Store(true)
	} else {
		s, err := ap.NewSession(ctx, workDir(snap, d), mcp)
		if err != nil {
			return ad.startFailure(p, err)
		}
		ap.sessionID, modes = s.ID, s.Modes
		// A task instance's first session starts with the regular conversation (the runtime cannot copy the session).
		if snap.ForkSessionFile != "" {
			var h executor.TaskStartHandoff
			b, err := os.ReadFile(snap.ForkSessionFile)
			if err != nil || json.Unmarshal(b, &h) != nil || h.Text == "" {
				return fail(executor.ErrRuntimeStartFailed, "The task's copy of the regular conversation cannot be read.")
			}
			ap.handoff = &h
		}
	}
	if ad.f.modelInSession && snap.ModelID != modelcatalog.LocalCommandDefaultModel {
		if err := ad.chooseModel(ctx, p, spec); err != nil {
			return err
		}
	}
	// The permission mode is the agent's own session mode, when its session offers it; otherwise it stays in the mode
	// it starts in.
	if mode, ok := ad.f.sessionModes[permissionMode(snap)]; ok && slices.Contains(modes, mode) {
		if err := ap.SetMode(ctx, ap.sessionID, mode); err != nil {
			return ad.startFailure(p, err)
		}
	}
	text, sum := ad.instructions(d)
	var rec acpInstructionsRecord
	if b, err := os.ReadFile(d.acpInstructions); err == nil {
		_ = json.Unmarshal(b, &rec)
	}
	if rec.Session != ap.sessionID || rec.Sum != sum {
		ap.instructions, ap.instructionsSum = text, sum
	}
	return nil
}

// acpSessionNotFound reports whether a session/load failure says the session does not exist (Grok: "Path not found.",
// data code FS_NOT_FOUND).
func acpSessionNotFound(err error) bool {
	var rpc *acp.RPCError
	if !errors.As(err, &rpc) {
		return false
	}
	return strings.Contains(string(rpc.Data), "NOT_FOUND") || strings.Contains(strings.ToLower(rpc.Message), "not found")
}

func (ad acpDriver) startFailure(p *proc, err error) error {
	ap := acpOf(p)
	switch {
	case acp.IsAuthRequired(err):
		return fail(executor.ErrRuntimeLoginRequired, "%s", ad.loginMessage())
	case errors.Is(err, runturn.ErrExited):
		return fail(executor.ErrRuntimeStartFailed, "%s %s exited while starting. %s", ad.name(), ap.version, strings.TrimSpace(ap.Stderr()))
	}
	return fail(executor.ErrRuntimeStartFailed, "%s %s did not start: %v", ad.name(), ap.version, err)
}

// acpModelRetryDelays are the waits before a new session tries its model again when the agent does not know it. agy
// 1.5.20 answers session/set_model with "Unknown model ID" (-32602) while it has no model list: it fetches the list
// from its service when it starts and again on each set_model (its log, when that fetch failed: "failed to get model
// config: failed to get load code assist response: ... EOF"). 15 s of waiting in all, as long as acpModelReadReserve of
// the start's time is left for reading the model list afresh after the last try.
var acpModelRetryDelays = []time.Duration{time.Second, 2 * time.Second, 4 * time.Second, 8 * time.Second}

const acpModelReadReserve = 10 * time.Second

// chooseModel chooses the model in the new session (session/set_model, by the id for the Agent's level). A model the
// agent does not know is tried again after each of acpModelRetryDelays, each try recorded in the run record
// (model.retry_started and model.retry_ended, with the agent's own answer); one it still does not know fails the start
// as modelRefused says. A live switch it refuses restarts the process (see Executor.acquire), so the new session
// chooses the model here.
func (ad acpDriver) chooseModel(ctx context.Context, p *proc, spec startSpec) error {
	ap, snap := acpOf(p), spec.snap
	id := acpSessionModel(snap)
	err := ap.SetModel(ctx, ap.sessionID, id)
	attempt := 0
	for _, delay := range acpModelRetryDelays {
		if !acp.IsUnknownModel(err) {
			break
		}
		if deadline, ok := ctx.Deadline(); ok && time.Until(deadline) < delay+acpModelReadReserve {
			break
		}
		attempt++
		ad.e.event(snap.AgentID, &spec.runID, store.EventModelRetryStarted, map[string]any{
			"attempt": attempt, "maxAttempts": len(acpModelRetryDelays), "delayMs": delay.Milliseconds(), "errorMessage": err.Error()})
		if werr := ad.e.modelRetryWait(ctx, delay); werr != nil {
			err = werr
			break
		}
		err = ap.SetModel(ctx, ap.sessionID, id)
	}
	if attempt > 0 {
		data := map[string]any{"success": err == nil, "attempt": attempt}
		if err != nil {
			data["finalError"] = err.Error()
		}
		ad.e.event(snap.AgentID, &spec.runID, store.EventModelRetryEnded, data)
	}
	switch {
	case err == nil:
		return nil
	case acp.IsUnknownModel(err):
		return ad.modelRefused(ctx, p, snap, err)
	}
	return ad.startFailure(p, err)
}

// modelRetryWait waits d before a start tries its model again (see acpModelRetryDelays), or until ctx ends.
func (e *Executor) modelRetryWait(ctx context.Context, d time.Duration) error {
	if e.o.ModelRetryWait != nil {
		return e.o.ModelRetryWait(ctx, d)
	}
	t := time.NewTimer(d)
	defer t.Stop()
	select {
	case <-t.C:
		return nil
	case <-ctx.Done():
		return ctx.Err()
	}
}

// modelRefused is the failure of a start whose model the agent still does not know after the tries. Its model list,
// read afresh, tells why: a list without the model means the runtime does not offer it now (model_not_listed, naming
// the model and level as the catalog does); a list that cannot be read means the agent may have none now (as when it
// cannot reach its service). When the list has the model after all, the agent's own answer is the failure. Each
// message keeps the agent's answer (refusal), so the run record has it also when there was no time to try again.
func (ad acpDriver) modelRefused(ctx context.Context, p *proc, snap agentconfig.Snapshot, refusal error) error {
	ap := acpOf(p)
	id := acpSessionModel(snap)
	listed, err := ad.listsModel(ctx, ap.binary, id)
	switch {
	case err != nil:
		return fail(executor.ErrRuntimeStartFailed, "%s %s did not start: it did not know the model %s (%v), and its model list cannot be read now (%s). Try again shortly.",
			ad.name(), ap.version, id, refusal, firstLine(err.Error()))
	case !listed:
		return fail(executor.ErrModelNotListed, "%s does not offer %s right now; choose another model or thinking level in the Agent's settings. Its answer: %v",
			ad.name(), ad.modelLabel(snap), refusal)
	}
	return ad.startFailure(p, refusal)
}

// listsModel reads the agent's model list afresh and reports whether it has id. The runtime that chooses its model in
// the session (Antigravity) lists its models with agy models, which asks its service; an empty list counts as one that
// cannot be read.
func (ad acpDriver) listsModel(ctx context.Context, bin, id string) (bool, error) {
	env := ad.e.ACPHelperEnv(ctx)
	if env == nil {
		return false, errors.New("the real home directory cannot be read")
	}
	list, err := acpcli.AntigravityModels(ctx, bin, env)
	if err == nil && len(list) == 0 {
		err = errors.New("it listed no models")
	}
	if err != nil {
		return false, err
	}
	return slices.ContainsFunc(list, func(m acpcli.Model) bool { return m.ID == id }), nil
}

// modelLabel names snap's model as the catalog does ("Gemini 4 Neon"; its id when the catalog does not have it), with
// the thinking level when the level is part of the id the session runs it by.
func (ad acpDriver) modelLabel(snap agentconfig.Snapshot) string {
	name := snap.ModelID
	if ad.e.o.Models != nil {
		if c := ad.e.o.Models.Snapshot(); c != nil {
			if p, ok := c.Provider(snap.Provider); ok {
				for _, m := range p.Models {
					if m.ID == snap.ModelID && m.Name != "" {
						name = m.Name
					}
				}
			}
		}
	}
	if snap.ThinkingLevel != nil && acpSessionModel(snap) != snap.ModelID {
		return name + " at thinking level " + *snap.ThinkingLevel
	}
	return name
}

func (ad acpDriver) loginMessage() string {
	if ad.f.login == "" {
		return fmt.Sprintf("%s on this computer is not logged in. Log in with the program itself on this computer and try again.", ad.name())
	}
	return fmt.Sprintf("%s on this computer is not logged in. Run %s on this computer and try again.", ad.name(), ad.f.login)
}

// instructions is the block that gives the session the platform prompt (ACP has no system prompt of its own) and its
// fingerprint. For a runtime without a Skill directory it also lists the Skills and where their SKILL.md is.
func (ad acpDriver) instructions(d agentDirs) (string, string) {
	prompt, _ := os.ReadFile(d.prompt)
	var b strings.Builder
	b.WriteString("<loop-now-instructions>\nThese are your standing instructions from Loop Now, the platform that runs you. Follow them for the rest of this conversation; when they change, the new ones come with a later message.\n\n")
	b.WriteString(strings.TrimSpace(string(prompt)))
	if !ad.f.pluginSkills {
		b.WriteString(skillGuide(d.acpSkills))
	}
	b.WriteString("\n</loop-now-instructions>")
	sum := sha256.Sum256([]byte(b.String()))
	return b.String(), hex.EncodeToString(sum[:])
}

// skillGuide lists the Skills in dir (each a folder with a SKILL.md) with their description and where to read them.
func skillGuide(dir string) string {
	entries, err := os.ReadDir(dir)
	if err != nil || len(entries) == 0 {
		return ""
	}
	var b strings.Builder
	b.WriteString("\n\n## Skills\n\nEach Skill is a folder with a SKILL.md that explains how to do one kind of work. Before you do that kind of work, read its SKILL.md and follow it.\n")
	for _, entry := range entries {
		path := filepath.Join(dir, entry.Name(), "SKILL.md")
		data, err := os.ReadFile(path)
		if !entry.IsDir() || err != nil {
			continue
		}
		fmt.Fprintf(&b, "- %s: %s (%s)\n", entry.Name(), skillDescription(string(data)), path)
	}
	return strings.TrimRight(b.String(), "\n")
}

// skillDescription is the description in a SKILL.md's front matter; empty when it has none.
func skillDescription(skill string) string {
	front, ok := strings.CutPrefix(strings.TrimSpace(skill), "---")
	if !ok {
		return ""
	}
	front, _, _ = strings.Cut(front, "\n---")
	for line := range strings.Lines(front) {
		if v, ok := strings.CutPrefix(strings.TrimSpace(line), "description:"); ok {
			return strings.Trim(strings.TrimSpace(v), `"'`)
		}
	}
	return ""
}

func (acpDriver) beforeTurn(context.Context, *proc, agentconfig.Snapshot) error { return nil }

// afterTurn records the session once a prompt of it has run, records the handoff a task instance's first message
// carried (context.handoff, reason task_start), and words a missing login.
func (ad acpDriver) afterTurn(p *proc, tr runturn.Result) runturn.Result {
	ap := acpOf(p)
	if ap == nil {
		return tr
	}
	if h := ap.handoff; h != nil && ap.handoffSent {
		ap.handoff, ap.handoffSent = nil, false
		ad.e.event(p.agentID, p.curRun.Load(), store.EventContextHandoff, map[string]any{"id": uuid.Must(uuid.NewV7()).String(), "reason": store.HandoffTaskStart,
			"fromRuntime": h.FromRuntime, "toRuntime": h.ToRuntime, "includedMessages": h.IncludedMessages, "omittedMessages": h.OmittedMessages,
			"images": h.Images, "bytes": h.Bytes, "budgetBytes": h.BudgetBytes})
	}
	if id := ad.savedSession(p); id != "" {
		p.sessMu.Lock()
		p.sessionFile = id
		p.sessMu.Unlock()
	}
	switch {
	case tr.ErrorCode == executor.ErrRuntimeLoginRequired:
		tr.ErrorMessage = ad.loginMessage()
		ad.e.noteACPLogin(ad.f.runtime, acpcli.LoggedOut)
	case tr.Outcome == runturn.OutcomeCompleted:
		ad.e.noteACPLogin(ad.f.runtime, acpcli.LoggedIn)
	}
	return tr
}

func (ad acpDriver) exited() (string, string) {
	return executor.ErrRuntimeExited, "The " + ad.name() + " process exited."
}

func (ad acpDriver) crashMessage(p *proc, stderrTail string) string {
	version := ""
	if ap := acpOf(p); ap != nil {
		version = ap.version
	}
	return strings.TrimSpace(ad.name() + " " + version + " process exited unexpectedly. " + stderrTail)
}

// ACPLoginState is the last login conclusion for an ACP runtime (acpcli.LoggedIn, LoggedOut or Unknown), kept by the
// background read of its model list (ACPModels) and corrected by turns; empty when there is none yet. The runtime
// status reads it instead of running grok models or agy models, which go online.
func (e *Executor) ACPLoginState(runtime string) string {
	v, _ := e.acpLogins.Load(runtime)
	s, _ := v.(string)
	return s
}

// noteACPLogin keeps a login conclusion; an unknown one does not replace a conclusion already kept.
func (e *Executor) noteACPLogin(runtime, state string) {
	if state == acpcli.Unknown {
		e.acpLogins.LoadOrStore(runtime, state)
		return
	}
	e.acpLogins.Store(runtime, state)
}

// ACPModels returns the models the runtime's CLI on this computer lists for its login, for the model catalog: Grok's
// from a short-lived agent's initialize (with each model's reasoning efforts), Antigravity's from agy models (which
// lists a model once per thinking level; see modelcatalog.MergeLevelModels). It also keeps the runtime's login
// conclusion (ACPLoginState): Antigravity's from the same agy models, Grok's from grok models run alongside.
func (e *Executor) ACPModels(ctx context.Context, runtime string) ([]modelcatalog.LocalModel, error) {
	f, ok := acpFlavorOf(runtime)
	if !ok {
		return nil, fmt.Errorf("%w: %s", executor.ErrUnsupportedRuntime, runtimeName(runtime))
	}
	bin, err := e.acpBinary(ctx, f)
	if err != nil {
		return nil, err
	}
	env := e.ACPHelperEnv(ctx)
	if env == nil {
		return nil, errors.New("the real home directory cannot be read")
	}
	if f.runtime == agentruntime.Antigravity {
		list, err := acpcli.AntigravityModels(ctx, bin, env)
		e.noteACPLogin(f.runtime, acpcli.AntigravityLoginOf(list, err))
		if err != nil {
			return nil, err
		}
		out := make([]modelcatalog.LocalModel, 0, len(list))
		for _, m := range list {
			out = append(out, modelcatalog.LocalModel{ID: m.ID, Name: m.Name, Images: true})
		}
		return modelcatalog.MergeLevelModels(out), nil
	}
	login := make(chan string, 1)
	go func() { login <- acpcli.GrokLogin(ctx, bin, env) }()
	models, err := e.grokModels(ctx, bin, env)
	e.noteACPLogin(f.runtime, <-login)
	return models, err
}

// grokModels reads the models Grok lists in its initialize (_meta.modelState) from a short-lived agent.
func (e *Executor) grokModels(ctx context.Context, bin string, env []string) ([]modelcatalog.LocalModel, error) {
	ctx, cancel := context.WithTimeout(ctx, time.Minute)
	defer cancel()
	cmd := exec.Command(bin, "agent", "stdio")
	cmd.Env = env
	cmd.Dir = os.TempDir()
	procgroup.Configure(cmd)
	c, err := acp.Start(cmd, acp.Options{Kill: procgroup.Kill})
	if err != nil {
		return nil, err
	}
	defer func() {
		_ = c.CloseStdin()
		select {
		case <-c.Done():
		case <-time.After(5 * time.Second):
			c.Kill()
			<-c.Done()
		}
	}()
	agent, err := c.Initialize(ctx, acpClientName, "1")
	if err != nil {
		return nil, err
	}
	var meta struct {
		ModelState struct {
			AvailableModels []struct {
				ModelID string `json:"modelId"`
				Name    string `json:"name"`
				Meta    struct {
					ReasoningEfforts []struct {
						ID      string `json:"id"`
						Default bool   `json:"default"`
					} `json:"reasoningEfforts"`
				} `json:"_meta"`
			} `json:"availableModels"`
		} `json:"modelState"`
	}
	if err := json.Unmarshal(agent.Meta, &meta); err != nil {
		return nil, fmt.Errorf("Grok's initialize lists no models: %w", err)
	}
	var out []modelcatalog.LocalModel
	for _, m := range meta.ModelState.AvailableModels {
		model := modelcatalog.LocalModel{ID: m.ModelID, Name: m.Name, Images: agent.Images}
		for _, effort := range m.Meta.ReasoningEfforts {
			model.Efforts = append(model.Efforts, effort.ID)
			if effort.Default {
				model.DefaultEffort = effort.ID
			}
		}
		out = append(out, model)
	}
	return out, nil
}

// acpTextLimit is the most text a text run collects before it is stopped.
const acpTextLimit = 1 << 20

// writeText runs the agent once in dir with this computer's login: started without the flags that approve every tool,
// a new session with no MCP servers, the model and level chosen as for an Agent, one prompt (the instructions first),
// every permission request turned down. A tool it starts (other than thinking or fetching a web page) ends the run at
// once, as a failure. Afterwards the process ends and the session's record in the CLI's own history is removed.
func (ad acpDriver) writeText(ctx context.Context, dir, _ string, req executor.TextRequest) (string, error) {
	e, f := ad.e, ad.f
	bin, err := e.acpBinary(ctx, f)
	if err != nil {
		return "", textUnavailable("%s was not found on this computer: %s is not on the login shell's PATH. Install it and log in first.", ad.name(), f.binary)
	}
	home, err := e.o.RealHome()
	if err != nil || !filepath.IsAbs(home) {
		return "", textUnavailable("Could not read the server user's home directory (%s needs this computer's login).", ad.name())
	}
	if f.command == nil {
		if _, err := ad.acpVersion(ctx, bin); err != nil {
			var fl *failure
			if errors.As(err, &fl) {
				return "", textUnavailable("%s", fl.msg)
			}
			return "", textUnavailable("%v", err)
		}
	}
	effort := ""
	if req.ThinkingLevel != nil && *req.ThinkingLevel != "off" {
		effort = *req.ThinkingLevel
	}
	args := f.args(agentconfig.Snapshot{}, agentDirs{})
	if f.writeArgs != nil {
		args = f.writeArgs(req.Model, effort)
	}
	cmd := exec.Command(bin, args...)
	cmd.Env = acpEnv(e.ACPHelperEnv(ctx))
	if c := f.command; c != nil {
		for _, k := range slices.Sorted(maps.Keys(c.Env)) {
			cmd.Env = append(cmd.Env, k+"="+c.Env[k])
		}
	}
	cmd.Dir = dir
	procgroup.Configure(cmd)
	client, err := acp.Start(cmd, acp.Options{Kill: procgroup.Kill, RejectPermissions: true})
	if err != nil {
		return "", textFailed("Could not start %s: %v", ad.name(), err)
	}
	_ = procgroup.Started(cmd)
	sessionID := ""
	defer func() {
		_ = client.CloseStdin()
		client.Kill()
		select {
		case <-client.Done():
		case <-time.After(5 * time.Second):
		}
		if sessionID != "" && f.forget != nil {
			if err := f.forget(home, dir, sessionID); err != nil && e.log != nil {
				e.log.Warn("could not remove the session a text run left in the CLI's history", "runtime", f.runtime, "err", err)
			}
		}
	}()
	stopped := make(chan struct{})
	defer close(stopped)
	go func() {
		select {
		case <-ctx.Done():
			client.Kill()
		case <-stopped:
		}
	}()
	if _, err := client.Initialize(ctx, acpClientName, "1"); err != nil {
		return "", ad.textStartFailure(ctx, client, err)
	}
	s, err := client.NewSession(ctx, dir, nil)
	if err != nil {
		return "", ad.textStartFailure(ctx, client, err)
	}
	sessionID = s.ID
	if f.modelInSession && req.Model != modelcatalog.LocalCommandDefaultModel {
		model := req.Model
		if req.ThinkingLevel != nil {
			model = modelcatalog.LevelModelID(model, *req.ThinkingLevel)
		}
		if err := client.SetModel(ctx, s.ID, model); err != nil {
			return "", ad.textStartFailure(ctx, client, err)
		}
	}
	sink := &textSink{kill: client.Kill}
	r, err := client.Prompt(ctx, s.ID, textPrompt(req), sink)
	if ctx.Err() != nil {
		return "", ctx.Err()
	}
	text, tool, over := sink.result()
	switch {
	case tool != "":
		return "", textFailed("%s tried to use a tool while writing (%s), so it was stopped. Try again, or choose another writer.", ad.name(), tool)
	case over:
		return "", textFailed("%s wrote more than Loop Now takes for a draft, so it was stopped.", ad.name())
	case err != nil:
		return "", textFailed("%s could not write it: %v", ad.name(), err)
	case r.Outcome == runturn.OutcomeFailed && r.ErrorCode == executor.ErrRuntimeLoginRequired:
		return "", textFailed("%s", ad.loginMessage())
	case r.Outcome == runturn.OutcomeFailed:
		reason := r.ErrorMessage
		if reason == "" {
			reason = lastLines(client.Stderr(), 3)
		}
		return "", textFailed("%s could not write it: %s", ad.name(), reason)
	case r.Outcome == runturn.OutcomeAborted:
		return "", textFailed("%s stopped before it finished writing.", ad.name())
	}
	return text, nil
}

// textStartFailure is a failure before the prompt: a login the agent asks for, or the process's own words.
func (ad acpDriver) textStartFailure(ctx context.Context, client *acp.Client, err error) error {
	if ctx.Err() != nil {
		return ctx.Err()
	}
	if acp.IsAuthRequired(err) {
		return textFailed("%s", ad.loginMessage())
	}
	if errors.Is(err, runturn.ErrExited) {
		return textFailed("%s exited while starting. %s", ad.name(), lastLines(client.Stderr(), 3))
	}
	return textFailed("%s did not start: %v", ad.name(), err)
}

// textSink collects a text run's reply; a tool other than thinking or fetching a web page, or too long a reply, ends
// the process at once.
type textSink struct {
	kill func()
	mu   sync.Mutex
	text strings.Builder
	tool string
	over bool
}

func (s *textSink) TextDelta(delta string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.text.Len()+len(delta) > acpTextLimit {
		if !s.over {
			s.over = true
			go s.kill()
		}
		return
	}
	s.text.WriteString(delta)
}

func (s *textSink) ToolStarted(_, name string) {
	if name == "think" || name == "fetch" {
		return
	}
	s.mu.Lock()
	first := s.tool == ""
	if first {
		s.tool = name
	}
	s.mu.Unlock()
	if first {
		go s.kill()
	}
}

func (s *textSink) ToolEnded(string, string, bool) {}

func (s *textSink) result() (text, tool string, over bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.text.String(), s.tool, s.over
}

// acpCommandsWait is how long the list read after a start waits for the agent's first advertisement (it comes as the
// session opens, if at all).
const acpCommandsWait = 5 * time.Second

// commands returns the commands the agent advertised (waiting a little for the first list): names that start with $
// are its Skills.
func (ad acpDriver) commands(ctx context.Context, p *proc) ([]executor.RuntimeCommand, error) {
	ap := acpOf(p)
	if ap == nil {
		return nil, errors.New("not an ACP process")
	}
	select {
	case <-ap.advertisedSeen:
	case <-time.After(acpCommandsWait):
	case <-ctx.Done():
	}
	return ad.runtimeCommands(ap.advertisedCommands()), nil
}

// runtimeCommands are the menu's entries for what the agent advertised.
func (ad acpDriver) runtimeCommands(commands []acp.Command) []executor.RuntimeCommand {
	out := []executor.RuntimeCommand{}
	for _, c := range commands {
		if slices.Contains(ad.f.hiddenCommands, c.Name) {
			continue
		}
		cmd := executor.RuntimeCommand{Name: c.Name, Hint: c.Hint}
		if name, ok := strings.CutPrefix(c.Name, "$"); ok {
			cmd.Name, cmd.Skill, cmd.Dollar = name, true, true
		}
		if c.Description != "" {
			d := c.Description
			cmd.Description = &d
		}
		out = append(out, cmd)
	}
	return out
}

// acpCompactCommand is the command an agent advertises to compact its session.
const acpCompactCommand = "compact"

// Stop reasons of an ACP prompt that completes: the agent ended it, or it reached a limit first.
const (
	acpEndTurn         = "end_turn"
	acpMaxTokens       = "max_tokens"
	acpMaxTurnRequests = "max_turn_requests"
)

// compact sends the agent its own /compact (with the instructions after it), when it advertised one; the agent reports
// no token counts. In a process that has just started it waits a little for the first advertisement, which comes as
// the session opens. Only a prompt the agent says it ended of its own accord (stop reason end_turn) compacted: one it
// ends as cancelled, at its token or request limit, or without the stop reason the protocol requires, is a failure (a
// stop asked for here is told apart by the run, which reports it as interrupted).
func (ad acpDriver) compact(ctx context.Context, p *proc, instructions string) (executor.CompactionResult, error) {
	ap := acpOf(p)
	if ap == nil {
		return executor.CompactionResult{}, fail(executor.ErrInternal, "Not an ACP process.")
	}
	select {
	case <-ap.advertisedSeen:
	case <-time.After(acpCommandsWait):
	case <-ctx.Done():
		return executor.CompactionResult{}, ctx.Err()
	}
	if !slices.ContainsFunc(ap.advertisedCommands(), func(c acp.Command) bool { return c.Name == acpCompactCommand }) {
		return executor.CompactionResult{}, fail(executor.ErrRuntimeError, "%s does not offer /compact, so the conversation cannot be compacted.", ad.name())
	}
	text := "/" + acpCompactCommand
	if instructions = strings.TrimSpace(instructions); instructions != "" {
		text += " " + instructions
	}
	r, stop, err := ap.Client.PromptStop(ctx, ap.sessionID, text, nil)
	if err != nil {
		return executor.CompactionResult{}, err
	}
	switch r.Outcome {
	case runturn.OutcomeCompleted:
		ap.started.Store(true)
		switch stop {
		case acpEndTurn:
			return executor.CompactionResult{NoCounts: true}, nil
		case "":
			return executor.CompactionResult{}, fail(executor.ErrRuntimeError, "%s ended the compaction without a stop reason, so Loop Now cannot tell it compacted the conversation.", ad.name())
		case acpMaxTokens:
			return executor.CompactionResult{}, fail(executor.ErrRuntimeError, "%s reached its token limit while compacting (max_tokens), so the conversation was not compacted.", ad.name())
		case acpMaxTurnRequests:
			return executor.CompactionResult{}, fail(executor.ErrRuntimeError, "%s reached its limit of model requests while compacting (max_turn_requests), so the conversation was not compacted.", ad.name())
		}
		return executor.CompactionResult{}, fail(executor.ErrRuntimeError, "%s ended the compaction with stop reason %q, so the conversation was not compacted.", ad.name(), stop)
	case runturn.OutcomeAborted:
		ap.started.Store(true)
		return executor.CompactionResult{}, fail(executor.ErrRuntimeError, "%s stopped the compaction before it ended, so the conversation was not compacted.", ad.name())
	}
	if r.ErrorCode == executor.ErrRuntimeExited {
		return executor.CompactionResult{}, runturn.ErrExited
	}
	return executor.CompactionResult{}, fail(r.ErrorCode, "%s", r.ErrorMessage)
}
