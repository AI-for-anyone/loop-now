package local

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"strings"

	"github.com/google/uuid"

	authhelper "loop-now/auth-helper"

	"loop-now/internal/procgroup"
	"loop-now/internal/server/acpcli"
	"loop-now/internal/server/agentconfig"
	"loop-now/internal/server/agentruntime"
	"loop-now/internal/server/executor"
	"loop-now/internal/server/executor/local/pirpc"
	"loop-now/internal/server/executor/local/runturn"
	"loop-now/internal/server/picli"
)

// piDriver is the Pi runtime: the pi installed on the person's computer, found on the login shell's PATH, as a
// long-running process in RPC mode. Pi uses its own login, models and settings (its agent directory, ~/.pi/agent by
// default); the platform writes no model credentials and keeps the Agent's sessions in its own folder (--session-dir).
type piDriver struct {
	fileSessions
	e *Executor
}

func (piDriver) name() string { return runtimeName(agentruntime.Pi) }

func (piDriver) runtime() string { return agentruntime.Pi }

func (piDriver) identity(agentconfig.Snapshot) string { return "" }

// piClient is the Pi RPC client of a Pi process.
func piClient(p *proc) *pirpc.Client {
	c, _ := p.rt.(*pirpc.Client)
	return c
}

// piMinVersion is the oldest Pi the platform supports.
func piMinVersion() string {
	rt, _ := agentruntime.ByID(agentruntime.Pi)
	return rt.MinVersion
}

// piMCPFile is the mcp.json of plugin MCP servers that versions before 2026-11-28 wrote into the Agent's Pi
// directory; piOwnDir is that directory, where versions before Pi was installed separately also wrote the Agent's model
// credentials (auth.json) and models.json. Both are removed when found.
func piMCPFile(d agentDirs) string { return filepath.Join(d.pi, "mcp.json") }

// syncAssets rebuilds the Agent's Skill copies and loopctl in its skills directory (passed with --skill at start), and
// removes the Pi directory older versions kept for the Agent.
func (pd piDriver) syncAssets(ctx context.Context, snap agentconfig.Snapshot, d agentDirs) ([]string, error) {
	dirs, err := pd.e.syncSkills(ctx, snap, d.skills)
	if err != nil {
		return nil, err
	}
	return dirs, os.RemoveAll(d.pi)
}

func (piDriver) clearAssets(d agentDirs) error {
	if err := os.RemoveAll(d.skills); err != nil {
		return err
	}
	return os.RemoveAll(d.pi)
}

func errPiNotFound() error {
	return fail(executor.ErrRuntimeUnavailable, "Pi was not found on this computer: pi is not on the login shell's PATH. Install Pi on this computer and log in first.")
}

// notReady says why Pi cannot run now: not found, too old, or its last model list was empty (no provider logged in).
func (pd piDriver) notReady(ctx context.Context) error {
	found, err := pd.e.piBinary(ctx)
	if err != nil {
		return errPiNotFound()
	}
	if _, err := pd.e.piVersion(ctx, found); err != nil {
		return err
	}
	if pd.e.PiLoginState() == acpcli.LoggedOut {
		return fail(executor.ErrRuntimeLoginRequired, "Pi on this computer is not logged in to any model provider. Run pi auth login <provider> on this computer (for example pi auth login anthropic) and try again.")
	}
	return nil
}

