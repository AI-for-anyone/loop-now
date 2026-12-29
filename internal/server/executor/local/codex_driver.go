package local

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strings"
	"sync/atomic"
	"time"

	"github.com/google/uuid"

	"loop-now/internal/procgroup"
	"loop-now/internal/server/agentconfig"
	"loop-now/internal/server/agentruntime"
	"loop-now/internal/server/codexcli"
	"loop-now/internal/server/executor"
	"loop-now/internal/server/executor/local/codexapp"
	"loop-now/internal/server/executor/local/runturn"
	"loop-now/internal/server/messageimage"
	"loop-now/internal/server/modelcatalog"
	"loop-now/internal/server/store"
)

// codexClientName is how the platform introduces itself to Codex (initialize); Codex records it as the originator of
// the threads.
const codexClientName = "loop-now"

// codexDriver is the Codex CLI installed on the user's computer: an unmodified codex found on the login shell's PATH,
// run as `codex app-server` with the user's Codex home (CODEX_HOME, where its login and conversations live; the
// platform neither reads nor stores its credentials) and the Agent's own HOME. One process holds the Agent's one
// thread; the thread id is the session reference.
type codexDriver struct{ e *Executor }

// codexProcess is a Codex app-server process with the thread it runs.
type codexProcess struct {
	*codexapp.Client
	binary, version string
	// threadID is the thread this process runs; model, effort and speed (see speed) are sent with every turn.
	threadID, model, effort string
	// tier is the service tier chosen for the Agent; nil is the one in the person's own Codex settings, as they apply in
	// cwd, the folder the thread works in. tierGiven reports that the thread was given a tier, so it no longer runs at
	// the one Codex takes by itself.
	tier      *string
	cwd       string
	tierGiven bool
	log       *slog.Logger
	// resumed reports that the process continues a recorded thread (saved before it started).
	resumed bool
	// noted is set once the thread has been noted for archiving later.
	noted atomic.Bool
}

func codexOf(p *proc) *codexProcess {
	cp, _ := p.rt.(*codexProcess)
	return cp
}

// Prompt sends one message as a turn of the process's thread.
func (cp *codexProcess) Prompt(ctx context.Context, text string, sink runturn.Sink, images ...messageimage.Content) (runturn.Result, error) {
	return cp.Turn(ctx, text, cp.turnOptions(ctx, images), sink)
}

// turnOptions are the settings a turn is sent with.
func (cp *codexProcess) turnOptions(ctx context.Context, images []messageimage.Content) codexapp.TurnOptions {
	return codexapp.TurnOptions{ThreadID: cp.threadID, Model: cp.model, Effort: cp.effort, ServiceTier: cp.speed(ctx), Images: images}
}

// codexSettingsTimeout bounds reading the person's Codex settings before a turn.
const codexSettingsTimeout = 5 * time.Second

// speed is the service tier the thread's next turn is to run at: the chosen one, or, with none chosen, the one in the
// person's own Codex settings as they are now. It is given with every turn, because Codex keeps the last one it was given
// for the thread, also when the thread continues in a new process. Empty leaves it to Codex: the settings name none and
// the thread was never given one, or they cannot be read.
func (cp *codexProcess) speed(ctx context.Context) string {
	if cp.tier != nil {
		cp.tierGiven = true
		return *cp.tier
	}
	ctx, cancel := context.WithTimeout(ctx, codexSettingsTimeout)
	defer cancel()
	tier, err := cp.ConfigServiceTier(ctx, cp.cwd)
	switch {
	case err != nil:
		cp.log.Warn("could not read the service tier in the person's Codex settings; the thread keeps the one it has", "threadId", cp.threadID, "serviceTier", cp.ServiceTier(), "err", err)
		return ""
	case tier != "":
		cp.tierGiven = true
		return tier
	case cp.tierGiven:
		return "default"
	}
	return ""
}

// PromptCommand runs one of Codex's own commands (/review, /goal, /init) through the app-server, and sends a Skill the
// person named ($<name>) with its text: Codex gets the Skill beside the text, as from its own composer. Anything else
// goes as typed.
func (cp *codexProcess) PromptCommand(ctx context.Context, cmd executor.RuntimeCommand, text string, sink runturn.Sink, images ...messageimage.Content) (runturn.Result, error) {
	if res, ok, err := cp.builtin(ctx, cmd, text, sink, images); ok {
		return res, err
	}
	opts := cp.turnOptions(ctx, images)
	if cmd.Skill && cmd.Path != "" {
		opts.Skills = []codexapp.Skill{{Name: cmd.Name, Path: cmd.Path}}
	}
	return cp.Turn(ctx, text, opts, sink)
}

