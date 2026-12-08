package tasks

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"io/fs"
	"os"
	"path/filepath"
	"strings"
	"time"

	"github.com/google/uuid"
	"loop-now/internal/server/agentruntime"
	"loop-now/internal/server/claudecli"
	"loop-now/internal/server/store"
	"loop-now/internal/server/taskmodel"
	"loop-now/internal/server/taskruntime"
)

// A failed cleanup waits before it is tried again: a minute after the first failure, doubling, at most an hour.
const (
	cleanupRetryFirst = time.Minute
	cleanupRetryMax   = time.Hour
)

// cleanupRetry is when an ended task whose cleanup failed may be tried again, the wait that led there, and the reason
// it last failed. It is kept in memory only: after a restart a failed cleanup is tried at the first reconcile, then
// waits from the first delay again.
type cleanupRetry struct {
	due    time.Time
	delay  time.Duration
	reason string
}

// nextCleanupDelay is the wait after a failure that followed a wait of d (0 for the first failure).
func nextCleanupDelay(d time.Duration) time.Duration {
	if d <= 0 {
		return cleanupRetryFirst
	}
	return min(2*d, cleanupRetryMax)
}

func (s *Service) clock() time.Time {
	if s.now != nil {
		return s.now()
	}
	return time.Now()
}