// start finds pi, checks its version and starts it in RPC mode in the Agent's working folder (workDir), with Pi's own
// agent directory.
func (pd piDriver) start(ctx context.Context, spec startSpec) (started, error) {
	e, snap, d := pd.e, spec.snap, spec.d
	found, err := e.piBinary(ctx)
	if err != nil {
		return started{}, errPiNotFound()
	}
	agentDir := e.piAgentDir()
	if agentDir == "" {
		return started{}, fail(executor.ErrInternal, "Could not read the server user's home directory (Pi needs this computer's login).")
	}
	version, err := e.piVersion(ctx, found)
	if err != nil {
		return started{}, err
	}
	// Pi works in the Agent's own folder, the folder the person picked, or the task's worktree for a step of a task that
	// has one (workDir). It resumes a session in the folder the session was started in, whatever folder it is started
	// in (Pi 1.7.0), and refuses one whose folder is gone: a conversation started elsewhere (before the working folder
	// changed, or in another branch's worktree) is forked into this folder instead, and the fork is the session from
	// then on.
	if err := checkWorkDir(snap, d); err != nil {
		return started{}, err
	}
	cwd := workDir(snap, d)
	resume, fork := spec.sessionFile, snap.ForkSessionFile
	if resume != "" && !piSessionIn(resume, cwd) {
		e.snapshotLog(snap).Info("Pi session started in another folder; forking it into the working folder", "session", resume, "cwd", cwd)
		resume, fork = "", resume
	}
	// In the modes other than Full access Loop Now's permission gate asks before Pi acts, with or without the person's
	// own configuration (whose extensions load after it).
	gate, err := e.piPermissionGate(permissionMode(snap))
	if err != nil {
		return started{}, err
	}
	args := append(piArgs(d, snap, spec.prep.skillDirs, resume, fork, localConfig(snap)), gate.args...)
	env := append(piEnv(spec.env, agentDir, found.Dir), gate.env...)
	if snap.ServiceTier != nil {
		resolved, tierErr := agentconfig.ResolveServiceTier(snap.Provider, snap.ServiceTier)
		if tierErr != nil || resolved == nil || !authhelper.ValidateServiceTierEntry(e.o.CodexServiceTierExtension) {
			return started{}, fail(executor.ErrPiStartFailed, "The Codex speed setting or its built-in extension is not available.")
		}
		args = append(args, "-e", e.o.CodexServiceTierExtension)
		env = append(env, "LOOP_NOW_CODEX_SERVICE_TIER="+*resolved)
	}
	// Loop Now's browser tools come as an extension of Loop Now's own, which Pi loads whatever else it loads (see
	// piBrowserEnv).
	if command := e.browserCommand(snap); command != "" {
		if !authhelper.ValidatePiBrowserEntry(e.o.PiBrowserExtension) {
			return started{}, fail(executor.ErrPiStartFailed, "Loop Now's browser tools for Pi are not available in this installation.")
		}
		args = append(args, "-e", e.o.PiBrowserExtension)
		env = append(env, piBrowserEnv(command)...)
	}
	cmd := exec.Command(found.Path, args...)
	cmd.Env = env
	cmd.Dir = cwd
	procgroup.Configure(cmd)
	if err := ctx.Err(); err != nil {
		return started{}, err
	}
	client, err := pirpc.Start(cmd)
	if err != nil {
		return started{}, fail(executor.ErrPiStartFailed, "Could not start Pi %s: %v", version, err)
	}
	if err := procgroup.Started(cmd); err != nil {
		e.snapshotLog(snap).Warn("Pi process is not under group management; stopping can only end the process itself", "pid", client.Pid(), "err", err)
	}
	client.SetPermissionMarker(gate.marker)
	return started{rt: client, binary: found.Path, version: version}, nil
}

// locate finds pi as start does.
func (pd piDriver) locate(ctx context.Context) (string, error) {
	found, err := pd.e.piBinary(ctx)
	return found.Path, err
}

// piSessionHeaderLimit bounds how much of a session file is read to find its header line.
const piSessionHeaderLimit = 1 << 20

// piSessionIn reports whether the Pi session file was started in the folder dir (the cwd of its header line, compared
// after resolving symlinks). A header that cannot be read says nothing, so the session is resumed as it is.
func piSessionIn(file, dir string) bool {
	f, err := os.Open(file)
	if err != nil {
		return true
	}
	defer f.Close()
	line, err := bufio.NewReader(io.LimitReader(f, piSessionHeaderLimit)).ReadBytes('\n')
	if err != nil && !errors.Is(err, io.EOF) {
		return true
	}
	var header struct {
		Type string `json:"type"`
		Cwd  string `json:"cwd"`
	}
	if json.Unmarshal(bytes.TrimSpace(line), &header) != nil || header.Type != "session" || header.Cwd == "" {
		return true
	}
	if filepath.Clean(header.Cwd) == filepath.Clean(dir) {
		return true
	}
	was, err := filepath.EvalSymlinks(header.Cwd)
	if err != nil {
		return false // the folder is gone: Pi would refuse the session
	}
	now, err := filepath.EvalSymlinks(dir)
	return err == nil && was == now
}

