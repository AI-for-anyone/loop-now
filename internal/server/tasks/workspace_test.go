package tasks

import (
	"context"
	"log/slog"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"
	"loop-now/internal/server/agentruntime"
	"loop-now/internal/server/auth"
	"loop-now/internal/server/db"
	"loop-now/internal/server/prompts"
	"loop-now/internal/server/store"
	"loop-now/internal/server/taskmodel"
	"loop-now/internal/server/taskruntime"
	"loop-now/internal/server/tasks/gitworkspace"
)

// lastTurnText runs prepareNode on the task (with change applied to its record first) and returns the text of the turn
// it queued.
func lastTurnText(t *testing.T, s *Service, id uuid.UUID, change func(r *taskmodel.Record)) string {
	t.Helper()
	ctx := context.Background()
	if _, err := s.Store.MutateTask(ctx, id, nil, func(m *store.TaskMutation) (any, error) {
		if change != nil {
			change(m.Record)
		}
		return nil, s.prepareNode(ctx, m, m.Record.Current(), "", "")
	}); err != nil {
		t.Fatal(err)
	}
	var text string
	if err := s.Store.Pool.QueryRow(ctx, `SELECT text FROM task_turns WHERE task_id=$1 ORDER BY queue_seq DESC LIMIT 1`, id).Scan(&text); err != nil {
		t.Fatal(err)
	}
	return text
}

// A task without a workspace keeps the step text it had before workspaces, word for word.
func TestStepTextWithoutWorkspaceIsUnchanged(t *testing.T) {
	s, id, _ := fixture(t, false)
	text := lastTurnText(t, s, id, nil)
	r := current(t, s, id)
	n := r.Current()
	want := "You are executing task " + id.String() + ", node work (run " + n.ID.String() + ").\nNode description: \nInputs: {}\n" +
		"The current working directory is a clean copy generated from the task's start configuration; it does not contain the files " +
		"accumulated in your regular folder. Check unread Inbox messages first. When you are done, explicitly submit output/edgeId with " +
		"loopctl; if it fails, you must state the reason; ask questions through the Inbox.\n"
	if text != want {
		t.Fatalf("step text changed:\n%q\nwant\n%q", text, want)
	}
}

// A step of a task with an active workspace is told where it works and the rules of the worktree.
func TestStepTextWithWorkspace(t *testing.T) {
	s, id, _ := fixture(t, false)
	commit := "0123456789abcdef0123456789abcdef01234567"
	text := lastTurnText(t, s, id, func(r *taskmodel.Record) {
		r.View.Workspace = &taskmodel.Workspace{Mode: taskmodel.WorkspaceModeGit, Folder: "/code/app", Path: "/data/worktrees/t/app", State: taskmodel.WorkspaceStateActive, Git: &taskmodel.WorkspaceGit{Repository: "/code/app", Branch: "task/3-fix", BaseBranch: "main", BaseCommit: &commit}}
	})
	for _, want := range []string{"/data/worktrees/t/app", "branch task/3-fix", "started from main at 0123456789ab", "do not switch branches",
		"main checkout (/code/app)", "push it to this branch", "one pull request", "Your own folder is still at its usual place"} {
		if !strings.Contains(text, want) {
			t.Errorf("step text lacks %q:\n%s", want, text)
		}
	}
	if strings.Contains(text, "clean copy") {
		t.Errorf("the clean-copy sentence is replaced:\n%s", text)
	}
}