// cleanupDue reports whether an ended task with this cleanup state has cleanup to do now: a pending or failed one,
// unless it failed in this process and its wait is not over (a failed one that failed before this process started is
// due at once).
func (s *Service) cleanupDue(id uuid.UUID, state string) bool {
	if state != "pending" && state != "failed" {
		return false
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	r, ok := s.cleanupRetries[id]
	return !ok || !s.clock().Before(r.due)
}

// needsDrive reports whether reconcile starts the task's driver: a task that has not ended always; an ended one only
// when its cleanup is due.
func (s *Service) needsDrive(t store.TaskCleanupState) bool {
	return !t.Ended || s.cleanupDue(t.ID, t.Cleanup)
}

// cleanUp runs the cleanup of ended task id when it is due. A failure is not the driver's error: the cleanup waits
// before the next try (nextCleanupDelay), and is logged once for each new reason.
func (s *Service) cleanUp(ctx context.Context, id uuid.UUID, state string) error {
	if !s.cleanupDue(id, state) {
		return nil
	}
	err := s.cleanup(ctx, id)
	if err != nil && ctx.Err() != nil {
		return ctx.Err()
	}
	s.mu.Lock()
	r, failed := s.cleanupRetries[id]
	if err == nil {
		delete(s.cleanupRetries, id)
		s.mu.Unlock()
		if failed && s.Log != nil {
			s.Log.Info("task cleanup finished after failing earlier", "task_id", id)
		}
		return nil
	}
	reason := err.Error()
	changed := reason != r.reason
	r.delay = nextCleanupDelay(r.delay)
	r.due = s.clock().Add(r.delay)
	r.reason = reason
	if s.cleanupRetries == nil {
		s.cleanupRetries = map[uuid.UUID]cleanupRetry{}
	}
	s.cleanupRetries[id] = r
	s.mu.Unlock()
	if changed && s.Log != nil {
		s.Log.Warn("task cleanup failed; it is tried again later, waiting longer each time (at most an hour)", "task_id", id, "reason", reason)
	}
	return nil
}

// cleanup first persists each instance's full session and then reclaims the directories. When archiving fails, all
// directories are kept for a retry.
func (s *Service) cleanup(ctx context.Context, id uuid.UUID) (err error) {
	defer func() {
		if err != nil && ctx.Err() == nil {
			_, _ = s.Store.MutateTask(ctx, id, nil, func(m *store.TaskMutation) (any, error) {
				if m.Record.View.Cleanup == "failed" {
					m.Unchanged()
					return nil, nil
				}
				m.Record.View.Cleanup = "failed"
				return nil, nil
			})
		}
	}()
	if s.Source == nil || s.Source.FreezeNormal == nil {
		return errors.New("the task archiver is not configured")
	}
	instances, err := s.Store.TaskInstances(ctx, id)
	if err != nil {
		return err
	}
	record, err := s.Store.GetTask(ctx, id)
	if err != nil {
		return err
	}
	folders := s.Source.taskFolders(record)
	for _, inst := range instances {
		if inst.Retired {
			continue
		}
		if err = s.Source.FreezeNormal(ctx, inst.ID); err != nil {
			return err
		}
		rows, e := s.Store.Pool.Query(ctx, `SELECT id FROM task_turns WHERE runtime_id=$1 AND status IN ('starting','running','aborting')`, inst.ID)
		if e != nil {
			return e
		}
		turns := []uuid.UUID{}
		for rows.Next() {
			var turn uuid.UUID
			if e = rows.Scan(&turn); e != nil {
				rows.Close()
				return e
			}
			turns = append(turns, turn)
		}
		e = rows.Err()
		rows.Close()
		if e != nil {
			return e
		}
		for _, turn := range turns {
			old, e := s.Store.TaskTurn(ctx, turn)
			if e != nil {
				return e
			}
			if _, e = s.Store.UpdateTaskTurn(ctx, id, turn, "interrupted", old.Reply, nil, nil); e != nil {
				return e
			}
		}

		var exists bool
		if err = s.Store.Pool.QueryRow(ctx, `SELECT EXISTS(SELECT 1 FROM task_archives WHERE runtime_id=$1)`, inst.ID).Scan(&exists); err != nil {
			return err
		}
		if exists {
			continue
		}
		data, e := s.Source.archiveSession(ctx, inst, folders)
		if e != nil {
			return e
		}
		sha, e := s.Store.PutBlob(ctx, data)
		if e != nil {
			return e
		}
		_, e = s.Store.Pool.Exec(ctx, `INSERT INTO task_archives(runtime_id,blob_sha256) VALUES($1,$2) ON CONFLICT DO NOTHING`, inst.ID, sha)
		if e != nil {
			return e
		}
	}
	// All sessions are on disk now; if any later step fails, it can be retried from the database archive.
	for _, inst := range instances {
		if inst.Retired {
			continue
		}
		if err = s.Executor.Release(ctx, inst.ID); err != nil {
			return err
		}
		root, err := os.OpenRoot(s.Source.WorkRoot)
		if err != nil {
			return err
		}
		err = root.RemoveAll(filepath.Join("agents", inst.ID.String()))
		root.Close()
		if err != nil {
			return err
		}
		_, err = s.Store.Pool.Exec(ctx, `UPDATE task_instances SET retired=true WHERE id=$1`, inst.ID)
		if err != nil {
			return err
		}
		_, err = s.Store.Pool.Exec(ctx, `UPDATE agent_tokens SET revoked_at=coalesce(revoked_at,now()) WHERE runtime_id=$1`, inst.ID)
		if err != nil {
			return err
		}
	}
	// Every step has been released: what Claude Code keeps for the worktrees (the steps' session records, archived
	// above) belongs to this task alone.
	if s.Source.PurgeClaudeFolder != nil {
		for _, folder := range folders {
			if e := s.Source.PurgeClaudeFolder(ctx, folder); e != nil && s.Log != nil {
				s.Log.Warn("could not clean up Claude Code's data for the task's worktree", "task_id", id, "error", e)
			}
		}
	}
	if err = s.cleanupWorkspace(ctx, id); err != nil {
		return err
	}
	root, err := os.OpenRoot(s.Source.WorkRoot)
	if err != nil {
		return err
	}
	err = root.RemoveAll(filepath.Join("task-baselines", id.String()))
	root.Close()
	if err != nil {
		return err
	}
	_, err = s.Store.MutateTask(ctx, id, nil, func(m *store.TaskMutation) (any, error) {
		if !m.Record.Ended() {
			return nil, errors.New("only ended tasks can be cleaned up")
		}
		m.Record.View.Cleanup = "archived"
		return nil, nil
	})
	return err
}

// taskFolders are the folders of the task's workspace its steps can have worked in: the task's worktree or copy and
// every branch's, only those under Loop Now's worktree folder; none for a task without a workspace.
func (s *Source) taskFolders(r taskmodel.Record) []string {
	w := r.View.Workspace
	if w == nil || !within(s.WorktreeRoot(), w.Path) {
		return nil
	}
	folders := []string{w.Path}
	for _, b := range w.Branches {
		if within(s.WorktreeRoot(), b.Path) {
			folders = append(folders, b.Path)
		}
	}
	return folders
}

// errSessionGone is a recorded session file that is not on disk any more (removed by a person, or by the runtime's own
// clean-up of old sessions): nothing brings it back.
var errSessionGone = errors.New("the task session file is not on disk any more")

// archiveSession reads a task instance's session for archiving: Pi's is in the instance's own sessions directory;
// Claude Code's is the one <session ID>.jsonl that claude left for this instance's workspace or for one of the task's
// folders (taskFolders): a step keeps the session it began in one folder when it goes on in another, for example a
// branch's step that began it in the task's worktree before its branch started. Only the instance's own recorded file,
// in the subdirectory of claude's session record directory that corresponds to one of these folders, is accepted; the
// task's other steps keep theirs beside it. A runtime that keeps its sessions itself (Codex) is not read: the archive
// records its runtime and session reference, and the runtime keeps the session (the executor archives it there when the
// instance is released). A session the runtime found gone (state "missing") does not fail the archive: it is archived
// with state "missing" and the session content when the recorded file can still be read, none otherwise; nor does a
// recorded file that is not on disk any more: it is archived with state "missing" and no content.
func (s *Source) archiveSession(ctx context.Context, inst store.TaskInstance, folders []string) ([]byte, error) {
	if runtime := s.keptSessionRuntime(inst); runtime != "" {
		return json.Marshal(struct {
			RuntimeID  uuid.UUID `json:"runtimeId"`
			State      string    `json:"state"`
			Runtime    string    `json:"runtime"`
			SessionRef string    `json:"sessionRef"`
			Session    []byte    `json:"session"`
		}{inst.ID, inst.SessionState, runtime, *inst.SessionFile, nil})
	}
	state := inst.SessionState
	data, err := s.readSession(ctx, inst, folders)
	if err != nil {
		if state != "missing" && !errors.Is(err, errSessionGone) {
			return nil, err
		}
		// The session is gone and nothing brings it back, so keeping the instance's directory for a repair would only
		// block the cleanup forever: the directory holds what Loop Now generated for the runtime and the instance's
		// copy of its Agent folder, which a cleanup always removes. The archive records the session as missing,
		// without its content.
		data, state = nil, "missing"
	}
	return json.Marshal(struct {
		RuntimeID uuid.UUID `json:"runtimeId"`
		State     string    `json:"state"`
		Session   []byte    `json:"session"`
	}{inst.ID, state, data})
}

// readSession reads and checks the session file the instance recorded, if any (see archiveSession). A recorded file
// that is not on disk any more is errSessionGone.
func (s *Source) readSession(ctx context.Context, inst store.TaskInstance, folders []string) ([]byte, error) {
	var data []byte
	if inst.SessionFile != nil {
		base := filepath.Join(s.WorkRoot, "agents", inst.ID.String(), "sessions")
		rel, err := filepath.Rel(base, *inst.SessionFile)
		if err != nil || rel == ".." || strings.HasPrefix(rel, ".."+string(filepath.Separator)) || filepath.IsAbs(rel) {
			base, rel = s.claudeInstanceSession(ctx, inst, *inst.SessionFile, folders)
			if base == "" {
				return nil, errors.New("the task session is not in the instance's directory")
			}
		}
		root, err := os.OpenRoot(base)
		if errors.Is(err, fs.ErrNotExist) {
			return nil, errSessionGone
		} else if err != nil {
			return nil, err
		}
		defer root.Close()
		info, err := root.Lstat(rel)
		if errors.Is(err, fs.ErrNotExist) {
			return nil, errSessionGone
		} else if err != nil || !info.Mode().IsRegular() {
			return nil, errors.New("the task session is not a regular file")
		}
		f, err := root.Open(rel)
		if err != nil {
			return nil, err
		}
		defer f.Close()
		data, err = io.ReadAll(io.LimitReader(f, s.MaxSessionBytes+1))
		if err != nil || int64(len(data)) > s.MaxSessionBytes {
			return nil, errors.New("the task session cannot be read or exceeds the archive size limit")
		}
		if len(strings.TrimSpace(string(data))) == 0 {
			return nil, errors.New("the task session is empty")
		}
		for _, line := range strings.Split(strings.TrimSpace(string(data)), "\n") {
			if !json.Valid([]byte(line)) {
				return nil, errors.New("the task session contains incomplete records")
			}
		}
	}
	return data, nil
}

// keptSessionRuntime returns the instance's runtime when that runtime keeps its sessions itself and the instance has a
// session; otherwise empty.
func (s *Source) keptSessionRuntime(inst store.TaskInstance) string {
	if inst.SessionFile == nil || s.KeepsSessions == nil {
		return ""
	}
	snap, err := taskruntime.Decode(inst.Snapshot)
	if err != nil {
		return ""
	}
	runtime := agentruntime.ForProvider(snap.Configuration().Provider).ID
	if !s.KeepsSessions(runtime) {
		return ""
	}
	return runtime
}

// claudeInstanceSession decides whether file is a session record claude left for this task instance's workspace, or
// for one of the task's folders (folders, see taskFolders): if so it returns the session record directory and the
// relative path, otherwise both are empty. file is the instance's own recorded session, never another step's. A
// folder that is not on disk any more (a worktree removed by hand) still has its names (claudecli.ProjectDirNames).
func (s *Source) claudeInstanceSession(ctx context.Context, inst store.TaskInstance, file string, folders []string) (string, string) {
	if s.ClaudeProjects == nil {
		return "", ""
	}
	projects := s.ClaudeProjects(ctx)
	if projects == "" || !claudecli.InProjects(projects, file) {
		return "", ""
	}
	if inst.SessionFile == nil || *inst.SessionFile != file {
		return "", ""
	}
	owned := false
	for _, folder := range append([]string{filepath.Join(s.WorkRoot, "agents", inst.ID.String(), "workspace")}, folders...) {
		for _, name := range claudecli.ProjectDirNames(folder) {
			owned = owned || filepath.Dir(file) == filepath.Join(projects, name)
		}
	}
	if !owned {
		return "", ""
	}
	rel, err := filepath.Rel(projects, file)
	if err != nil {
		return "", ""
	}
	return projects, rel
}
