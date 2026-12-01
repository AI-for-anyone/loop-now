package local

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/google/uuid"

	authhelper "loop-now/auth-helper"

	"loop-now/internal/procgroup"
	"loop-now/internal/server/agentconfig"
	"loop-now/internal/server/agentruntime"
	"loop-now/internal/server/executor"
	"loop-now/internal/server/executor/local/pirpc"
	"loop-now/internal/server/executor/local/runturn"
	"loop-now/internal/server/modelauth"
	"loop-now/internal/server/preflight"
)

// piDriver is the bundled Pi runtime: a long-running process in RPC mode, with model credentials provided through the
// Agent's Pi directory (auth.json, models.json) and the auth refresh channel.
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

// piMCPFile is the mcp.json of plugin MCP servers that versions before 2026-11-28 wrote into the Agent's Pi
// directory; it is removed when found.
func piMCPFile(d agentDirs) string { return filepath.Join(d.pi, "mcp.json") }

// syncAssets rebuilds the Agent's Skill copies and loopctl in its skills directory (passed with --skill at start).
func (pd piDriver) syncAssets(ctx context.Context, snap agentconfig.Snapshot, d agentDirs) ([]string, error) {
	dirs, err := pd.e.syncSkills(ctx, snap, d.skills)
	if err != nil {
		return nil, err
	}
	return dirs, removeIfExists(piMCPFile(d))
}

func (piDriver) clearAssets(d agentDirs) error {
	if err := os.RemoveAll(d.skills); err != nil {
		return err
	}
	return removeIfExists(piMCPFile(d))
}

// modelCredentials writes Pi's model credentials into auth.json, then models.json.
func (pd piDriver) modelCredentials(snap agentconfig.Snapshot, d agentDirs, _ string) error {
	if err := seedModelAuth(snap, d); err != nil {
		return fail(executor.ErrCredentialUnavailable, "Could not write the model credential cache.")
	}
	if err := syncModelsJSON(snap, d); err != nil {
		return fail(executor.ErrCredentialUnavailable, "Could not write the model configuration cache.")
	}
	return nil
}

// refresh rewrites Pi's model credentials and the models.json cache.
func (piDriver) refresh(snap agentconfig.Snapshot, d agentDirs) error {
	if err := seedModelAuth(snap, d); err != nil {
		return fail(executor.ErrCredentialUnavailable, "Could not rebuild the model credential cache.")
	}
	if err := syncModelsJSON(snap, d); err != nil {
		return fail(executor.ErrCredentialUnavailable, "Could not rebuild the model configuration cache.")
	}
	return nil
}

// start builds Pi's arguments (built-in extensions and the auth refresh channel) and starts it in RPC mode.
func (pd piDriver) start(ctx context.Context, spec startSpec) (started, error) {
	e, snap, d := pd.e, spec.snap, spec.d
	env := spec.env
	args := piArgs(d, snap, spec.prep.skillDirs, spec.sessionFile)
	if snap.ServiceTier != nil {
		resolved, tierErr := agentconfig.ResolveServiceTier(snap.Provider, snap.ServiceTier)
		if tierErr != nil || resolved == nil || !authhelper.ValidateServiceTierEntry(e.o.CodexServiceTierExtension) {
			return started{}, fail(executor.ErrPiStartFailed, "The Codex speed setting or its built-in extension is not available.")
		}
		args = append(args, "-e", e.o.CodexServiceTierExtension)
		env = append(env, "LOOP_NOW_CODEX_SERVICE_TIER="+*resolved)
	}
	var bridge *modelauth.RuntimeBridge
	if snap.ModelCredential.Kind() == "oauth" {
		if snap.ModelBinding == nil || !modelauth.ValidateEntry(e.o.AuthExtension) {
			return started{}, fail(executor.ErrCredentialUnavailable, "The task authorization refresh channel is not configured.")
		}
		var err error
		bridge, err = modelauth.NewRuntimeBridge(*snap.ModelBinding, e.o.AuthResolver, e.o.AuthIPCTimeout)
		if err != nil {
			return started{}, fail(executor.ErrCredentialUnavailable, "The task authorization refresh channel is not available.")
		}
		args = append(args, "-e", e.o.AuthExtension)
		ipcTimeout := e.o.AuthIPCTimeout
		if ipcTimeout <= 0 {
			ipcTimeout = 30 * time.Second
		}
		env = append(slices.Clone(env), "LOOP_NOW_AUTH_REFRESH_TIMEOUT_MS="+strconv.FormatInt(max(int64(1), ipcTimeout.Milliseconds()), 10))
	}
	closeBridge := func() {
		if bridge != nil {
			bridge.Close()
		}
	}
	if snap.ModelCredential.NeedsLegacyAnthropic() {
		if snap.Provider != "anthropic" || !modelauth.ValidateEntry(e.o.LegacyAuthExtension) || !filepath.IsAbs(e.o.PiPackageRoot) || !filepath.IsAbs(e.o.PiAIDir) {
			closeBridge()
			return started{}, fail(executor.ErrCredentialUnavailable, "The legacy authentication adapter is not configured.")
		}
		args = append(args, "-e", e.o.LegacyAuthExtension)
		env = append(slices.Clone(env), "LOOP_NOW_PI_PACKAGE_ROOT="+e.o.PiPackageRoot, "LOOP_NOW_PI_AI_DIR="+e.o.PiAIDir)
	}
	cmd := preflight.PiCommand(e.o.NodeBin, e.o.PiBin, args...)
	if bridge != nil {
		cmd.ExtraFiles = bridge.ChildFiles()
	}
	cmd.Env = env
	// Pi works in the Agent's own folder, or in the task's worktree for a step of a task that has one (workDir); a
	// worktree lives under Loop Now's own data, so the entry files Pi loads from it and its parents are the
	// repository's.
	if err := checkWorkDir(snap, d); err != nil {
		closeBridge()
		return started{}, err
	}
	cmd.Dir = workDir(snap, d)
	procgroup.Configure(cmd)
	if err := ctx.Err(); err != nil {
		closeBridge()
		return started{}, err
	}
	client, err := pirpc.Start(cmd)
	if err != nil {
		closeBridge()
		return started{}, fail(executor.ErrPiStartFailed, "Could not start Pi: %v", err)
	}
	if err := procgroup.Started(cmd); err != nil {
		e.snapshotLog(snap).Warn("Pi process is not under group management; stopping can only end the process itself", "pid", client.Pid(), "err", err)
	}
	if bridge != nil {
		bridge.ChildStarted()
	}
	return started{rt: client, authBridge: bridge}, nil
}

// attach hooks up the usage and event observers.
func (pd piDriver) attach(p *proc) {
	piClient(p).SetObserver(piObserver{e: pd.e, p: p})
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