// Abort stops the turn in progress; the process stays.
func (cp *codexProcess) Abort(context.Context) error { return cp.Interrupt() }

func (codexDriver) name() string { return runtimeName(agentruntime.Codex) }

func (codexDriver) runtime() string { return agentruntime.Codex }

// identity: model and effort go with every turn and the thread settings with every start, so nothing of Codex's own
// needs a restart beyond what the executor compares.
func (codexDriver) identity(agentconfig.Snapshot) string { return "" }

// codexEffort is the reasoning effort for the Agent's thinking level: the level itself when Codex names it the same
// way; off leaves the model's default.
func codexEffort(snap agentconfig.Snapshot) string { return codexLevelEffort(snap.ThinkingLevel) }

func codexLevelEffort(level *string) string {
	if level == nil || *level == "off" {
		return ""
	}
	return *level
}

// canSwitch: the model, effort and service tier go with every turn. A turn with no effort leaves the one an earlier turn
// gave in place, so going from an effort to a level that has none (off) restarts the process.
func (codexDriver) canSwitch(from *modelChoice, snap agentconfig.Snapshot) bool {
	return codexEffort(snap) != "" || codexLevelEffort(from.thinking) == ""
}

// switchModel sends the new model, effort and service tier with the next turn and the ones after it.
func (codexDriver) switchModel(_ context.Context, p *proc, _ *modelChoice, snap agentconfig.Snapshot) error {
	cp := codexOf(p)
	if cp == nil {
		return errors.New("not a Codex process")
	}
	cp.model, cp.effort, cp.tier = snap.ModelID, codexEffort(snap), snap.ServiceTier
	return nil
}

// syncAssets rebuilds the Skill directory the platform gives Codex (loopctl and the Agent's Skill copies); ready hands
// it to Codex as an extra Skill root.
func (cd codexDriver) syncAssets(ctx context.Context, snap agentconfig.Snapshot, d agentDirs) ([]string, error) {
	_, err := cd.e.syncSkills(ctx, snap, d.codexSkills)
	return nil, err
}

func (codexDriver) clearAssets(d agentDirs) error { return os.RemoveAll(d.codexSkills) }

// sessionSaved: a thread id can only be checked by continuing it; ready reports a missing thread.
func (codexDriver) sessionSaved(string) bool { return true }

// codexBinary finds codex: tests and explicit configuration use Options.CodexBin; otherwise it is looked up on the PATH
// of the user's login shell.
func (e *Executor) codexBinary(ctx context.Context) (string, error) {
	if e.o.CodexBin != "" {
		if info, err := os.Stat(e.o.CodexBin); err != nil || !info.Mode().IsRegular() {
			return "", codexcli.ErrNotFound
		}
		return e.o.CodexBin, nil
	}
	var dirs []string
	if e.o.UserPath != nil {
		dirs = e.o.UserPath(ctx)
	}
	return codexcli.Find(dirs)
}

// CodexHome is the user's Codex home (CODEX_HOME, else .codex in the real home), where its conversations are; empty
// when the home cannot be read.
func (e *Executor) CodexHome() string { return e.codexHome() }

// codexHome is the user's Codex home (CODEX_HOME, else .codex in the real home); empty when the home cannot be read.
func (e *Executor) codexHome() string {
	home, err := e.o.RealHome()
	if err != nil || !filepath.IsAbs(home) {
		return ""
	}
	return codexcli.Home(e.o.Getenv, home)
}

// prepareCodexHome creates the default Codex home in the real home when it is missing (codexcli.PrepareHome), before
// codex runs with CODEX_HOME set to it; when that fails, codex reports the missing home itself.
func (e *Executor) prepareCodexHome(realHome string) {
	if err := codexcli.PrepareHome(e.o.Getenv, realHome); err != nil && e.log != nil {
		e.log.Warn("could not create the Codex home; codex cannot run until it exists", "err", err)
	}
}

// CodexHelperEnv is the environment for running codex outside an Agent (--version, login status, a short-lived
// app-server for the model list, forks and archiving): the real HOME, USER, the base part of the run PATH plus the PATH
// of the user's login shell, the passed-through variables, and CODEX_HOME. GET /runtimes uses it too. The default Codex
// home is created first when it is missing (prepareCodexHome).
func (e *Executor) CodexHelperEnv(ctx context.Context) []string {
	home, err := e.o.RealHome()
	if err != nil || !filepath.IsAbs(home) {
		return nil
	}
	e.prepareCodexHome(home)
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
	return codexcli.Env(codexcli.EnvOptions{Home: home, CodexHome: codexcli.Home(e.o.Getenv, home), User: e.o.Username,
		Path: append(filepath.SplitList(e.o.ExecBasePath), dirs...), Extra: extra})
}