// setInstanceSnapshot stores a task snapshot with the given configuration on the fixture's instance.
func setInstanceSnapshot(t *testing.T, s *Service, id uuid.UUID, p auth.Principal, cfg taskruntime.Configuration) {
	t.Helper()
	scope, err := taskruntime.TaskScope(p.ID, id)
	if err != nil {
		t.Fatal(err)
	}
	var captured taskruntime.Configuration
	if err := s.Store.Pool.InTx(context.Background(), func(tx *db.Tx) error {
		a, err := s.Store.GetAgent(context.Background(), p.ID)
		if err != nil {
			return err
		}
		project := prompts.ProjectRules{ID: *a.ProjectID}
		if err := tx.QueryRow(context.Background(), `SELECT prompt,prompt_version FROM projects WHERE id=$1`, project.ID).Scan(&project.Prompt, &project.Version); err != nil {
			return err
		}
		c, err := s.Store.CaptureTaskAgent(context.Background(), tx, p.ID, p.RuntimeID, project)
		captured = c.Configuration
		return err
	}); err != nil {
		t.Fatal(err)
	}
	captured.Provider, captured.ModelID, captured.CLIs, captured.UseLocalConfig = cfg.Provider, cfg.ModelID, cfg.CLIs, cfg.UseLocalConfig
	cfg = captured
	snap, err := taskruntime.Capture(scope, p.RuntimeID, taskruntime.CaptureInput{Configuration: cfg,
		Credentials: taskruntime.Credentials{CLI: map[string]taskruntime.CredentialPayload{"gh": {Env: map[string]string{"GH_TOKEN": "t"}}}}})
	if err != nil {
		t.Fatal(err)
	}
	data, err := snap.Encode()
	if err != nil {
		t.Fatal(err)
	}
	if _, err := s.Store.Pool.Exec(context.Background(), `UPDATE task_instances SET snapshot=$2 WHERE id=$1`, p.RuntimeID, data); err != nil {
		t.Fatal(err)
	}
}

func setWorkspace(t *testing.T, s *Service, id uuid.UUID, w *taskmodel.Workspace) {
	t.Helper()
	if _, err := s.Store.MutateTask(context.Background(), id, nil, func(m *store.TaskMutation) (any, error) {
		m.Record.View.Workspace = w
		return nil, nil
	}); err != nil {
		t.Fatal(err)
	}
}

// A step's start snapshot points at the task's worktree only while it is active, and carries the Agent's own CLI
// configuration from task start; with it, project accounts do not apply, as in the regular conversation.
func TestExecutionSnapshotWorkspace(t *testing.T) {
	s, id, p := fixture(t, false)
	ctx := context.Background()
	work := t.TempDir()
	src := &Source{Store: s.Store, WorkRoot: work}
	setInstanceSnapshot(t, s, id, p, taskruntime.Configuration{ConfigVersion: 1, Provider: agentruntime.ClaudeCodeProvider, ModelID: "m", CLIs: []string{"gh"}, UseLocalConfig: true})
	path := filepath.Join(work, "worktrees", id.String(), "app")
	for _, c := range []struct {
		state string
		want  string
	}{{taskmodel.WorkspaceStatePending, ""}, {taskmodel.WorkspaceStateActive, path}, {taskmodel.WorkspaceStateKept, ""}} {
		setWorkspace(t, s, id, &taskmodel.Workspace{Mode: taskmodel.WorkspaceModeGit, Folder: "/code/app", Path: path, State: c.state, Git: &taskmodel.WorkspaceGit{Repository: "/code/app", Branch: "b", BaseBranch: "main"}})
		got, err := src.ExecutionSnapshot(ctx, p.RuntimeID)
		if err != nil || got.TaskWorkspace != c.want {
			t.Fatalf("%s: TaskWorkspace = %q, %v; want %q", c.state, got.TaskWorkspace, err, c.want)
		}
		if c.want != "" && (!got.UseLocalConfig || got.CLIs != nil || len(got.CLIPayloads) != 0) {
			t.Fatalf("own configuration in the worktree: %+v", got)
		}
		if c.want == "" && (got.UseLocalConfig || len(got.CLIs) != 1 || len(got.CLIPayloads) != 1) {
			t.Fatalf("outside an active worktree the step keeps its task configuration: %v %v %v", got.UseLocalConfig, got.CLIs, got.CLIPayloads)
		}
	}
	// A tampered record pointing outside Loop Now's worktree folder does not start.
	setWorkspace(t, s, id, &taskmodel.Workspace{Mode: taskmodel.WorkspaceModeGit, Folder: "/code/app", Path: "/code/app", State: taskmodel.WorkspaceStateActive, Git: &taskmodel.WorkspaceGit{Repository: "/code/app", Branch: "b", BaseBranch: "main"}})
	if _, err := src.ExecutionSnapshot(ctx, p.RuntimeID); err == nil {
		t.Fatal("a worktree outside <WorkRoot>/worktrees must be refused")
	}
	// Without the Agent's own configuration the step only moves.
	setInstanceSnapshot(t, s, id, p, taskruntime.Configuration{ConfigVersion: 1, Provider: agentruntime.ClaudeCodeProvider, ModelID: "m", CLIs: []string{"gh"}})
	setWorkspace(t, s, id, &taskmodel.Workspace{Mode: taskmodel.WorkspaceModeGit, Folder: "/code/app", Path: path, State: taskmodel.WorkspaceStateActive, Git: &taskmodel.WorkspaceGit{Repository: "/code/app", Branch: "b", BaseBranch: "main"}})
	got, err := src.ExecutionSnapshot(ctx, p.RuntimeID)
	if err != nil || got.TaskWorkspace != path || got.UseLocalConfig || len(got.CLIs) != 1 {
		t.Fatalf("worktree without own configuration: %+v %v", got, err)
	}
}

