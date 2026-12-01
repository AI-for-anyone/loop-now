package local

import (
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
	"sync/atomic"
	"time"

	"github.com/google/uuid"

	"loop-now/internal/procgroup"
	"loop-now/internal/server/agentconfig"
	"loop-now/internal/server/agentruntime"
	"loop-now/internal/server/claudecli"
	"loop-now/internal/server/executor"
	"loop-now/internal/server/executor/local/ccstream"
	"loop-now/internal/server/executor/local/runturn"
	"loop-now/internal/server/store"
)

// ClaudeCodeTools are the built-in tools an Agent on the Claude Code runtime may use (the --tools allowlist); the
// user's decisions are kept in this one place. Only basic tools that act on the Agent itself are included; anything
// that acts beyond the Agent is left out: sending messages to or listing the user's other local Claude sessions
// (SendMessage, ListAgents), pushing to the user's phone (PushNotification), creating cloud routines (RemoteTrigger),
// creating scheduled tasks or waking itself on a timer (CronCreate/Delete/List, ScheduleWakeup), waking the session
// asynchronously outside a platform turn (Monitor), multi-Agent orchestration (Workflow), switching worktrees, design
// sync and review reports. MCP tools are not limited by this allowlist.
var ClaudeCodeTools = []string{"Task", "TaskStop", "Bash", "Read", "Edit", "Write", "NotebookEdit", "Skill", "WebSearch", "ToolSearch"}

// ClaudeCodeHiddenSkills are Claude Code's bundled Skills that still show up after disableBundledSkills (measured on
// 2.1.322); they are set to off through skillOverrides and so hidden from the model. They are not managed by the
// platform, and some of them lead the model to change the user's settings under ~/.claude. An Agent's own Skill with
// the same name carries the plugin namespace (loop-now:<name>) and is not affected. Bundled Skills added by a claude
// upgrade are logged as a warning at startup (see checkClaudeSkills) and should then be added here.
var ClaudeCodeHiddenSkills = []string{"design", "doctor", "plugin-authoring"}

// claudePluginName is the plugin name the platform gives Claude Code: its Skills appear as loop-now:<name>.
const claudePluginName = "loop-now"

// claudeSettings is passed to Claude Code via --settings: it turns off Claude Code's own auto memory (an Agent's memory
// lives in the platform's context folders); it turns off the bundled Skills (disableBundledSkills, which does not
// affect plugin Skills) and hides the few that still show up after that. The only Skills an Agent sees are the ones the
// platform gives it.
var claudeSettings = func() string {
	overrides := map[string]string{}
	for _, name := range ClaudeCodeHiddenSkills {
		overrides[name] = "off"
	}
	b, _ := json.Marshal(map[string]any{"autoMemoryEnabled": false, "disableBundledSkills": true, "skillOverrides": overrides})
	return string(b)
}()

// claudeEfforts are the thinking levels that can be passed as --effort.
var claudeEfforts = map[string]bool{"low": true, "medium": true, "high": true, "xhigh": true, "max": true}

// claudeDriver is the Claude Code runtime installed on the user's machine: an unmodified claude found on the login
// shell's PATH, run with the real HOME (using the user's own local login; the platform neither reads nor stores its
// credentials), as a long-running process in stream-json mode.
type claudeDriver struct {
	fileSessions
	e *Executor
}

// claudeProcess is a Claude Code process: the stream-json client plus what the driver keeps about this process.
type claudeProcess struct {
	*ccstream.Client
	// binary and version are the real path and the version of the claude executable; sessionID is the session ID the
	// platform gave this process.
	binary, version, sessionID string
	// projects is where claude keeps session transcripts (read once at start).
	projects string
	// initChecked: the Skill list claude reported has been checked (once per process).
	initChecked atomic.Bool
}

// claudeOf is the Claude Code process of p; nil when p runs another runtime.
func claudeOf(p *proc) *claudeProcess {
	cp, _ := p.rt.(*claudeProcess)
	return cp
}

// claudeVersion is the claude version of p's process; empty when unknown.
func claudeVersion(p *proc) string {
	if cp := claudeOf(p); cp != nil {
		return cp.version
	}
	return ""
}

func (claudeDriver) name() string { return runtimeName(agentruntime.ClaudeCode) }

func (claudeDriver) runtime() string { return agentruntime.ClaudeCode }

// identity: the model and effort are given at startup (--model, --effort) and switched in place afterwards (see
// switchModel); nothing else of Claude Code's own needs a restart beyond what the executor compares.
func (claudeDriver) identity(agentconfig.Snapshot) string { return "" }

func claudeEffort(snap agentconfig.Snapshot) string { return claudeLevelEffort(snap.ThinkingLevel) }

// claudeLevelEffort is the --effort for a thinking level; empty (the model's default) for a level Claude Code has no
// effort for.
func claudeLevelEffort(level *string) string {
	if level != nil && claudeEfforts[*level] {
		return *level
	}
	return ""
}

// canSwitch: Claude Code switches the model and the effort of a live process; it has no service tier.
func (claudeDriver) canSwitch(from *modelChoice, snap agentconfig.Snapshot) bool {
	return sameValue(from.tier, snap.ServiceTier)
}

// switchModel switches the live process to the model (control request set_model) and the effort (apply_flag_settings
// with effortLevel; none goes back to the model's default), as the Agent SDK does (measured on claude 2.1.333: the next
// turn's init and assistant messages name the new model, get_settings reports the new effort). A claude that refuses
// either is restarted with them by the executor.
func (claudeDriver) switchModel(ctx context.Context, p *proc, from *modelChoice, snap agentconfig.Snapshot) error {
	cp := claudeOf(p)
	if cp == nil {
		return errors.New("not a Claude Code process")
	}
	if from.model != snap.ModelID {
		if err := cp.SetModel(ctx, snap.ModelID); err != nil {
			return err
		}
	}
	if effort := claudeEffort(snap); effort != claudeLevelEffort(from.thinking) {
		return cp.SetEffort(ctx, effort)
	}
	return nil
}

// refresh: Claude Code has no model cache file written by the platform.
func (claudeDriver) refresh(agentconfig.Snapshot, agentDirs) error { return nil }