// codexVersion reads the version of bin and checks it is supported.
func (e *Executor) codexVersion(ctx context.Context, bin string) (string, error) {
	version, err := codexcli.Version(ctx, bin, e.CodexHelperEnv(ctx))
	if err != nil {
		return "", fail(executor.ErrRuntimeUnavailable, "Could not read the version of Codex on this computer (%s): %v", bin, err)
	}
	if min := codexMinVersion(); !codexcli.AtLeast(version, min) {
		return version, fail(executor.ErrRuntimeUnavailable, "Codex %s on this computer is older than %s, the oldest version Loop Now supports. Update Codex and try again.", version, min)
	}
	return version, nil
}

func codexMinVersion() string {
	rt, _ := agentruntime.ByID(agentruntime.Codex)
	return rt.MinVersion
}

func errCodexNotFound() error {
	return fail(executor.ErrRuntimeUnavailable, "Codex was not found on this computer: codex is not on the login shell's PATH. Install Codex on this computer and log in first.")
}

// notReady says why Codex cannot run now: not found or too old.
func (cd codexDriver) notReady(ctx context.Context) error {
	bin, err := cd.e.codexBinary(ctx)
	if err != nil {
		return errCodexNotFound()
	}
	_, err = cd.e.codexVersion(ctx, bin)
	return err
}

// start finds codex, checks its version and starts its app-server in the Agent's workspace.
func (cd codexDriver) start(ctx context.Context, spec startSpec) (started, error) {
	e, snap, d := cd.e, spec.snap, spec.d
	bin, err := e.codexBinary(ctx)
	if err != nil {
		return started{}, errCodexNotFound()
	}
	codexHome := e.codexHome()
	if codexHome == "" {
		return started{}, fail(executor.ErrInternal, "Could not read the server user's home directory (Codex needs this computer's login).")
	}
	// The version is read through CodexHelperEnv, which also creates the default Codex home when it is missing.
	version, err := e.codexVersion(ctx, bin)
	if err != nil {
		return started{}, err
	}
	if err := checkWorkDir(snap, d); err != nil {
		return started{}, err
	}
	cmd := exec.Command(bin, "app-server")
	cmd.Env = codexEnv(spec.env, codexHome)
	cmd.Dir = workDir(snap, d)
	procgroup.Configure(cmd)
	if err := ctx.Err(); err != nil {
		return started{}, err
	}
	client, err := codexapp.Start(cmd, codexapp.Options{Kill: procgroup.Kill})
	if err != nil {
		return started{}, fail(executor.ErrRuntimeStartFailed, "Could not start Codex %s: %v", version, err)
	}
	if err := procgroup.Started(cmd); err != nil {
		e.snapshotLog(snap).Warn("Codex process is not under group management; stopping can only end the process itself", "pid", client.Pid(), "err", err)
	}
	cp := &codexProcess{Client: client, binary: bin, version: version, model: snap.ModelID, effort: codexEffort(snap), tier: snap.ServiceTier,
		cwd: workDir(snap, d), log: e.snapshotLog(snap)}
	return started{rt: cp, binary: bin, version: version}, nil
}

// locate finds codex as start does.
func (cd codexDriver) locate(ctx context.Context) (string, error) { return cd.e.codexBinary(ctx) }

// codexEnv is the environment given to codex: the platform's common environment without Pi's directory variables and
// without OpenAI or Codex variables (passed through, from CLI credentials or from plugins), plus CODEX_HOME pointing at
// the user's Codex home: only the local login is used.
func codexEnv(env []string, codexHome string) []string {
	out := make([]string, 0, len(env))
	for _, kv := range env {
		k, _, _ := strings.Cut(kv, "=")
		if k == "PI_CODING_AGENT_DIR" || k == "PI_OFFLINE" {
			continue
		}
		out = append(out, kv)
	}
	return codexcli.WithHome(out, codexHome)
}

// attach hooks up usage and rate limit events.
func (cd codexDriver) attach(p *proc) {
	if cp := codexOf(p); cp != nil {
		cp.SetObserver(codexObserver{e: cd.e, p: p})
		if p.mode != executor.ModeFull {
			cp.SetApprovals(func(ctx context.Context, a codexapp.Approval) bool {
				return cd.e.askPermission(ctx, p, a.Kind, a.Title, a.Detail, a.Command).Approved
			})
		}
	}
}