// An imported Agent that has had no regular turn carries its imported conversation into a task with a worktree: the
// step forks from the copy taken at import, by path. Other tasks behave as before.
func TestImportedCaptureForWorkspaceTasks(t *testing.T) {
	s, id, p := fixture(t, false)
	ctx := context.Background()
	src := &Source{Store: s.Store, WorkRoot: t.TempDir()}
	capture := filepath.Join(t.TempDir(), "imported-session.jsonl")
	if err := os.WriteFile(capture, []byte("{}\n"), 0o600); err != nil {
		t.Fatal(err)
	}
	if _, err := s.Store.Pool.Exec(ctx, `UPDATE agents SET imported_cli='claude', imported_session_id='s', imported_path='/orig.jsonl', imported_capture=$2, imported_at=$3 WHERE id=$1`, p.ID, capture, time.Now().UTC()); err != nil {
		t.Fatal(err)
	}
	inst := store.TaskInstance{ID: p.RuntimeID, TaskID: id, AgentID: p.ID}
	none := store.AgentSession{State: "none", Epoch: 1}
	claude, codex := agentruntime.ForProvider(agentruntime.ClaudeCodeProvider), agentruntime.ForProvider(agentruntime.CodexProvider)
	if got, err := src.importedCapture(ctx, inst, none, claude); err != nil || got != "" {
		t.Fatalf("a task without a worktree: %q %v", got, err)
	}
	setWorkspace(t, s, id, &taskmodel.Workspace{Mode: taskmodel.WorkspaceModeGit, Folder: "/code/app", Path: "/w", State: taskmodel.WorkspaceStatePending, Git: &taskmodel.WorkspaceGit{Repository: "/code/app", Branch: "b"}})
	if got, err := src.importedCapture(ctx, inst, none, claude); err != nil || got != capture {
		t.Fatalf("a workspace task: %q %v; want the capture", got, err)
	}
	for name, c := range map[string]struct {
		session store.AgentSession
		rt      agentruntime.Runtime
	}{"after a regular turn": {store.AgentSession{State: "active", Epoch: 1}, claude}, "after /new": {store.AgentSession{State: "none", Epoch: 2}, claude},
		"on another runtime": {none, codex}} {
		if got, err := src.importedCapture(ctx, inst, c.session, c.rt); err != nil || got != "" {
			t.Errorf("%s: %q %v", name, got, err)
		}
	}
	if err := os.Remove(capture); err != nil {
		t.Fatal(err)
	}
	if _, err := src.importedCapture(ctx, inst, none, claude); err == nil {
		t.Fatal("a missing capture must fail the preparation, not start a step without its conversation")
	}
}