// piEnv is the environment given to pi: the platform's common environment plus PI_CODING_AGENT_DIR pointing at Pi's own
// agent directory (its login, models and settings), and the directory pi was found in at the end of PATH when it is not
// on it already (a pi installed with npm starts with `#!/usr/bin/env node`, and its node is usually next to it).
func piEnv(env []string, agentDir, foundIn string) []string {
	out := make([]string, 0, len(env)+1)
	for _, kv := range env {
		k, v, _ := strings.Cut(kv, "=")
		switch k {
		case "PI_CODING_AGENT_DIR", "PI_OFFLINE", "LOOP_NOW_PERMISSION_MODE", "LOOP_NOW_PERMISSION_NONCE", "LOOP_NOW_BROWSER_MCP", "LOOP_NOW_BROWSER_TOOLS":
			continue
		case "PATH":
			kv = "PATH=" + strings.Join(picli.PathWith(filepath.SplitList(v), foundIn), string(os.PathListSeparator))
		}
		out = append(out, kv)
	}
	return append(out, "PI_CODING_AGENT_DIR="+agentDir)
}

// attach hooks up the usage and event observers, and, in the modes other than Full access, who answers the permission
// gate.
func (pd piDriver) attach(p *proc) {
	c := piClient(p)
	c.SetObserver(piObserver{e: pd.e, p: p})
	if p.mode != executor.ModeFull {
		c.SetPermissions(pd.piPermissions(p))
	}
}

// ready reads Pi's state (the session file).
func (pd piDriver) ready(ctx context.Context, p *proc, _ startSpec) error {
	e := pd.e
	stateCtx, cancel := context.WithTimeout(ctx, e.o.StartTimeout)
	st, err := piClient(p).GetState(stateCtx)
	cancel()
	if err != nil {
		return fail(executor.ErrPiStartFailed, "Pi started but did not become ready: %v %s", err, tail(p.rt.Stderr(), e.o.StderrTailBytes))
	}
	p.sessionFile = st.SessionFile
	return nil
}

// canSwitch: Pi switches the model of a live session (set_model) and takes the thinking level before every turn; the
// service tier is the setting of an extension given at start, so a change of it restarts the process.
func (piDriver) canSwitch(from *modelChoice, snap agentconfig.Snapshot) bool {
	return sameValue(from.tier, snap.ServiceTier)
}

// switchModel switches Pi to the model of the same provider; the thinking level follows in beforeTurn.
func (piDriver) switchModel(ctx context.Context, p *proc, from *modelChoice, snap agentconfig.Snapshot) error {
	if from.model == snap.ModelID {
		return nil
	}
	return piClient(p).SetModel(ctx, snap.Provider, snap.ModelID)
}

// beforeTurn applies this turn's thinking level.
func (pd piDriver) beforeTurn(ctx context.Context, p *proc, snap agentconfig.Snapshot) error {
	if snap.ThinkingLevel == nil {
		return nil
	}
	thinkingCtx, cancel := context.WithTimeout(ctx, pd.e.o.StartTimeout)
	err := piClient(p).SetThinkingLevel(thinkingCtx, *snap.ThinkingLevel)
	cancel()
	if err != nil {
		return fail(executor.ErrPiError, "Could not apply the thinking level for this turn.")
	}
	return nil
}

// savedSession: Pi reports its session file when the process is ready (see ready); recordSession waits until it is on
// disk.
func (piDriver) savedSession(*proc) string { return "" }

func (piDriver) afterTurn(_ *proc, tr runturn.Result) runturn.Result { return tr }

func (piDriver) exited() (string, string) { return executor.ErrPiExited, "The Pi process exited." }

func (piDriver) crashMessage(_ *proc, stderrTail string) string {
	return "The Pi process exited unexpectedly. " + stderrTail
}

// compact runs Pi's manual compaction on the current session.
func (piDriver) compact(ctx context.Context, p *proc, instructions string) (executor.CompactionResult, error) {
	result, err := piClient(p).Compact(ctx, instructions)
	if errors.Is(err, runturn.ErrExited) {
		return executor.CompactionResult{}, err
	}
	if err != nil {
		return executor.CompactionResult{}, fail(executor.ErrPiError, "%s", err.Error())
	}
	return executor.CompactionResult{TokensBefore: result.TokensBefore, EstimatedTokensAfter: result.EstimatedTokensAfter, Skipped: result.Skipped}, nil
}

// piSkillSource is the source Pi gives a Skill command (skill:<name>).
const piSkillSource = "skill"