// codexModes are the thread's approval settings for each permission mode (T3's): Supervised asks for anything outside
// a read-only sandbox, Auto-accept edits lets it write in the working folder and asks for the rest, Auto has Codex's
// reviewer decide first; Full access asks nothing (today's settings).
var codexModes = map[string][3]string{
	executor.ModeSupervised:  {"untrusted", "read-only", ""},
	executor.ModeAcceptEdits: {"on-request", "workspace-write", ""},
	executor.ModeAuto:        {"on-request", "workspace-write", "auto_review"},
}

// ready opens the connection, gives Codex the Agent's Skill directory and opens the thread: it continues the recorded
// thread, forks the regular thread on a task instance's first start, or starts a new one. A recorded thread that Codex
// no longer has is a missing session, as a missing session file is for Pi.
func (cd codexDriver) ready(ctx context.Context, p *proc, spec startSpec) error {
	e, cp, snap, d := cd.e, codexOf(p), spec.snap, spec.d
	ctx, cancel := context.WithTimeout(ctx, e.o.StartTimeout)
	defer cancel()
	if _, err := cp.Initialize(ctx, codexClientName, "1"); err != nil {
		return cd.startFailure(p, err)
	}
	if err := cp.SetSkillRoots(ctx, []string{d.codexSkills}); err != nil {
		return cd.startFailure(p, err)
	}
	opts := codexapp.ThreadOptions{Cwd: workDir(snap, d), Model: snap.ModelID}
	if m, ok := codexModes[permissionMode(snap)]; ok {
		opts.ApprovalPolicy, opts.Sandbox, opts.ApprovalsReviewer = m[0], m[1], m[2]
	}
	if b, err := os.ReadFile(d.prompt); err == nil {
		opts.DeveloperInstructions = string(b)
	}
	if cmd := e.browserCommand(snap); cmd != "" {
		opts.Config = codexBrowserMCP(cmd)
	}
	// A new thread and a fork take the settings' service tier by themselves when none is chosen; a thread that continues
	// takes the one it last ran at, so it is given one.
	opts.ServiceTier, cp.tierGiven = value(cp.tier), cp.tier != nil
	how := "started"
	switch {
	case spec.sessionFile != "":
		how, cp.tierGiven = "continued", true
		opts.ServiceTier = cp.speed(ctx)
		err := cp.ResumeThread(ctx, spec.sessionFile, opts)
		if codexapp.IsThreadNotFound(err) {
			if mErr := e.src.MarkSessionMissing(ctx, snap.AgentID, &spec.runID); mErr != nil {
				return mErr
			}
			return fail(executor.ErrSessionMissing, "The recorded Codex thread %s no longer exists; the next message starts a new session with the saved conversation.", spec.sessionFile)
		}
		if err != nil {
			return cd.startFailure(p, err)
		}
		cp.threadID, cp.resumed = spec.sessionFile, true
	case snap.ForkSessionFile != "":
		var base codexBaseline
		b, err := os.ReadFile(snap.ForkSessionFile)
		if err != nil || json.Unmarshal(b, &base) != nil || base.ThreadID == "" {
			return fail(executor.ErrRuntimeStartFailed, "The task's copy of the regular Codex conversation cannot be read.")
		}
		id, err := cp.ForkThread(ctx, base.ThreadID, base.LastTurnID, opts)
		if err != nil {
			return cd.startFailure(p, err)
		}
		cp.threadID, how = id, "forked"
	default:
		id, err := cp.StartThread(ctx, opts)
		if err != nil {
			return cd.startFailure(p, err)
		}
		cp.threadID = id
	}
	p.log.Info("Codex opened the thread", "threadId", cp.threadID, "how", how, "model", cp.model, "serviceTier", cp.ServiceTier(), "chosenServiceTier", value(cp.tier))
	return nil
}

func (codexDriver) startFailure(p *proc, err error) error {
	cp := codexOf(p)
	if errors.Is(err, runturn.ErrExited) {
		return fail(executor.ErrRuntimeStartFailed, "Codex %s exited while starting. %s", cp.version, strings.TrimSpace(cp.Stderr()))
	}
	return fail(executor.ErrRuntimeStartFailed, "Codex %s did not start: %v", cp.version, err)
}

func (codexDriver) beforeTurn(context.Context, *proc, agentconfig.Snapshot) error { return nil }