// A task whose repository's remote refuses says so at once, and the server's log names the task.
func TestPrepareWorkspaceLogsAFailedTry(t *testing.T) {
	s, id, _ := fixture(t, false)
	git, err := exec.LookPath("git")
	if err != nil {
		t.Skip("git is not installed")
	}
	work, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	log := &syncBuffer{}
	s.Log = slog.New(slog.NewTextHandler(log, nil))
	s.Source = &Source{Store: s.Store, WorkRoot: work, GitBin: git}
	repo := filepath.Join(work, "repo")
	for _, args := range [][]string{{"init", "-q", "-b", "main", repo}, {"-C", repo, "remote", "add", "origin", filepath.Join(work, "gone.git")}} {
		if out, err := exec.Command(git, args...).CombinedOutput(); err != nil {
			t.Fatalf("git %v: %v %s", args, err, out)
		}
	}
	setWorkspace(t, s, id, &taskmodel.Workspace{Mode: taskmodel.WorkspaceModeGit, Folder: repo, Path: filepath.Join(s.Source.WorktreeRoot(), id.String(), "repo"), State: taskmodel.WorkspaceStatePending, Git: &taskmodel.WorkspaceGit{Repository: repo, Branch: "task/1-x"}})
	if _, err := s.prepareWorkspace(context.Background(), current(t, s, id)); err == nil || !strings.Contains(err.Error(), "git fetch") {
		t.Fatalf("prepareWorkspace = %v, want git's reason", err)
	}
	if got := log.String(); strings.Count(got, "could not reach the repository's remote") != 1 || !strings.Contains(got, "task_id="+id.String()) {
		t.Fatalf("log = %q, want one line that names the task", got)
	}
}

// Cleanup of a workspace runs safely again (a retry after a failure, a restart): its first decision stands.
func TestCleanupWorkspaceIsIdempotent(t *testing.T) {
	s, id, _ := fixture(t, false)
	ctx := context.Background()
	git, err := exec.LookPath("git")
	if err != nil {
		t.Skip("git is not installed")
	}
	work, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	s.Source = &Source{Store: s.Store, WorkRoot: work, GitBin: git}
	repo := filepath.Join(work, "repo")
	for _, args := range [][]string{{"init", "-q", "-b", "main", repo}, {"-C", repo, "-c", "user.name=t", "-c", "user.email=t@example.com", "commit", "-q", "--allow-empty", "-m", "init"}} {
		if out, err := exec.Command(git, args...).CombinedOutput(); err != nil {
			t.Fatalf("git %v: %v %s", args, err, out)
		}
	}
	path := filepath.Join(s.Source.WorktreeRoot(), id.String(), "repo")
	res, err := gitworkspace.Create(ctx, git, gitworkspace.Spec{Repository: repo, Path: path, Branch: "task/1-x"})
	if err != nil {
		t.Fatal(err)
	}
	setWorkspace(t, s, id, &taskmodel.Workspace{Mode: taskmodel.WorkspaceModeGit, Folder: repo, Path: path, State: taskmodel.WorkspaceStateActive, Git: &taskmodel.WorkspaceGit{Repository: repo, Branch: "task/1-x", BaseBranch: res.BaseBranch, BaseCommit: &res.BaseCommit}})
	if err := os.WriteFile(filepath.Join(path, "dirty"), []byte("x"), 0o644); err != nil {
		t.Fatal(err)
	}
	for range 2 {
		if err := s.cleanupWorkspace(ctx, id); err != nil {
			t.Fatal(err)
		}
		w := current(t, s, id).View.Workspace
		if w.State != taskmodel.WorkspaceStateKept || w.Kept == nil || w.Kept.UncommittedFiles != 1 {
			t.Fatalf("workspace %+v", w)
		}
	}
	// A worktree whose folder is gone is recorded removed, and git's record of it goes too.
	setWorkspace(t, s, id, &taskmodel.Workspace{Mode: taskmodel.WorkspaceModeGit, Folder: repo, Path: path, State: taskmodel.WorkspaceStateActive, Git: &taskmodel.WorkspaceGit{Repository: repo, Branch: "task/1-x", BaseBranch: "main"}})
	if err := os.RemoveAll(path); err != nil {
		t.Fatal(err)
	}
	if err := s.cleanupWorkspace(ctx, id); err != nil {
		t.Fatal(err)
	}
	if w := current(t, s, id).View.Workspace; w.State != taskmodel.WorkspaceStateRemoved || w.Kept != nil {
		t.Fatalf("workspace %+v", w)
	}
	if out, _ := exec.Command(git, "-C", repo, "worktree", "list").CombinedOutput(); strings.Contains(string(out), path) {
		t.Fatalf("git still lists the worktree: %s", out)
	}
	// A record pointing outside Loop Now's worktree folder is refused, and the folder is left alone.
	setWorkspace(t, s, id, &taskmodel.Workspace{Mode: taskmodel.WorkspaceModeGit, Folder: repo, Path: repo, State: taskmodel.WorkspaceStateActive, Git: &taskmodel.WorkspaceGit{Repository: repo, Branch: "main", BaseBranch: "main"}})
	if err := s.cleanupWorkspace(ctx, id); err == nil {
		t.Fatal("a tampered path must be refused")
	}
	if _, err := os.Stat(filepath.Join(repo, ".git")); err != nil {
		t.Fatal("the repository must be untouched")
	}
}