// commands reads the command list of the Pi that just started (RPC get_commands): its Skill commands are the Skills
// the platform gives the Agent.
func (piDriver) commands(ctx context.Context, p *proc) ([]executor.RuntimeCommand, error) {
	data, err := piClient(p).Call(ctx, "get_commands", nil)
	if err != nil {
		return nil, err
	}
	var raw struct {
		Commands []struct {
			Name        string  `json:"name"`
			Description *string `json:"description"`
			Source      string  `json:"source"`
			SourceInfo  struct {
				Path string `json:"path"`
			} `json:"sourceInfo"`
		} `json:"commands"`
	}
	if err := json.Unmarshal(data, &raw); err != nil {
		return nil, fmt.Errorf("parse the command list: %w", err)
	}
	out := []executor.RuntimeCommand{}
	for _, c := range raw.Commands {
		cmd := executor.RuntimeCommand{Name: c.Name, Description: c.Description, Source: c.Source, Path: c.SourceInfo.Path}
		if c.Source == piSkillSource {
			cmd.Skill, cmd.Origin = true, originLoopNow
		}
		out = append(out, cmd)
	}
	return out, nil
}

// forkBaseline reads the regular Pi session for a task fork: a plain file inside the Agent's sessions directory
// (through os.Root, not following symlinks out of it), at most maxBytes, whose lines are all complete JSON and whose
// first line is the session header.
func (pd piDriver) forkBaseline(_ context.Context, agentID uuid.UUID, source string, maxBytes int64) ([]byte, error) {
	rootPath := pd.e.dirs(agentID).sessions
	rel, err := filepath.Rel(rootPath, source)
	if err != nil || rel == ".." || strings.HasPrefix(rel, ".."+string(filepath.Separator)) || filepath.IsAbs(rel) {
		return nil, errors.New("the regular session is not in the Agent's session directory")
	}
	root, err := os.OpenRoot(rootPath)
	if err != nil {
		return nil, errors.New("the regular session directory cannot be read")
	}
	defer root.Close()
	info, err := root.Lstat(rel)
	if err != nil || !info.Mode().IsRegular() {
		return nil, errors.New("the regular session must be a plain file")
	}
	f, err := root.Open(rel)
	if err != nil {
		return nil, errors.New("the regular session cannot be read")
	}
	defer f.Close()
	data, err := io.ReadAll(io.LimitReader(f, maxBytes+1))
	if err != nil || int64(len(data)) > maxBytes {
		return nil, errors.New("the regular session exceeds the size limit or cannot be read")
	}
	lines := bytes.Split(bytes.TrimSpace(data), []byte{'\n'})
	if len(bytes.TrimSpace(data)) == 0 {
		return nil, errors.New("the regular session has no valid records")
	}
	for i, line := range lines {
		if len(bytes.TrimSpace(line)) == 0 {
			continue
		}
		var entry map[string]any
		if json.Unmarshal(line, &entry) != nil {
			return nil, errors.New("the regular session contains incomplete records")
		}
		if i == 0 && entry["type"] != "session" {
			return nil, errors.New("the regular session header is invalid")
		}
	}
	return data, nil
}

// piObserver passes the usage and events Pi reports to the executor's observer: those during a turn are tied to the
// current run, the rest only to the Agent.
type piObserver struct {
	e *Executor
	p *proc
}

func (o piObserver) runID(inTurn bool) *uuid.UUID {
	if !inTurn {
		return nil
	}
	return o.p.curRun.Load()
}

func (o piObserver) Usage(u pirpc.Usage, inTurn bool) {
	eu := executor.Usage{Kind: u.Kind, Provider: u.Provider, Model: u.Model, ResponseModel: u.ResponseModel, StopReason: u.StopReason,
		Input: u.Input, Output: u.Output, CacheRead: u.CacheRead, CacheWrite: u.CacheWrite, Reasoning: u.Reasoning, DurationMs: u.DurationMs}
	if u.Kind == pirpc.UsageCompaction && eu.Provider == "" {
		// Pi's automatic compaction uses the session's current model: the one the platform last chose for it.
		eu.Provider, eu.Model = o.p.provider, o.p.choice.Load().model
	}
	if eu.Provider == "" || eu.Model == "" {
		eu.Provider, eu.Model = "", ""
	}
	if eu.Kind == pirpc.UsageAssistant {
		eu = eu.WithCalls(1) // Pi reports each assistant message, one model call, by itself
	}
	o.e.obs.Usage(o.p.agentID, o.runID(inTurn), eu)
}

func (o piObserver) Notice(n runturn.Notice, inTurn bool) { o.e.notice(o.p, n, inTurn) }
