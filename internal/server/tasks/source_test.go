package tasks

import (
	"bytes"
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"testing"

	"github.com/google/uuid"
	"loop-now/internal/server/claudecli"
	"loop-now/internal/server/store"
)

// The baseline a task instance forks from is written to the platform's own task-baselines/<task>/<Agent>.jsonl as a
// copy of what the runtime's driver read (ending in one newline); a later change to the source does not reach it. What
// the drivers accept is tested in executor/local (fork_baseline_test.go).
func TestWriteBaseline(t *testing.T) {
	src := &Source{WorkRoot: t.TempDir(), MaxSessionBytes: 4096}
	inst := store.TaskInstance{ID: uuid.New(), AgentID: uuid.New(), TaskID: uuid.New()}
	valid := []byte("{\"type\":\"session\",\"id\":\"fixture\"}\n{\"type\":\"message\",\"id\":\"m\"}\n")
	read := bytes.Clone(valid)
	target, e := src.writeBaseline(inst, read)
	if e != nil || filepath.Dir(target) != filepath.Join(src.WorkRoot, "task-baselines", inst.TaskID.String()) || filepath.Base(target) != inst.AgentID.String()+".jsonl" {
		t.Fatal("baseline target", target, e)
	}
	copy, e := os.ReadFile(target)
	if e != nil || !bytes.Equal(copy, valid) {
		t.Fatal("baseline copy differs", e)
	}
	copy[0] = 'x'
	read[0] = 'x'
	if again, _ := os.ReadFile(target); !bytes.Equal(again, valid) {
		t.Fatal("baseline aliases source")
	}
}

// Archiving a task instance's session: Claude Code's session record is in claude's session record directory, and only
// that file in the subdirectory corresponding to this instance's workspace is accepted.
func TestArchiveClaudeSession(t *testing.T) {
	work, projects := t.TempDir(), t.TempDir()
	src := &Source{WorkRoot: work, MaxSessionBytes: 1 << 10, ClaudeProjects: func(context.Context) string { return projects }}
	inst := store.TaskInstance{ID: uuid.New(), TaskID: uuid.New(), AgentID: uuid.New(), SessionState: "active"}
	workspace := filepath.Join(work, "agents", inst.ID.String(), "workspace")
	if err := os.MkdirAll(workspace, 0o700); err != nil {
		t.Fatal(err)
	}
	write := func(dir string) string {
		p := filepath.Join(projects, dir, uuid.NewString()+".jsonl")
		_ = os.MkdirAll(filepath.Dir(p), 0o700)
		_ = os.WriteFile(p, []byte("{\"type\":\"user\"}\n"), 0o600)
		return p
	}
	own := write(claudecli.ProjectDirName(workspace))
	inst.SessionFile = &own
	data, err := src.archiveSession(context.Background(), inst, nil)
	var archived struct {
		Session []byte `json:"session"`
	}
	if err != nil || json.Unmarshal(data, &archived) != nil || string(archived.Session) != "{\"type\":\"user\"}\n" {
		t.Fatalf("archive: %s %v", data, err)
	}
	// Also accepted when claude encodes the working directory path as is (not verified on Windows).
	if names := claudecli.ProjectDirNames(workspace); len(names) > 1 {
		raw := write(names[1])
		inst.SessionFile = &raw
		if _, err := src.archiveSession(context.Background(), inst, nil); err != nil {
			t.Fatalf("session record with the path encoded as is: %v", err)
		}
	}
	other := write("-some-other-workspace")
	inst.SessionFile = &other
	if _, err := src.archiveSession(context.Background(), inst, nil); err == nil {
		t.Fatal("a session record from another workspace must not be archived for this instance")
	}
}

// In a task with a worktree, Claude Code keeps every step's session under the worktree's name: each instance's
// archive takes its own recorded file there, and the worktree's folder is accepted only for that task.
func TestArchiveClaudeSessionInTheWorktree(t *testing.T) {
	work, projects := t.TempDir(), t.TempDir()
	src := &Source{WorkRoot: work, MaxSessionBytes: 1 << 10, ClaudeProjects: func(context.Context) string { return projects }}
	worktree := filepath.Join(work, "worktrees", uuid.NewString(), "app")
	if err := os.MkdirAll(worktree, 0o700); err != nil {
		t.Fatal(err)
	}
	record := func(content string) string {
		p := filepath.Join(projects, claudecli.ProjectDirName(worktree), uuid.NewString()+".jsonl")
		_ = os.MkdirAll(filepath.Dir(p), 0o700)
		_ = os.WriteFile(p, []byte(content+"\n"), 0o600)
		return p
	}
	first, second := record(`{"step":"implement"}`), record(`{"step":"verify"}`)
	for file, want := range map[string]string{first: `{"step":"implement"}`, second: `{"step":"verify"}`} {
		inst := store.TaskInstance{ID: uuid.New(), TaskID: uuid.New(), AgentID: uuid.New(), SessionState: "active", SessionFile: &file}
		data, err := src.archiveSession(context.Background(), inst, []string{worktree})
		var archived struct {
			Session []byte `json:"session"`
		}
		if err != nil || json.Unmarshal(data, &archived) != nil || string(archived.Session) != want+"\n" {
			t.Fatalf("archive of %s: %s %v", file, data, err)
		}
		if _, err := src.archiveSession(context.Background(), inst, nil); err == nil {
			t.Fatal("without the task's worktree, a record under its name is not this instance's")
		}
	}
}