// savedSession is the thread once a turn of it has started (Codex saves a thread only then), during that turn too; the
// first time, the thread is noted for archiving when the Agent is deleted.
func (cd codexDriver) savedSession(p *proc) string {
	cp := codexOf(p)
	if cp == nil || cp.threadID == "" || (!cp.resumed && !cp.ThreadSaved()) {
		return ""
	}
	if !cp.noted.Swap(true) {
		cd.e.noteCodexThread(p.dirs, cp.threadID, p.log)
	}
	return cp.threadID
}

// afterTurn records the thread once a turn of it has started (Codex saves a thread only then) and words a missing or
// revoked login.
func (cd codexDriver) afterTurn(p *proc, tr runturn.Result) runturn.Result {
	cp := codexOf(p)
	if cp == nil {
		return tr
	}
	if id := cd.savedSession(p); id != "" {
		p.sessMu.Lock()
		p.sessionFile = id
		p.sessMu.Unlock()
	}
	if tr.ErrorCode == executor.ErrRuntimeLoginRequired {
		tr.ErrorMessage = "Codex on this computer is not logged in, or its login was revoked. Run codex login on this computer and try again."
	}
	return tr
}

func (codexDriver) exited() (string, string) {
	return executor.ErrRuntimeExited, "The Codex process exited."
}

func (codexDriver) crashMessage(p *proc, stderrTail string) string {
	version := ""
	if cp := codexOf(p); cp != nil {
		version = cp.version
	}
	return strings.TrimSpace("Codex " + version + " process exited unexpectedly. " + stderrTail)
}

// compact compacts the thread's context (/compact). Codex takes no instructions for it and reports no token counts; a
// compaction turn in which Codex did not say it compacted fails (Client.Compact). A stop asked for here is told apart
// by the run (Compact reports it as interrupted).
func (codexDriver) compact(ctx context.Context, p *proc, _ string) (executor.CompactionResult, error) {
	cp := codexOf(p)
	if err := cp.settings(ctx); err != nil {
		return executor.CompactionResult{}, err
	}
	r, err := cp.Compact(ctx, cp.threadID)
	if err != nil {
		return executor.CompactionResult{}, err
	}
	if r.Outcome == runturn.OutcomeCompleted {
		return executor.CompactionResult{NoCounts: true}, nil
	}
	if r.ErrorCode == executor.ErrRuntimeExited {
		return executor.CompactionResult{}, runturn.ErrExited
	}
	return executor.CompactionResult{}, fail(r.ErrorCode, "%s", r.ErrorMessage)
}

// codexBaseline is what a task instance starts from: the regular thread and its latest turn when the task started.
// The instance forks it on its first start, so turns the regular conversation has after that are not copied.
type codexBaseline struct {
	ThreadID   string `json:"threadId"`
	LastTurnID string `json:"lastTurnId,omitempty"`
}

// forkBaseline records the regular thread and its latest turn for a task fork, asking a short-lived app-server.
func (cd codexDriver) forkBaseline(ctx context.Context, _ uuid.UUID, threadID string, _ int64) ([]byte, error) {
	var last string
	err := cd.e.withCodexApp(ctx, func(c *codexapp.Client) error {
		var err error
		last, err = c.LastTurnID(ctx, threadID)
		return err
	})
	if codexapp.IsThreadNotFound(err) {
		return nil, errors.New("the regular Codex conversation no longer exists")
	}
	if err != nil {
		return nil, fmt.Errorf("could not read the regular Codex conversation: %w", err)
	}
	return json.Marshal(codexBaseline{ThreadID: threadID, LastTurnID: last})
}

// keepsSessions: Codex keeps its threads in its own store; a retired task instance's thread is archived there by purge.
func (codexDriver) keepsSessions() bool { return true }

// codexThreadsFile lists the threads Codex keeps for this Agent (or task instance), so deleting it can archive them.
func codexThreadsFile(d agentDirs) string { return filepath.Join(d.root, "codex-threads.json") }

// noteCodexThread adds a thread to the Agent's list; failures are only logged (the thread is then not archived).
func (e *Executor) noteCodexThread(d agentDirs, threadID string, log interface{ Warn(string, ...any) }) {
	var threads []string
	if b, err := os.ReadFile(codexThreadsFile(d)); err == nil {
		_ = json.Unmarshal(b, &threads)
	}
	if slices.Contains(threads, threadID) {
		return
	}
	b, _ := json.Marshal(append(threads, threadID))
	if err := os.WriteFile(codexThreadsFile(d), b, 0o600); err != nil {
		log.Warn("failed to note the Codex thread for archiving later", "err", err)
	}
}

