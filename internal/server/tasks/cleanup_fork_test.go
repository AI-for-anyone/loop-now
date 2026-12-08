package tasks

import (
	"context"
	"encoding/json"
	"log/slog"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"

	"github.com/google/uuid"
	"loop-now/internal/server/claudecli"
	"loop-now/internal/server/executor"
	"loop-now/internal/server/taskmodel"
)

// A step in a parallel branch whose Claude Code session claude keeps under the task worktree's name: its Agent began
// the session in the task worktree before its branch started (answering an Inbox message during an earlier step), and
// claude --resume went on writing that file after the branch's worktree became its working folder. Cleanup archives
// that session and reclaims everything, also when the task worktree was already removed by hand, instead of failing
// (and retrying) forever.
func TestCleanupArchivesABranchSessionKeptUnderTheTaskWorktree(t *testing.T) {
	for _, removed := range []bool{false, true} {
		name := "worktree on disk"
		if removed {
			name = "worktree removed by hand"
		}
		t.Run(name, func(t *testing.T) {
			f, git, task := gitForkTask(t)
			projects, err := filepath.EvalSymlinks(t.TempDir())
			if err != nil {
				t.Fatal(err)
			}
			logs := &syncBuffer{}
			f.s.Log = slog.New(slog.NewTextHandler(logs, nil))
			f.s.Source.MaxSessionBytes = 1 << 16
			f.s.Source.ClaudeProjects = func(context.Context) string { return projects }
			f.s.Source.FreezeNormal = func(context.Context, uuid.UUID) error { return nil }
			instances, err := f.s.Store.TaskInstances(context.Background(), f.id)
			if err != nil {
				t.Fatal(err)
			}
			for _, inst := range instances {
				if err := os.MkdirAll(filepath.Join(f.s.Source.WorkRoot, "agents", inst.ID.String(), "workspace"), 0o700); err != nil {
					t.Fatal(err)
				}
			}
			const content = "{\"type\":\"user\",\"step\":\"server\"}\n"
			session := filepath.Join(projects, claudecli.ProjectDirName(task), uuid.NewString()+".jsonl")
			var server uuid.UUID
			f.begin(t, func(ctx context.Context, n taskmodel.NodeRun, r taskmodel.Record) (*string, string, bool) {
				switch n.StepID {
				case "server":
					if got := instanceWorkspace(&r, n.AgentID); got != task+"--server" {
						t.Errorf("the server branch works in %s", got)
					}
					server = n.RuntimeID
					if err := os.MkdirAll(filepath.Dir(session), 0o700); err != nil {
						t.Error(err)
					}
					if err := os.WriteFile(session, []byte(content), 0o600); err != nil {
						t.Error(err)
					}
					if err := f.s.Store.RecordTaskSession(ctx, n.RuntimeID, session); err != nil {
						t.Error(err)
					}
				case "verify":
					if removed {
						if out, err := exec.Command(git, "-C", r.View.Workspace.Git.Repository, "worktree", "remove", "--force", task).CombinedOutput(); err != nil {
							t.Errorf("git worktree remove: %v %s", err, out)
						}
					}
				}
				return exits(n.StepID), executor.OutcomeCompleted, true
			})
			eventually(t, func() bool {
				c := f.record(t).View.Cleanup
				return c == "archived" || c == "failed"
			})
			if c := f.record(t).View.Cleanup; c != "archived" {
				t.Fatalf("cleanup %s; log:\n%s", c, logs.String())
			}
			if strings.Contains(logs.String(), "task cleanup failed") {
				t.Fatalf("cleanup failed first:\n%s", logs.String())
			}
			var data []byte
			if err := f.s.Store.Pool.QueryRow(context.Background(), `SELECT b.data FROM task_archives a JOIN blobs b ON b.sha256=a.blob_sha256 WHERE a.runtime_id=$1`, server).Scan(&data); err != nil {
				t.Fatal(err)
			}
			var archived struct {
				State   string
				Session []byte
			}
			if err := json.Unmarshal(data, &archived); err != nil || archived.State != "active" || string(archived.Session) != content {
				t.Fatalf("archive of the server step: %s %v", data, err)
			}
			for _, inst := range instances {
				if _, err := os.Stat(filepath.Join(f.s.Source.WorkRoot, "agents", inst.ID.String())); !os.IsNotExist(err) {
					t.Fatalf("the directory of instance %s is still there: %v", inst.AgentName, err)
				}
			}
			if _, err := os.Stat(filepath.Dir(task)); !os.IsNotExist(err) {
				t.Fatalf("the task's worktree folder is still there: %v", err)
			}
		})
	}
}