// A step of a parallel branch can keep its Claude Code session under the task worktree's name (it began the session
// there before its branch started) or under its branch's: the archive accepts the instance's own recorded file under
// any of the task's folders, never one under another task's.
func TestArchiveClaudeSessionOfABranchStep(t *testing.T) {
	work, projects := t.TempDir(), t.TempDir()
	src := &Source{WorkRoot: work, MaxSessionBytes: 1 << 10, ClaudeProjects: func(context.Context) string { return projects }}
	task := filepath.Join(work, "worktrees", uuid.NewString(), "app")
	folders := []string{task, task + "--server", task + "--web"}
	for _, folder := range folders {
		if err := os.MkdirAll(folder, 0o700); err != nil {
			t.Fatal(err)
		}
	}
	record := func(folder string) string {
		p := filepath.Join(projects, claudecli.ProjectDirName(folder), uuid.NewString()+".jsonl")
		_ = os.MkdirAll(filepath.Dir(p), 0o700)
		_ = os.WriteFile(p, []byte("{\"type\":\"user\"}\n"), 0o600)
		return p
	}
	inst := store.TaskInstance{ID: uuid.New(), TaskID: uuid.New(), AgentID: uuid.New(), SessionState: "active"}
	for _, folder := range folders {
		file := record(folder)
		inst.SessionFile = &file
		if _, err := src.archiveSession(context.Background(), inst, folders); err != nil {
			t.Fatalf("session under %s: %v", folder, err)
		}
	}
	other := record(filepath.Join(work, "worktrees", uuid.NewString(), "app"))
	inst.SessionFile = &other
	if _, err := src.archiveSession(context.Background(), inst, folders); err == nil {
		t.Fatal("a session under another task's worktree must not be archived for this instance")
	}
}

// A worktree removed from disk keeps the name claude gave it while it existed, also when the path to it goes through a
// symlink (claude records the resolved path): its step's session is still archived.
func TestArchiveClaudeSessionOfARemovedWorktree(t *testing.T) {
	real, projects := t.TempDir(), t.TempDir()
	work := filepath.Join(t.TempDir(), "work")
	if err := os.Symlink(real, work); err != nil {
		t.Skip("symlinks are not available here:", err)
	}
	src := &Source{WorkRoot: work, MaxSessionBytes: 1 << 10, ClaudeProjects: func(context.Context) string { return projects }}
	task := filepath.Join(work, "worktrees", uuid.NewString(), "app")
	if err := os.MkdirAll(task, 0o700); err != nil {
		t.Fatal(err)
	}
	file := filepath.Join(projects, claudecli.ProjectDirName(task), uuid.NewString()+".jsonl")
	_ = os.MkdirAll(filepath.Dir(file), 0o700)
	_ = os.WriteFile(file, []byte("{\"type\":\"user\"}\n"), 0o600)
	if err := os.RemoveAll(task); err != nil {
		t.Fatal(err)
	}
	inst := store.TaskInstance{ID: uuid.New(), TaskID: uuid.New(), AgentID: uuid.New(), SessionState: "active", SessionFile: &file}
	if _, err := src.archiveSession(context.Background(), inst, []string{task}); err != nil {
		t.Fatalf("session of the removed worktree: %v", err)
	}
}

// A recorded session file that is not on disk any more cannot come back: it is archived as missing, without content,
// instead of failing the cleanup forever. Claude Code's and Pi's alike.
func TestArchiveGoneSessionAsMissing(t *testing.T) {
	work, projects := t.TempDir(), t.TempDir()
	src := &Source{WorkRoot: work, MaxSessionBytes: 1 << 10, ClaudeProjects: func(context.Context) string { return projects }}
	task := filepath.Join(work, "worktrees", uuid.NewString(), "app")
	if err := os.MkdirAll(task, 0o700); err != nil {
		t.Fatal(err)
	}
	inst := store.TaskInstance{ID: uuid.New(), TaskID: uuid.New(), AgentID: uuid.New(), SessionState: "active"}
	for _, file := range []string{
		filepath.Join(projects, claudecli.ProjectDirName(task), uuid.NewString()+".jsonl"),
		filepath.Join(work, "agents", inst.ID.String(), "sessions", "session.jsonl"),
	} {
		inst.SessionFile = &file
		data, err := src.archiveSession(context.Background(), inst, []string{task})
		var archived struct {
			State   string
			Session []byte
		}
		if err != nil || json.Unmarshal(data, &archived) != nil || archived.State != "missing" || archived.Session != nil {
			t.Fatalf("archive of %s: %s %v", file, data, err)
		}
	}
}