// purge archives the Codex threads of a deleted Agent or retired task instance (moved to Codex's archived threads, so
// the user can still restore them), using a short-lived app-server. Threads Codex no longer has are skipped; any
// other failure is only logged.
func (cd codexDriver) purge(ctx context.Context, agentID uuid.UUID) {
	e := cd.e
	if e.log == nil {
		return
	}
	d := e.dirs(agentID)
	b, err := os.ReadFile(codexThreadsFile(d))
	if err != nil {
		return
	}
	var threads []string
	if json.Unmarshal(b, &threads) != nil || len(threads) == 0 {
		return
	}
	log := e.log.With("agentId", agentID)
	err = e.withCodexApp(ctx, func(c *codexapp.Client) error {
		for _, id := range threads {
			if err := c.Archive(ctx, id); err != nil && !codexapp.IsThreadNotFound(err) {
				return err
			}
		}
		return nil
	})
	if err != nil {
		log.Warn("failed to archive the Agent's Codex threads", "err", err)
		return
	}
	_ = os.Remove(codexThreadsFile(d))
}

// withCodexApp runs fn against a short-lived app-server started outside any Agent (in the server's temporary
// directory, with the helper environment).
func (e *Executor) withCodexApp(ctx context.Context, fn func(*codexapp.Client) error) error {
	bin, err := e.codexBinary(ctx)
	if err != nil {
		return err
	}
	if _, err := e.codexVersion(ctx, bin); err != nil {
		return err
	}
	ctx, cancel := context.WithTimeout(ctx, time.Minute)
	defer cancel()
	cmd := exec.Command(bin, "app-server")
	cmd.Env = e.CodexHelperEnv(ctx)
	cmd.Dir = os.TempDir()
	procgroup.Configure(cmd)
	c, err := codexapp.Start(cmd, codexapp.Options{Kill: procgroup.Kill})
	if err != nil {
		return err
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
	if _, err := c.Initialize(ctx, codexClientName, "1"); err != nil {
		return err
	}
	return fn(c)
}

// CodexModelList is what the codex on this computer lists for its login.
type CodexModelList struct {
	Models []modelcatalog.CodexModel
	// Cached means Codex could not refresh its list online and answered without it, from its cache or the list built
	// into its binary (when another Codex version wrote the cache last), either of which may be out of date;
	// LoginRejected means that refresh was rejected because the login is no longer valid (HTTP 401, as for a revoked
	// login). The protocol does not say either: both are read from Codex's log, whose line codex 0.167.0 writes as
	// "failed to refresh available models: unexpected status 401 Unauthorized ...".
	Cached, LoginRejected bool
}

// CodexModels returns the models the codex on this computer lists for its login, for the model catalog.
func (e *Executor) CodexModels(ctx context.Context) (CodexModelList, error) {
	var models []codexapp.Model
	var client *codexapp.Client
	tier := ""
	err := e.withCodexApp(ctx, func(c *codexapp.Client) error {
		client = c
		var err error
		if models, err = c.ListModels(ctx); err != nil {
			return err
		}
		if tier, err = c.ConfigServiceTier(ctx, ""); err != nil && e.log != nil {
			e.log.Warn("could not read the service tier in the person's Codex settings; Standard is shown as the speed when none is chosen", "err", err)
		}
		return nil
	})
	if err != nil {
		return CodexModelList{}, err
	}
	out := CodexModelList{Models: make([]modelcatalog.CodexModel, 0, len(models))}
	for _, m := range models {
		out.Models = append(out.Models, modelcatalog.CodexModel{ID: m.ID, Name: m.DisplayName, Efforts: m.Efforts, DefaultEffort: m.DefaultEffort,
			Images: slices.Contains(m.InputModalities, "image"), Hidden: m.Hidden, ServiceTiers: catalogTiers(m.ServiceTiers), DefaultServiceTier: tier})
	}
	// The app-server has exited by now, so its whole log has been read.
	for line := range strings.Lines(client.Stderr()) {
		if strings.Contains(line, "failed to refresh available models") {
			out.Cached = true
			out.LoginRejected = out.LoginRejected || strings.Contains(line, "401")
		}
	}
	return out, nil
}

func catalogTiers(tiers []codexapp.ServiceTier) []modelcatalog.ServiceTier {
	var out []modelcatalog.ServiceTier
	for _, t := range tiers {
		out = append(out, modelcatalog.ServiceTier(t))
	}
	return out
}

// OwnTurnStopped notes a turn Codex started by itself while no reply ran (a goal it went on with), which the client
// stopped, pausing the goal.
func (o codexObserver) OwnTurnStopped(threadID, turnID string) {
	o.p.log.Warn("Codex started a turn by itself with no reply running; it was stopped and the goal paused", "threadId", threadID, "turnId", turnID)
}

// ServiceTierChanged logs the service tier Codex now runs the thread at, as Codex says it.
func (o codexObserver) ServiceTierChanged(threadID, from, to string) {
	o.p.log.Info("Codex changed the service tier of the thread", "threadId", threadID, "serviceTier", to, "from", from)
}

// codexObserver passes usage per model call and rate limits to the executor's observer.
type codexObserver struct {
	e *Executor
	p *proc
}

func (o codexObserver) runID(inTurn bool) *uuid.UUID {
	if !inTurn {
		return nil
	}
	return o.p.curRun.Load()
}

// Usage records one model call, under the model the process runs its turns on: Codex's input count includes the
// cached part, which is recorded as cache reads.
func (o codexObserver) Usage(u codexapp.Usage, inTurn bool) {
	reasoning := u.Reasoning
	model := o.p.choice.Load().model
	o.e.obs.Usage(o.p.agentID, o.runID(inTurn), executor.Usage{Kind: "assistant", Provider: agentruntime.CodexProvider, Model: model, ResponseModel: model,
		Input: max(u.Input-u.CachedInput, 0), Output: u.Output, CacheRead: u.CachedInput, Reasoning: &reasoning}.WithCalls(1))
}

// Compaction records a compaction Codex reported (its contextCompaction item).
func (o codexObserver) Compaction(c runturn.Compaction, inTurn bool) { o.e.compaction(o.p, c, inTurn) }

func (o codexObserver) RateLimit(info map[string]any, inTurn bool) {
	o.e.event(o.p.agentID, o.runID(inTurn), store.EventModelRateLimit, map[string]any{"info": info})
}

// CommandBackgrounded lists a command still running when its turn completed (Codex gives no follow-up turn for it).
func (o codexObserver) CommandBackgrounded(c codexapp.Command) {
	label := c.Command
	if label == "" {
		label = c.ItemID
	}
	o.e.bgStarted(o.p, executor.BackgroundTask{ID: c.ItemID, Kind: executor.BackgroundCommand, Label: label, ToolCallID: c.ItemID})
}

// CommandEnded records its end: completed with exit code 0, failed otherwise; stopped, with no exit code, when a stop
// was asked for.
func (o codexObserver) CommandEnded(c codexapp.Command, status string, exitCode *int64, output *string) {
	end := executor.BackgroundEnd{Status: executor.BackgroundCompleted, ExitCode: exitCode, Output: output}
	if status == "failed" || status == "declined" || exitCode != nil && *exitCode != 0 {
		end.Status = executor.BackgroundFailed
	}
	if reason := o.p.bgStopReason(c.ItemID); reason != "" {
		// Codex reports a terminated command with exit code -1, which says nothing about the command.
		end.Status, end.StopReason, end.ExitCode = executor.BackgroundStopped, reason, nil
	}
	o.e.bgEnded(o.p, c.ItemID, end)
}

// noFollowUp: Codex does not reply by itself after a command running in the background ended.
func (codexDriver) noFollowUp() {}

// stopBackground terminates each command (thread/backgroundTerminals/terminate). A command the app-server does not
// terminate (it no longer runs it) is gone, as stopped.
func (codexDriver) stopBackground(ctx context.Context, p *proc, ids []string) (map[string]string, error) {
	cp := codexOf(p)
	if cp == nil {
		return nil, nil
	}
	gone := map[string]string{}
	var errs []error
	for _, id := range ids {
		if ok, err := cp.TerminateCommand(ctx, id); err != nil {
			errs = append(errs, err)
		} else if !ok {
			gone[id] = executor.BackgroundStopped
		}
	}
	return gone, errors.Join(errs...)
}

// codexTextConfig are the -c overrides of a Codex text run: no plugins, apps or connectors and no hooks, besides not
// reading the user's config.toml at all (--ignore-user-config; the login is still found through CODEX_HOME).
var codexTextConfig = []string{"features.plugins=false", "features.apps=false", "features.connectors=false",
	"features.hooks=false", "features.codex_hooks=false"}

// writeText runs codex exec once in dir with this computer's login: ephemeral (nothing in Codex's history), outside a
// repository, in the read-only sandbox, without the user's config.toml (and so without their MCP servers, hooks and
// plugins), the chosen model and effort, everything on stdin. A command, file change or MCP tool it starts ends the
// run at once, as a failure.
func (cd codexDriver) writeText(ctx context.Context, dir, scratch string, req executor.TextRequest) (string, error) {
	e := cd.e
	bin, err := e.codexBinary(ctx)
	if err != nil {
		return "", textUnavailable("Codex was not found on this computer: codex is not on the login shell's PATH. Install Codex and log in first.")
	}
	if e.codexHome() == "" {
		return "", textUnavailable("Could not read the server user's home directory (Codex needs this computer's login).")
	}
	if _, err := e.codexVersion(ctx, bin); err != nil {
		var f *failure
		if errors.As(err, &f) {
			return "", textUnavailable("%s", f.msg)
		}
		return "", textUnavailable("%v", err)
	}
	outFile := filepath.Join(scratch, "last-message.txt")
	args := []string{"exec", "--ephemeral", "--skip-git-repo-check", "--ignore-user-config", "--sandbox", "read-only", "--model", req.Model}
	if req.ThinkingLevel != nil && *req.ThinkingLevel != "off" {
		args = append(args, "-c", `model_reasoning_effort="`+*req.ThinkingLevel+`"`)
	}
	for _, c := range codexTextConfig {
		args = append(args, "-c", c)
	}
	args = append(args, "--json", "--color", "never", "--output-last-message", outFile, "-")
	cmd := exec.Command(bin, args...)
	cmd.Env = e.CodexHelperEnv(ctx)
	cmd.Dir = dir
	var tool, failed, last string
	res, err := oneShot(ctx, cmd, textPrompt(req), func(line []byte) bool {
		var ev struct {
			Type    string `json:"type"`
			Message string `json:"message"`
			Error   struct {
				Message string `json:"message"`
			} `json:"error"`
			Item struct {
				Type string `json:"type"`
				Text string `json:"text"`
			} `json:"item"`
		}
		if json.Unmarshal(line, &ev) != nil {
			return true
		}
		switch ev.Type {
		case "item.started", "item.updated", "item.completed":
			switch ev.Item.Type {
			case "command_execution", "file_change", "mcp_tool_call":
				tool = ev.Item.Type
				return false
			case "agent_message":
				if ev.Type == "item.completed" {
					last = ev.Item.Text
				}
			}
		case "turn.failed":
			failed = ev.Error.Message
		case "error":
			failed = ev.Message
		}
		return true
	})
	if err != nil {
		return "", textFailed("Could not start Codex: %v", err)
	}
	if ctx.Err() != nil {
		return "", ctx.Err()
	}
	if tool != "" {
		return "", textFailed("Codex tried to run a command or use a tool while writing (%s), so it was stopped. Try again, or choose another writer.", tool)
	}
	if failed != "" || res.exit != nil {
		reason := failed
		if reason == "" {
			reason = lastLines(res.stderr, 3)
		}
		if reason == "" {
			reason = res.exit.Error()
		}
		return "", textFailed("Codex could not write it: %s", reason)
	}
	if b, err := os.ReadFile(outFile); err == nil && len(b) > 0 {
		return string(b), nil
	}
	return last, nil
}

// commands lists Codex's own commands Loop Now runs through the app-server (codexBuiltins), then its Skills for the
// Agent's folder (skills/list), taken as $<name>; the ones in the Agent's own Skill directory are the Skills the platform
// gives it.
func (codexDriver) commands(ctx context.Context, p *proc) ([]executor.RuntimeCommand, error) {
	cp := codexOf(p)
	if cp == nil {
		return nil, errors.New("not a Codex process")
	}
	skills, err := cp.Skills(ctx, p.cwd)
	if err != nil {
		return nil, err
	}
	out := codexBuiltins(!codexGoalsOff(ctx, cp))
	own := filepath.Clean(p.dirs.codexSkills) + string(filepath.Separator)
	for _, sk := range skills {
		cmd := executor.RuntimeCommand{Name: sk.Name, Skill: true, Dollar: true, Path: sk.Path}
		if sk.Description != "" {
			d := sk.Description
			cmd.Description = &d
		}
		switch {
		case strings.HasPrefix(filepath.Clean(sk.Path), own):
			cmd.Origin = originLoopNow
		case sk.PluginID != "":
			cmd.Origin = originPlugin
		case sk.Scope == "user":
			cmd.Origin = originUser
		case sk.Scope == "repo":
			cmd.Origin = originProject
		case sk.Scope == "system" || sk.Scope == "admin":
			cmd.Origin = originBuiltin
		}
		out = append(out, cmd)
	}
	return out, nil
}