// syncAssets rebuilds the plugin directory the platform gives Claude Code (--plugin-dir: loopctl and the Agent's Skill
// copies). Claude Code finds the Skills itself, so no directories are returned.
func (cd claudeDriver) syncAssets(ctx context.Context, snap agentconfig.Snapshot, d agentDirs) ([]string, error) {
	if err := cd.e.syncClaudePlugin(ctx, snap, d); err != nil {
		return nil, err
	}
	return nil, removeIfExists(d.claudeMCP)
}

func (claudeDriver) clearAssets(d agentDirs) error {
	if err := os.RemoveAll(d.claudePlugin); err != nil {
		return err
	}
	return removeIfExists(d.claudeMCP)
}

// modelCredentials: Claude Code uses its own local login; the platform writes no model credentials and no models.json.
func (claudeDriver) modelCredentials(agentconfig.Snapshot, agentDirs, string) error { return nil }

// purge archives and removes the session records Claude Code keeps under ~/.claude for this workspace (purgeClaude).
func (cd claudeDriver) purge(ctx context.Context, agentID uuid.UUID) { cd.e.purgeClaude(ctx, agentID) }

// forkBaseline reads the regular Claude Code session for a task fork: only the regular session's one
// <session ID>.jsonl, which must be exactly one level below claude's session record directory (through os.Root); it
// scans and reads nothing else under ~/.claude. At most maxBytes, and every line must be complete JSON.
func (cd claudeDriver) forkBaseline(ctx context.Context, _ uuid.UUID, source string, maxBytes int64) ([]byte, error) {
	projects := cd.e.ClaudeProjectsDir(ctx)
	if !claudecli.InProjects(projects, source) {
		return nil, errors.New("the regular session is not in the Claude Code session record directory")
	}
	rel, _ := filepath.Rel(projects, source)
	root, err := os.OpenRoot(projects)
	if err != nil {
		return nil, errors.New("the Claude Code session record directory cannot be read")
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
	if len(bytes.TrimSpace(data)) == 0 {
		return nil, errors.New("the regular session has no valid records")
	}
	for _, line := range bytes.Split(bytes.TrimSpace(data), []byte{'\n'}) {
		if len(bytes.TrimSpace(line)) == 0 {
			continue
		}
		if !json.Valid(line) {
			return nil, errors.New("the regular session contains incomplete records")
		}
	}
	return data, nil
}

// claudeBinary finds claude: tests and explicit configuration use Options.ClaudeBin; otherwise it is looked up on the
// PATH of the user's login shell (regardless of the “用本机的 CLI” ("Use local CLIs") switch).
func (e *Executor) claudeBinary(ctx context.Context) (string, error) {
	if e.o.ClaudeBin != "" {
		if info, err := os.Stat(e.o.ClaudeBin); err != nil || !info.Mode().IsRegular() {
			return "", claudecli.ErrNotFound
		}
		return e.o.ClaudeBin, nil
	}
	var dirs []string
	if e.o.UserPath != nil {
		dirs = e.o.UserPath(ctx)
	}
	return claudecli.Find(dirs)
}

// ClaudeProjectsDir returns the directory where the local Claude Code keeps session records (used when a task fork
// copies the baseline): projectsDirectory from claude auth status is authoritative; when claude is not found or cannot
// be asked, it is derived by the default rule. It is empty when the server user's home directory cannot be read.
func (e *Executor) ClaudeProjectsDir(ctx context.Context) string {
	home, err := e.o.RealHome()
	if err != nil || !filepath.IsAbs(home) {
		return ""
	}
	bin, err := e.claudeBinary(ctx)
	if err != nil {
		return claudecli.DefaultProjectsDir(home)
	}
	return e.claude.ProjectsDir(ctx, bin, e.claudeHelperEnv(ctx, home), home)
}

// purgeClaude cleans up the data Claude Code left for this workspace when an Agent is deleted or a task instance is
// retired (both via Release). It only acts when claude created a session record directory for it: it first copies the
// session records in that directory into the Agent's own sessions/claude (the platform's archive, kept just like Pi's
// session files), then runs claude purge <workspace> -y. The target can only be a workspace under the platform's work
// root that belongs to this Agent; any failing step is only logged.
func (e *Executor) purgeClaude(ctx context.Context, agentID uuid.UUID) {
	if e.o.RealHome == nil || e.claude == nil || e.log == nil {
		return // executor not built by New (for tests): no Claude Code
	}
	d := e.dirs(agentID)
	log := e.log.With("agentId", agentID)
	if !within(e.o.WorkRoot, d.workspace) {
		log.Error("workspace is not under the platform's work root; not cleaning up Claude Code's data", "workspace", d.workspace)
		return
	}
	home, err := e.o.RealHome()
	if err != nil || !filepath.IsAbs(home) {
		return
	}
	bin, err := e.claudeBinary(ctx)
	if err != nil {
		log.Info("claude not found; skipping cleanup of Claude Code's data")
		return
	}
	env := e.claudeHelperEnv(ctx, home)
	projects := e.claude.ProjectsDir(ctx, bin, env, home)
	found := false
	for _, name := range claudecli.ProjectDirNames(d.workspace) {
		projectDir := filepath.Join(projects, name)
		if info, err := os.Lstat(projectDir); err != nil || !info.IsDir() {
			continue
		}
		found = true
		if err := archiveClaudeTranscripts(projectDir, filepath.Join(d.sessions, "claude")); err != nil {
			log.Warn("failed to archive the Claude Code session transcript; not cleaning up its data", "err", err)
			return
		}
	}
	if !found {
		return // this workspace never used Claude Code
	}
	if err := e.purgeClaudeWorkspace(ctx, bin, env, agentID, d.workspace); err != nil {
		log.Warn("claude purge failed", "err", err)
	}
}

// PurgeClaudeWorktree runs claude purge <worktree> -y for a task's git worktree under the platform's work root
// (<WorkRoot>/worktrees/...), when Claude Code keeps anything for it; any other path is refused. The task's steps have
// been released and their sessions archived by then.
func (e *Executor) PurgeClaudeWorktree(ctx context.Context, worktree string) error {
	if e.o.RealHome == nil || e.claude == nil || e.log == nil {
		return nil // executor not built by New (for tests): no Claude Code
	}
	if !filepath.IsAbs(worktree) || !within(filepath.Join(e.o.WorkRoot, "worktrees"), worktree) || filepath.Clean(worktree) == filepath.Join(e.o.WorkRoot, "worktrees") {
		return fmt.Errorf("path %s is not a task worktree under the platform work root", worktree)
	}
	home, err := e.o.RealHome()
	if err != nil || !filepath.IsAbs(home) {
		return nil
	}
	bin, err := e.claudeBinary(ctx)
	if err != nil {
		return nil // no Claude Code on this computer: it kept nothing
	}
	env := e.claudeHelperEnv(ctx, home)
	projects := e.claude.ProjectsDir(ctx, bin, env, home)
	for _, name := range claudecli.ProjectDirNames(worktree) {
		if info, err := os.Lstat(filepath.Join(projects, name)); err == nil && info.IsDir() {
			return claudecli.Purge(ctx, bin, env, worktree)
		}
	}
	return nil
}

// purgeClaudeWorkspace runs claude purge <path> -y. path must be exactly this Agent's (or task instance's) workspace
// under the platform's work root: for any other path (including local directories bound to it) nothing is run; it logs
// and returns an error.
func (e *Executor) purgeClaudeWorkspace(ctx context.Context, bin string, env []string, agentID uuid.UUID, path string) error {
	if !filepath.IsAbs(path) || !within(e.o.WorkRoot, path) || filepath.Clean(path) != e.dirs(agentID).workspace {
		e.log.Error("refusing to clean up a path that is not this Agent's workspace", "agentId", agentID, "path", path)
		return fmt.Errorf("path %s is not this Agent's workspace under the platform work root", path)
	}
	return claudecli.Purge(ctx, bin, env, path)
}

// archiveClaudeTranscripts copies the session records claude left for this workspace (the <session ID>.jsonl regular
// files at the top level of the directory) to dst.
func archiveClaudeTranscripts(projectDir, dst string) error {
	root, err := os.OpenRoot(projectDir)
	if err != nil {
		return err
	}
	defer root.Close()
	entries, err := os.ReadDir(projectDir)
	if err != nil {
		return err
	}
	for _, entry := range entries {
		name := entry.Name()
		if !entry.Type().IsRegular() || !claudecli.ValidSessionID(strings.TrimSuffix(name, ".jsonl")) || !strings.HasSuffix(name, ".jsonl") {
			continue
		}
		data, err := root.ReadFile(name)
		if err != nil {
			return err
		}
		if err := os.MkdirAll(dst, 0o700); err != nil {
			return err
		}
		if err := os.WriteFile(filepath.Join(dst, name), data, 0o600); err != nil {
			return err
		}
	}
	return nil
}

// ClaudeHelperEnv is the environment for running claude's own short commands (--version, auth status, purge): the same
// base variables as the Agent's Claude Code process (real HOME, USER/LOGNAME, passed-through LANG, etc.), with PATH set
// to the base part of the run PATH plus the PATH of the user's login shell. GET /runtimes uses it too.
func (e *Executor) ClaudeHelperEnv(ctx context.Context, home string) []string {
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
	return claudecli.Env(claudecli.EnvOptions{Home: home, User: e.o.Username, Path: append(filepath.SplitList(e.o.ExecBasePath), dirs...), Extra: extra})
}

func (e *Executor) claudeHelperEnv(ctx context.Context, home string) []string {
	return e.ClaudeHelperEnv(ctx, home)
}

// start finds claude, reads its version, builds the arguments from the session state and starts it.
func (cd claudeDriver) start(ctx context.Context, spec startSpec) (started, error) {
	e, snap, d := cd.e, spec.snap, spec.d
	bin, err := e.claudeBinary(ctx)
	if err != nil {
		return started{}, fail(executor.ErrRuntimeUnavailable, "Claude Code was not found on this computer: claude is not on the login shell's PATH. Install Claude Code on this computer and log in first.")
	}
	home, err := e.o.RealHome()
	if err != nil || !filepath.IsAbs(home) {
		return started{}, fail(executor.ErrInternal, "Could not read the server user's home directory (Claude Code needs this computer's login).")
	}
	version, err := e.claude.Version(ctx, bin, e.claudeHelperEnv(ctx, home))
	if err != nil {
		return started{}, fail(executor.ErrRuntimeUnavailable, "Could not read the version of Claude Code on this computer (%s): %v", bin, err)
	}
	args := []string{"-p", "--input-format", "stream-json", "--output-format", "stream-json", "--verbose", "--include-partial-messages",
		"--model", snap.ModelID}
	if effort := claudeEffort(snap); effort != "" {
		args = append(args, "--effort", effort)
	}
	own := localConfig(snap)
	if !own {
		// The person's settings, CLAUDE.md files and MCP servers are not read; auto memory and Claude Code's own Skills
		// are off. With the person's own configuration Claude Code reads all of them, as in their terminal.
		args = append(args, "--setting-sources", "", "--settings", claudeSettings, "--strict-mcp-config")
	} else if memory := e.claudeRegularMemory(ctx, snap, bin, home); memory != "" {
		// A step in a task's worktree: Claude Code would key auto memory by the worktree, a new empty folder; it uses
		// the regular conversation's memory instead (measured on 2.1.332: flag settings are honoured).
		b, _ := json.Marshal(map[string]string{"autoMemoryDirectory": memory})
		args = append(args, "--settings", string(b))
	}
	mode := claudeModes[permissionMode(snap)]
	switch {
	case mode == "bypassPermissions" && chromeAccess(snap):
		// Claude Code still asks about browser actions in bypassPermissions (measured on 2.1.333): the prompts come to
		// Loop Now, which answers them itself without asking the person (claudeFullAccessAnswer).
		args = append(args, "--permission-mode", mode, "--permission-prompts", "host", "--permission-prompt-tool", "stdio")
	case mode == "bypassPermissions":
		// Nothing asks: anything that would still prompt is denied.
		args = append(args, "--permission-mode", mode, "--permission-prompts", "none")
	default:
		// Prompts come to Loop Now as can_use_tool control requests; without --permission-prompt-tool stdio claude
		// denies what needs approval instead of asking (measured on 2.1.332).
		args = append(args, "--permission-mode", mode, "--permission-prompts", "host", "--permission-prompt-tool", "stdio")
	}
	args = append(args, "--system-prompt-snapshot", "off")
	if _, err := os.Stat(d.prompt); err == nil {
		args = append(args, "--append-system-prompt-file", d.prompt)
	}
	args = append(args, "--plugin-dir", d.claudePlugin)
	if !own {
		args = append(args, "--tools", strings.Join(ClaudeCodeTools, ","))
	}
	// Claude in Chrome: --chrome adds its MCP server and browser tools (mcp__claude-in-chrome__*), which --tools does not
	// limit and --strict-mcp-config does not block (measured on 2.1.333). Off is said explicitly, so the person's own
	// settings (claudeInChromeDefaultEnabled) never turn it on behind the Agent's switch.
	if chromeAccess(snap) {
		args = append(args, "--chrome")
	} else {
		args = append(args, "--no-chrome")
	}
	sessionID, sessionArgs := claudeSessionArgs(spec)
	args = append(args, sessionArgs...)
	if err := checkWorkDir(snap, d); err != nil {
		return started{}, err
	}
	cmd := exec.Command(bin, args...)
	cmd.Env = claudeEnv(spec.env)
	cmd.Dir = workDir(snap, d)
	procgroup.Configure(cmd)
	if err := ctx.Err(); err != nil {
		return started{}, err
	}
	client, err := ccstream.Start(cmd, ccstream.Options{InitTimeout: e.o.StartTimeout, Kill: procgroup.Kill})
	if err != nil {
		return started{}, fail(executor.ErrRuntimeStartFailed, "Could not start Claude Code %s: %v", version, err)
	}
	if err := procgroup.Started(cmd); err != nil {
		e.snapshotLog(snap).Warn("Claude Code process is not under group management; stopping can only end the process itself", "pid", client.Pid(), "err", err)
	}
	projects := e.claude.ProjectsDir(ctx, bin, e.claudeHelperEnv(ctx, home), home)
	return started{rt: &claudeProcess{Client: client, binary: bin, version: version, sessionID: sessionID, projects: projects}}, nil
}

// claudeRegularMemory is the auto memory folder of the base Agent's regular conversation, for a step of a task with a
// worktree: <Claude projects dir>/<record folder name of the regular working folder>/memory, where the regular folder
// is the one workDir gives the regular conversation. Empty for any other start.
func (e *Executor) claudeRegularMemory(ctx context.Context, snap agentconfig.Snapshot, bin, home string) string {
	if snap.TaskID == uuid.Nil || snap.TaskWorkspace == "" || snap.ConfigurationAgentID == uuid.Nil {
		return ""
	}
	regular := snap
	regular.TaskID, regular.TaskWorkspace, regular.WorkingDirectory = uuid.Nil, "", snap.RegularWorkingDirectory
	cwd := workDir(regular, e.dirs(snap.ConfigurationAgentID))
	projects := e.claude.ProjectsDir(ctx, bin, e.claudeHelperEnv(ctx, home), home)
	if projects == "" {
		return ""
	}
	return filepath.Join(projects, claudecli.ProjectDirName(cwd), "memory")
}

// claudeSessionArgs returns the session ID and arguments for this start: with a session record it continues that
// session (--resume <session ID>); on a task instance's first start it forks from the baseline the platform copied in a
// stable state (--resume <baseline file> --fork-session, with the new session ID given by the platform); otherwise it
// starts with a new session ID given by the platform.
func claudeSessionArgs(spec startSpec) (string, []string) {
	if spec.sessionFile != "" {
		if id := strings.TrimSuffix(filepath.Base(spec.sessionFile), ".jsonl"); claudecli.ValidSessionID(id) {
			return id, []string{"--resume", id}
		}
	}
	id := uuid.NewString()
	if spec.snap.ForkSessionFile != "" {
		return id, []string{"--resume", spec.snap.ForkSessionFile, "--fork-session", "--session-id", id}
	}
	return id, []string{"--session-id", id}
}

// claudeEnv is the environment given to claude: the platform's common environment without Pi's directory variables and
// without any Anthropic/Claude Code variables (whether passed through, from CLI credentials or from plugins): only the
// local login is used, so no API key, token or config directory can change its authentication and configuration.
func claudeEnv(env []string) []string {
	out := make([]string, 0, len(env))
	for _, kv := range claudecli.StripEnv(env) {
		k, _, _ := strings.Cut(kv, "=")
		if k == "PI_CODING_AGENT_DIR" || k == "PI_OFFLINE" {
			continue
		}
		out = append(out, kv)
	}
	return out
}

// attach hooks up usage, rate limit events and background tasks, and the turns Claude Code begins by itself.
func (cd claudeDriver) attach(p *proc) {
	if cp := claudeOf(p); cp != nil {
		cp.SetObserver(claudeObserver{e: cd.e, p: p})
		cp.SetSelfTurns(func() runturn.SelfTurn { return cd.e.selfTurnBegan(p, "") })
		if p.mode == executor.ModeFull && p.chrome {
			cp.SetPermissions(func(_ context.Context, t ccstream.ToolPermission) ccstream.ToolDecision {
				return claudeFullAccessAnswer(p, t)
			})
		} else if p.mode != executor.ModeFull {
			cp.SetPermissions(func(ctx context.Context, t ccstream.ToolPermission) ccstream.ToolDecision {
				kind, title, detail := claudeToolRequest(t)
				a := cd.e.askPermission(ctx, p, kind, title, detail)
				if a.Approved {
					return ccstream.ToolDecision{Allow: true}
				}
				msg := strings.TrimSpace(a.Reason)
				if msg == "" {
					msg = "The person did not allow this. Do not try it another way; say what you needed it for."
				}
				return ccstream.ToolDecision{Message: msg}
			})
		}
	}
}

// claudeFullAccessAnswer answers, without asking anyone, what Claude Code asks about in Full access with Chrome (the
// person chose this on 2026-12-01): a Claude in Chrome action is allowed, as Full access allows every other tool, and
// shows in the run record as its tool call; anything else is refused, as --permission-prompts none refuses it.
func claudeFullAccessAnswer(p *proc, t ccstream.ToolPermission) ccstream.ToolDecision {
	if strings.HasPrefix(t.ToolName, claudeChromeTools) {
		_, title, _ := claudeToolRequest(t)
		p.log.Info("allowed a browser action in Full access", "tool", t.ToolName, "title", title)
		return ccstream.ToolDecision{Allow: true}
	}
	return ccstream.ToolDecision{Message: "Not allowed: in Full access nobody is asked, so an action that needs approval is refused."}
}

// claudeModes are Claude Code's --permission-mode values for each permission mode.
var claudeModes = map[string]string{executor.ModeSupervised: "manual", executor.ModeAcceptEdits: "acceptEdits", executor.ModeAuto: "auto",
	executor.ModeFull: "bypassPermissions"}

// claudeToolRequest is how a can_use_tool request is shown: Bash is a command (its command line), the file tools a file
// change (the file, and the change as lines removed and added), anything else a tool (its input, as indented JSON).
func claudeToolRequest(t ccstream.ToolPermission) (kind, title, detail string) {
	var in struct {
		Command      string `json:"command"`
		Description  string `json:"description"`
		FilePath     string `json:"file_path"`
		NotebookPath string `json:"notebook_path"`
		URL          string `json:"url"`
	}
	_ = json.Unmarshal(t.Input, &in)
	pretty := executor.PrettyJSON(t.Input)
	name := t.DisplayName
	if name == "" {
		name = t.ToolName
	}
	switch t.ToolName {
	case "Bash":
		return executor.PermissionCommand, "Run " + firstLine(in.Command), in.Command
	case "Edit", "MultiEdit", "Write", "NotebookEdit":
		file := in.FilePath
		if file == "" {
			file = in.NotebookPath
		}
		if change, ok := claudeFileChange(t.ToolName, t.Input); ok {
			pretty = change
		}
		return executor.PermissionFileChange, t.ToolName + " " + file, pretty
	case "WebFetch":
		return executor.PermissionTool, "Fetch " + in.URL, pretty
	}
	if strings.HasPrefix(t.ToolName, claudeChromeTools) {
		return executor.PermissionTool, claudeChromeTitle(t, in.URL), pretty
	}
	title = name
	switch {
	case t.Description != "":
		title += ": " + firstLine(t.Description)
	case in.Description != "":
		title += ": " + firstLine(in.Description)
	}
	return executor.PermissionTool, title, pretty
}

// claudeChromeTools starts the names of the Claude in Chrome browser tools.
const claudeChromeTools = "mcp__claude-in-chrome__"

// claudeChromeAsk starts Claude Code's description of a browser action it asks about ("Allow Claude in Chrome to click
// on example.com?", measured on 2.1.333); the rest says what the action does and on which site.
const claudeChromeAsk = "Allow Claude in Chrome to "

// claudeChromeTitle is how a browser action is named in the approval: "Chrome: " and the address a navigation opens,
// else what the action does on which site, from Claude Code's description, else the tool's name.
func claudeChromeTitle(t ccstream.ToolPermission, url string) string {
	if t.ToolName == claudeChromeTools+"navigate" && url != "" {
		return "Chrome: open " + firstLine(url)
	}
	if action, ok := strings.CutPrefix(firstLine(t.Description), claudeChromeAsk); ok && action != "" {
		return "Chrome: " + strings.TrimSuffix(action, "?")
	}
	name := t.DisplayName
	if name == "" {
		name = strings.TrimPrefix(t.ToolName, claudeChromeTools)
	}
	return "Chrome: " + name
}

// claudeEdit is one replacement of an Edit or a MultiEdit.
type claudeEdit struct {
	Old        *string `json:"old_string"`
	New        *string `json:"new_string"`
	ReplaceAll bool    `json:"replace_all"`
}

// claudeFileChange is the change a file tool asks to make (see executor.ChangeDetail); false when its input is not
// what the tool takes.
func claudeFileChange(tool string, input json.RawMessage) (string, bool) {
	var in struct {
		claudeEdit
		FilePath     string       `json:"file_path"`
		Edits        []claudeEdit `json:"edits"`
		Content      *string      `json:"content"`
		NotebookPath string       `json:"notebook_path"`
		CellID       string       `json:"cell_id"`
		NewSource    *string      `json:"new_source"`
		CellType     string       `json:"cell_type"`
		EditMode     string       `json:"edit_mode"`
	}
	if json.Unmarshal(input, &in) != nil {
		return "", false
	}
	var d executor.ChangeDetail
	switch tool {
	case "Edit":
		if in.Old == nil || in.New == nil {
			return "", false
		}
		d.File(in.FilePath)
		if in.ReplaceAll {
			d.Note("Replaces every occurrence")
		}
		d.Diff(*in.Old, *in.New)
	case "MultiEdit":
		if len(in.Edits) == 0 {
			return "", false
		}
		d.File(in.FilePath)
		for i, e := range in.Edits {
			if e.Old == nil || e.New == nil {
				return "", false
			}
			label := fmt.Sprintf("Edit %d of %d", i+1, len(in.Edits))
			if e.ReplaceAll {
				label += ", replaces every occurrence"
			}
			if len(in.Edits) > 1 {
				d.Part(label)
			} else if e.ReplaceAll {
				d.Note("Replaces every occurrence")
			}
			d.Diff(*e.Old, *e.New)
		}
	case "Write":
		if in.Content == nil {
			return "", false
		}
		d.File(in.FilePath)
		if *in.Content == "" {
			d.Note("Empty file")
		}
		d.Added(*in.Content)
	case "NotebookEdit":
		if in.NewSource == nil && in.EditMode != "delete" {
			return "", false
		}
		d.File(in.NotebookPath)
		switch in.EditMode {
		case "insert":
			cell := "a new cell"
			if in.CellType != "" {
				cell = "a new " + in.CellType + " cell"
			}
			if in.CellID != "" {
				d.Note("Inserts " + cell + " after cell " + in.CellID)
			} else {
				d.Note("Inserts " + cell + " at the start")
			}
		case "delete":
			d.Note("Deletes cell " + in.CellID)
			return d.String(), true
		default:
			note := "Replaces cell " + in.CellID
			if in.CellType != "" {
				note += " (" + in.CellType + ")"
			}
			d.Note(note)
		}
		if in.NewSource != nil {
			d.Added(*in.NewSource)
		}
	default:
		return "", false
	}
	return d.String(), true
}

// firstLine is the first line of s, at most 200 characters.
func firstLine(s string) string {
	s, _, _ = strings.Cut(strings.TrimSpace(s), "\n")
	if r := []rune(s); len(r) > 200 {
		s = string(r[:200]) + "…"
	}
	return s
}

// stopBackground asks Claude Code to stop each task (control request stop_task).
func (cd claudeDriver) stopBackground(ctx context.Context, p *proc, ids []string) error {
	cp := claudeOf(p)
	if cp == nil {
		return nil
	}
	var errs []error
	for _, id := range ids {
		if err := cp.StopTask(ctx, id); err != nil {
			errs = append(errs, err)
		}
	}
	return errors.Join(errs...)
}

// savedSession is the transcript claude writes for the process's session, once it is on disk: claude writes it as the
// turn goes, starting with the message.
func (claudeDriver) savedSession(p *proc) string {
	cp := claudeOf(p)
	if cp == nil || cp.projects == "" {
		return ""
	}
	return claudecli.TranscriptPath(cp.projects, p.cwd, cp.sessionID)
}

// ready: claude only prints init after it receives the first message, so a successful start means the process is up; an
// exit or timeout before the first turn is reported by that turn as a start failure.
func (claudeDriver) ready(context.Context, *proc, startSpec) error { return nil }

func (claudeDriver) beforeTurn(context.Context, *proc, agentconfig.Snapshot) error { return nil }

// afterTurn records where the session record is and makes failures that need a closer look clear: for an api_error
// without an HTTP status it asks claude auth status whether the user is logged out; a start failure gets the version
// and the end of the error output.
func (cd claudeDriver) afterTurn(p *proc, tr runturn.Result) runturn.Result {
	e, cp := cd.e, claudeOf(p)
	if cp == nil {
		return tr
	}
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	home, _ := e.o.RealHome()
	env := e.claudeHelperEnv(ctx, home)
	if path := cd.savedSession(p); path != "" {
		p.sessMu.Lock()
		p.sessionFile = path
		p.sessMu.Unlock()
	} else if !p.sessionUntracked.Swap(true) {
		// The session record written by claude was not found (for example on Windows, where it encodes the working
		// directory differently from us): the turn ends normally and this is not treated as a save failure; the
		// conversation continues as usual in this process, and the next start opens a new session.
		p.log.Warn("Claude Code session transcript not found; the next start opens a new session", "sessionId", cp.sessionID, "workspace", p.cwd, "version", cp.version)
	}
	// With the person's own configuration their Skills are expected: only other Agents are checked.
	if init := cp.Init(); init != nil && !cp.initChecked.Swap(true) && !p.ownConfig {
		checkClaudeSkills(p, init)
	}
	switch tr.ErrorCode {
	case executor.ErrRuntimeError:
		if last := cp.LastResult(); last.TerminalReason == "api_error" && last.APIErrorStatus == nil {
			if auth, err := claudecli.AuthStatus(ctx, cp.binary, env); err == nil && !auth.LoggedIn {
				tr.ErrorCode = executor.ErrRuntimeLoginRequired
				tr.ErrorMessage = "Claude Code is not logged in on this computer. Run claude on this computer, log in, and try again."
			}
		}
	case executor.ErrRuntimeStartFailed:
		select {
		case <-p.rt.Done():
		case <-time.After(e.o.StopGrace):
		}
		tr.ErrorMessage = strings.TrimSpace(fmt.Sprintf("Claude Code %s: %s %s", cp.version, tr.ErrorMessage, tail(p.rt.Stderr(), e.o.StderrTailBytes)))
	}
	return tr
}

// checkClaudeSkills checks the Skills the process reports (once per process): an Agent should only see the ones the
// platform gives (loop-now:<name>). Extra ones are most likely bundled Skills added by a claude upgrade; it logs one
// warning (with the version and Skill names) and does not block the run; add them to ClaudeCodeHiddenSkills
// accordingly.
func checkClaudeSkills(p *proc, init *ccstream.Init) {
	var extra []string
	for _, s := range init.Skills {
		if !strings.HasPrefix(s, claudePluginName+":") {
			extra = append(extra, s)
		}
	}
	if len(extra) > 0 {
		p.log.Warn("Claude Code reported Skills from outside the platform, and the Agent can see them; add them to ClaudeCodeHiddenSkills", "version", init.Version, "skills", extra)
	}
}

func (claudeDriver) exited() (string, string) {
	return executor.ErrRuntimeExited, "The Claude Code process exited."
}

func (claudeDriver) crashMessage(p *proc, stderrTail string) string {
	return "Claude Code " + claudeVersion(p) + " process exited unexpectedly. " + stderrTail
}

// claudeObserver passes the usage Claude Code reports (one per model per turn) and rate limit events to the executor's
// observer.
type claudeObserver struct {
	e *Executor
	p *proc
}

func (o claudeObserver) runID(inTurn bool) *uuid.UUID {
	if !inTurn {
		return nil
	}
	return o.p.curRun.Load()
}

func (o claudeObserver) Usage(u ccstream.Usage, inTurn bool) {
	o.e.usage(o.p, executor.Usage{Kind: "assistant", Provider: agentruntime.ClaudeCodeProvider, Model: u.Model, ResponseModel: u.Model,
		Input: u.Input, Output: u.Output, CacheRead: u.CacheRead, CacheWrite: u.CacheWrite, Reasoning: u.Reasoning,
		Calls: u.Calls, Context: u.Context}, inTurn)
}

// TaskStarted lists a task Claude Code moved to the background: a Bash command is labelled with the command, a
// sub-agent or anything else with Claude Code's description.
func (o claudeObserver) TaskStarted(t ccstream.Task) {
	kind, label := executor.BackgroundOther, t.Description
	switch t.Type {
	case "local_bash":
		kind = executor.BackgroundCommand
		if t.Command != "" {
			label = t.Command
		}
	case "local_agent", "remote_agent":
		kind = executor.BackgroundSubagent
	}
	if label == "" {
		label = t.ID
	}
	o.e.bgStarted(o.p, executor.BackgroundTask{ID: t.ID, Kind: kind, Label: label, ToolCallID: t.ToolUseID})
}

// TaskEnded records a task's end with the end of the output Claude Code wrote for it. A stopped task keeps the reason
// its stop was asked for (none when Claude Code stopped it by itself).
func (o claudeObserver) TaskEnded(t ccstream.TaskEnd) {
	end := executor.BackgroundEnd{Status: executor.BackgroundCompleted, Output: outputTail(t.OutputFile)}
	switch t.Status {
	case "failed":
		end.Status = executor.BackgroundFailed
	case "stopped", "killed":
		end.Status, end.StopReason = executor.BackgroundStopped, o.p.bgStopReason(t.ID)
	}
	o.e.bgEnded(o.p, t.ID, end)
}

// outputTail reads the end of a background task's output file, as much as is kept; nil when there is none.
func outputTail(path string) *string {
	if path == "" {
		return nil
	}
	f, err := os.Open(path)
	if err != nil {
		return nil
	}
	defer f.Close()
	info, err := f.Stat()
	if err != nil || !info.Mode().IsRegular() {
		return nil
	}
	from := max(info.Size()-executor.BackgroundOutputLimit-4, 0) // a few bytes more, so the tail can start on a character
	buf := make([]byte, info.Size()-from)
	n, err := f.ReadAt(buf, from)
	if err != nil && n < len(buf) && !errors.Is(err, io.EOF) {
		return nil
	}
	out := executor.TailOutput(string(buf[:n]))
	return &out
}

func (o claudeObserver) RateLimit(info map[string]any, inTurn bool) {
	o.e.event(o.p.agentID, o.runID(inTurn), store.EventModelRateLimit, map[string]any{"info": info})
}

// syncClaudePlugin rebuilds the plugin directory the platform gives Claude Code (--plugin-dir): the built-in Skill
// loopctl and the Agent's Skill copies, rebuilt as a whole on every start. Claude Code
// shows these Skills with the plugin name as their namespace (such as loop-now:loopctl).
func (e *Executor) syncClaudePlugin(ctx context.Context, snap agentconfig.Snapshot, d agentDirs) error {
	return e.writeSkillPlugin(ctx, snap, d.claudePlugin)
}

// writeSkillPlugin rebuilds plugin as a Claude-style plugin directory (.claude-plugin/plugin.json and skills/) holding
// the Skills (loopctl and the Agent's Skill copies); Claude Code and Grok take it as is.
func (e *Executor) writeSkillPlugin(ctx context.Context, snap agentconfig.Snapshot, plugin string) error {
	if err := os.RemoveAll(plugin); err != nil {
		return err
	}
	if err := os.MkdirAll(filepath.Join(plugin, ".claude-plugin"), 0o700); err != nil {
		return err
	}
	manifest, _ := json.Marshal(map[string]string{"name": claudePluginName, "description": "Loop Now platform Skills"})
	if err := os.WriteFile(filepath.Join(plugin, ".claude-plugin", "plugin.json"), manifest, 0o600); err != nil {
		return err
	}
	return e.syncSkillDir(ctx, snap, filepath.Join(plugin, "skills"))
}

// syncSkillDir writes the Skills into dir: the platform's and the Agent's (syncSkills).
func (e *Executor) syncSkillDir(ctx context.Context, snap agentconfig.Snapshot, dir string) error {
	_, err := e.syncSkills(ctx, snap, dir)
	return err
}

// copyTree copies the regular files and subdirectories in a directory (not following symlinks, skipping special files).
func copyTree(src, dst string) error {
	return filepath.WalkDir(src, func(p string, de os.DirEntry, err error) error {
		if err != nil {
			return err
		}
		rel, err := filepath.Rel(src, p)
		if err != nil {
			return err
		}
		target := filepath.Join(dst, rel)
		switch {
		case de.IsDir():
			return os.MkdirAll(target, 0o700)
		case de.Type().IsRegular():
			data, err := os.ReadFile(p)
			if err != nil {
				return err
			}
			return os.WriteFile(target, data, fileMode(p))
		}
		return nil
	})
}

// claudeTextSettings is the --settings of a Claude Code text run: no hooks and no auto memory (no settings files are
// read either, see --setting-sources).
const claudeTextSettings = `{"disableAllHooks":true,"autoMemoryEnabled":false}`

// writeText runs claude -p once in dir with this computer's login: the instructions as the whole system prompt, the
// material on stdin, the chosen model and effort; no tools, no Skills or slash commands, no MCP servers, no settings
// files (and so none of the user's plugins or hooks), the dontAsk permission mode, and no saved session.
func (cd claudeDriver) writeText(ctx context.Context, dir, _ string, req executor.TextRequest) (string, error) {
	e := cd.e
	bin, err := e.claudeBinary(ctx)
	if err != nil {
		return "", textUnavailable("Claude Code was not found on this computer: claude is not on the login shell's PATH. Install Claude Code and log in first.")
	}
	home, err := e.o.RealHome()
	if err != nil || !filepath.IsAbs(home) {
		return "", textUnavailable("Could not read the server user's home directory (Claude Code needs this computer's login).")
	}
	args := []string{"-p", "--output-format", "json", "--model", req.Model}
	if req.ThinkingLevel != nil && claudeEfforts[*req.ThinkingLevel] {
		args = append(args, "--effort", *req.ThinkingLevel)
	}
	if req.Instructions != "" {
		args = append(args, "--system-prompt", req.Instructions)
	}
	args = append(args, "--tools", "", "--setting-sources", "", "--settings", claudeTextSettings, "--strict-mcp-config",
		"--disable-slash-commands", "--no-session-persistence", "--permission-mode", "dontAsk")
	cmd := exec.Command(bin, args...)
	cmd.Env = claudeEnv(e.claudeHelperEnv(ctx, home))
	cmd.Dir = dir
	var stdout bytes.Buffer
	res, err := oneShot(ctx, cmd, req.Prompt, func(line []byte) bool {
		stdout.Write(line)
		stdout.WriteByte('\n')
		return true
	})
	if err != nil {
		return "", textFailed("Could not start Claude Code: %v", err)
	}
	if ctx.Err() != nil {
		return "", ctx.Err()
	}
	var out struct {
		IsError bool     `json:"is_error"`
		Result  string   `json:"result"`
		Errors  []string `json:"errors"`
	}
	parsed := json.Unmarshal(bytes.TrimSpace(stdout.Bytes()), &out) == nil
	if parsed && !out.IsError && res.exit == nil {
		return out.Result, nil
	}
	reason := strings.TrimSpace(out.Result)
	if reason == "" {
		reason = strings.TrimSpace(strings.Join(out.Errors, " "))
	}
	if reason == "" {
		reason = lastLines(res.stderr, 3)
	}
	if reason == "" && res.exit != nil {
		reason = res.exit.Error()
	}
	if reason == "" {
		reason = "it returned no result"
	}
	return "", textFailed("Claude Code could not write it: %s", reason)
}

// claudeHiddenCommands are Claude Code commands left out of the "/" menu, besides the ones its init names as terminal
// only (terminal_slash_commands): measured on 2.1.333, these only make sense in Claude Code's own screen or session,
// or would change what Loop Now decides for the Agent. clear (and its aliases reset, new): Loop Now's /new starts a
// new session, and a session Claude Code clears behind the platform's back is not the one it records. model, effort,
// fast: Loop Now picks the model and thinking level, and a process started again forgets them. config, color, focus,
// heapdump, output-style: settings of Claude Code's own screen. design, design-consent, design-revoke,
// usage-credits, extra-usage, team-onboarding, import, auto-mode-setup, agents: account and setup flows meant for
// its own screen. __remote-workflow, workflow-launch-exec: for sessions a server launched.
var claudeHiddenCommands = []string{"clear", "model", "effort", "fast", "config", "color", "focus", "heapdump", "output-style",
	"design", "design-consent", "design-revoke", "usage-credits", "extra-usage", "team-onboarding", "import",
	"auto-mode-setup", "agents", "__remote-workflow", "workflow-launch-exec"}

// commands asks Claude Code for its commands and Skills (initialize, answered at once, with descriptions and argument
// hints) and waits for the first turn's init, which says which of them are Skills and which only work in its own
// screen. When initialize is refused, the names init lists are used without descriptions. Skills of the platform's
// plugin (loop-now:<name>) are Loop Now's.
func (claudeDriver) commands(ctx context.Context, p *proc) ([]executor.RuntimeCommand, error) {
	cp := claudeOf(p)
	if cp == nil {
		return nil, errors.New("not a Claude Code process")
	}
	listed, listErr := cp.Commands(ctx)
	select {
	case <-cp.InitSeen():
	case <-ctx.Done():
		if listErr != nil {
			return nil, listErr
		}
	}
	init := cp.Init()
	if listErr != nil {
		if init == nil {
			return nil, listErr
		}
		for _, name := range init.SlashCommands {
			listed = append(listed, ccstream.Command{Name: name})
		}
	}
	skills, hidden := map[string]bool{}, map[string]bool{}
	for _, name := range claudeHiddenCommands {
		hidden[name] = true
	}
	if init != nil {
		for _, name := range init.Skills {
			skills[name] = true
		}
		for _, name := range init.TerminalCommands {
			hidden[name] = true
		}
	}
	out := []executor.RuntimeCommand{}
	for _, c := range listed {
		if hidden[c.Name] {
			continue
		}
		cmd := executor.RuntimeCommand{Name: c.Name, Hint: c.ArgumentHint, Skill: skills[c.Name]}
		for _, alias := range c.Aliases {
			cmd.Skill = cmd.Skill || skills[alias]
		}
		description := c.Description
		cmd.Origin, description = claudeCommandOrigin(c, description)
		if description != "" {
			cmd.Description = &description
		}
		out = append(out, cmd)
	}
	return out, nil
}

// claudeCommandOrigin tells where a Claude Code command comes from, and returns its description without the marker
// Claude Code puts in it to say so: "(project)" or "(user)" at the end, "(<plugin>) " at the start of a plugin's.
func claudeCommandOrigin(c ccstream.Command, description string) (string, string) {
	switch {
	case strings.HasPrefix(c.Name, claudePluginName+":"):
		return originLoopNow, strings.TrimSpace(strings.TrimPrefix(description, "("+claudePluginName+")"))
	case strings.HasPrefix(c.Name, "mcp__"):
		return originMCP, description
	case c.Builtin:
		return originBuiltin, description
	case strings.HasSuffix(description, " (project)") || description == "(project)":
		return originProject, strings.TrimSpace(strings.TrimSuffix(description, "(project)"))
	case strings.HasSuffix(description, " (user)") || description == "(user)":
		return originUser, strings.TrimSpace(strings.TrimSuffix(description, "(user)"))
	}
	if plugin, _, ok := strings.Cut(c.Name, ":"); ok && plugin != "" {
		return originPlugin, strings.TrimSpace(strings.TrimPrefix(description, "("+plugin+")"))
	}
	for _, alias := range c.Aliases {
		if strings.Contains(alias, ":") {
			return originPlugin, description
		}
	}
	return "", description
}

// compact compacts the session by sending Claude Code its own /compact (with the instructions after it); it reports
// the context before and after.
func (claudeDriver) compact(ctx context.Context, p *proc, instructions string) (executor.CompactionResult, error) {
	cp := claudeOf(p)
	if cp == nil {
		return executor.CompactionResult{}, fail(executor.ErrInternal, "Not a Claude Code process.")
	}
	text := "/compact"
	if instructions = strings.TrimSpace(instructions); instructions != "" {
		text += " " + instructions
	}
	cp.TakeCompaction()
	r, err := cp.Prompt(ctx, text, nil)
	if err != nil {
		return executor.CompactionResult{}, err
	}
	switch r.Outcome {
	case runturn.OutcomeCompleted:
	case runturn.OutcomeAborted:
		return executor.CompactionResult{NoCounts: true}, nil
	default:
		if r.ErrorCode == executor.ErrRuntimeExited {
			return executor.CompactionResult{}, runturn.ErrExited
		}
		return executor.CompactionResult{}, fail(r.ErrorCode, "%s", r.ErrorMessage)
	}
	c := cp.TakeCompaction()
	if c == nil {
		msg := strings.TrimSpace(r.Text)
		if msg == "" {
			msg = "Claude Code did not compact the conversation."
		}
		return executor.CompactionResult{}, fail(executor.ErrRuntimeError, "%s", msg)
	}
	out := executor.CompactionResult{TokensBefore: c.PreTokens, NoCounts: c.PostTokens == nil}
	if c.PostTokens != nil {
		out.EstimatedTokensAfter = *c.PostTokens
	}
	return out, nil
}