// The worktree of an ended task whose pull request was squash-merged, its branch deleted on the remote, is removed:
// its changes are on the remote. The local branch stays, since its commits are not in the base.
func TestCleanupWorkspaceRemovesASquashMergedWorktree(t *testing.T) {
	s, id, _ := fixture(t, false)
	ctx := context.Background()
	git, err := exec.LookPath("git")
	if err != nil {
		t.Skip("git is not installed")
	}
	work, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	s.Source = &Source{Store: s.Store, WorkRoot: work, GitBin: git}
	sh := func(dir string, args ...string) {
		t.Helper()
		cmd := exec.Command(git, args...)
		cmd.Dir = dir
		cmd.Env = append(os.Environ(), "GIT_AUTHOR_NAME=t", "GIT_AUTHOR_EMAIL=t@example.com", "GIT_COMMITTER_NAME=t",
			"GIT_COMMITTER_EMAIL=t@example.com", "GIT_CONFIG_GLOBAL="+os.DevNull, "GIT_CONFIG_NOSYSTEM=1")
		if out, err := cmd.CombinedOutput(); err != nil {
			t.Fatalf("git %v: %v %s", args, err, out)
		}
	}
	repo, remote, side := filepath.Join(work, "repo"), filepath.Join(work, "origin.git"), filepath.Join(work, "remote-side")
	sh(work, "init", "-q", "--bare", "-b", "main", remote)
	sh(work, "init", "-q", "-b", "main", repo)
	sh(repo, "commit", "-q", "--allow-empty", "-m", "init")
	sh(repo, "remote", "add", "origin", remote)
	sh(repo, "push", "-q", "origin", "main")
	path := filepath.Join(s.Source.WorktreeRoot(), id.String(), "repo")
	res, err := gitworkspace.Create(ctx, git, gitworkspace.Spec{Repository: repo, Path: path, Branch: "task/1-x"})
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(path, "a"), []byte("a\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	sh(path, "add", ".")
	sh(path, "commit", "-q", "-m", "a")
	sh(path, "push", "-q", "origin", "task/1-x")
	// The pull request is squash-merged and its branch deleted; the person's repository prunes it.
	sh(work, "clone", "-q", remote, side)
	sh(side, "merge", "-q", "--squash", "origin/task/1-x")
	sh(side, "commit", "-q", "-m", "a (#1)")
	sh(side, "push", "-q", "origin", "main")
	sh(side, "push", "-q", "origin", "--delete", "task/1-x")
	sh(repo, "fetch", "-q", "--prune", "origin")
	setWorkspace(t, s, id, &taskmodel.Workspace{Mode: taskmodel.WorkspaceModeGit, Folder: repo, Path: path, State: taskmodel.WorkspaceStateActive, Git: &taskmodel.WorkspaceGit{Repository: repo, Branch: "task/1-x", BaseBranch: res.BaseBranch, BaseCommit: &res.BaseCommit}})
	if err := s.cleanupWorkspace(ctx, id); err != nil {
		t.Fatal(err)
	}
	if w := current(t, s, id).View.Workspace; w.State != taskmodel.WorkspaceStateRemoved || w.Kept != nil {
		t.Fatalf("workspace %+v", w)
	}
	if _, err := os.Stat(filepath.Dir(path)); !os.IsNotExist(err) {
		t.Fatalf("the task's worktree folder is still there: %v", err)
	}
	sh(repo, "rev-parse", "--verify", "--quiet", "refs/heads/task/1-x")
}
