package local

import (
	"bufio"
	"encoding/json"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"github.com/google/uuid"

	"loop-now/internal/server/agentconfig"
	"loop-now/internal/server/executor"
)

// samePlace reports whether two paths name the same folder (a temporary folder may be reached through a symlink).
func samePlace(a, b string) bool {
	if a == b {
		return true
	}
	ra, errA := filepath.EvalSymlinks(a)
	rb, errB := filepath.EvalSymlinks(b)
	return errA == nil && errB == nil && ra == rb
}

// sessionHeader reads the header line of a Pi session file.
func sessionHeader(t *testing.T, file string) (cwd, parent string) {
	t.Helper()
	f, err := os.Open(file)
	if err != nil {
		t.Fatal(err)
	}
	defer f.Close()
	line, err := bufio.NewReader(f).ReadBytes('\n')
	if err != nil {
		t.Fatalf("read the header of %s: %v", file, err)
	}
	var h struct {
		Type          string `json:"type"`
		Cwd           string `json:"cwd"`
		ParentSession string `json:"parentSession"`
	}
	if err := json.Unmarshal(line, &h); err != nil || h.Type != "session" {
		t.Fatalf("header of %s: %q %v", file, line, err)
	}
	return h.Cwd, h.ParentSession
}

// replyCwd runs a turn asking Pi where it works and returns the folder it names.
func replyCwd(t *testing.T, h *harness, id uuid.UUID) string {
	t.Helper()
	res, _ := h.exec(id, "!cwd")
	if res.Outcome != executor.OutcomeCompleted || !strings.HasPrefix(res.Text, "cwd=") {
		t.Fatalf("turn: %+v", res)
	}
	return strings.TrimPrefix(res.Text, "cwd=")
}

// A Pi Agent with a working folder runs Pi there, as the other runtimes run in it: Pi reads that folder's own entry
// files itself (no --no-context-files), the prompt says where the Agent works, and the Agent's own entry file, which
// Pi no longer finds in its working directory, is put into the prompt.
func TestPiWorkingFolderIsCwd(t *testing.T) {
	dir := t.TempDir()
	if err := os.WriteFile(filepath.Join(dir, "AGENTS.md"), []byte("Rules of the picked folder."), 0o600); err != nil {
		t.Fatal(err)
	}
	h := newHarness(t, func(o *Options) { o.ContextDir = t.TempDir() }, "")
	dumpPath := filepath.Join(t.TempDir(), "dump.json")
	h.env["FAKEPI_DUMP"] = dumpPath
	id := h.agent(func(s *agentconfig.Snapshot) { s.WorkingDirectory = dir })
	ws := h.e.dirs(id).workspace
	if err := os.MkdirAll(ws, 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(ws, "AGENTS.md"), []byte("Always answer in haiku."), 0o600); err != nil {
		t.Fatal(err)
	}
	if got := replyCwd(t, h, id); !samePlace(got, dir) {
		t.Fatalf("Pi works in %q, want %q", got, dir)
	}
	d := readDump(t, dumpPath)
	if !samePlace(d.Cwd, dir) {
		t.Fatalf("Pi started in %q, want %q", d.Cwd, dir)
	}
	if slices.Contains(d.Args, "--no-context-files") {
		t.Fatalf("Pi reads the picked folder's entry files itself: %v", d.Args)
	}
	if !strings.Contains(d.SystemPrompt, "Your working directory: "+dir+", a folder on this computer the person picked.") {
		t.Fatalf("the prompt says where the Agent works:\n%s", d.SystemPrompt)
	}
	if !strings.Contains(d.SystemPrompt, "Always answer in haiku.") || strings.Contains(d.SystemPrompt, "Rules of the picked folder.") {
		t.Fatalf("the prompt carries the Agent's own entry, and Pi reads the picked folder's:\n%s", d.SystemPrompt)
	}
	if cwd, _ := sessionHeader(t, h.sessionFile(id)); !samePlace(cwd, dir) {
		t.Fatalf("the session works in %q, want %q", cwd, dir)
	}

	// A working folder that is gone fails the start with the reason, as for the other runtimes.
	gone := filepath.Join(t.TempDir(), "gone")
	other := h.agent(func(s *agentconfig.Snapshot) { s.WorkingDirectory = gone })
	res, _ := h.exec(other, "hello")
	if res.Outcome != executor.OutcomeFailed || res.ErrorCode != executor.ErrRuntimeStartFailed || !strings.Contains(res.ErrorMessage, gone) {
		t.Fatalf("a working folder that is gone: %+v", res)
	}
}

// Pi resumes a session in the folder the session was started in, not where Pi starts (Pi 1.7.0). When the Agent's
// working folder changes, its conversation is forked into the new folder, and later starts in that folder resume the
// fork; going back to the Agent's own folder forks it back.
func TestPiMovesTheConversationToANewWorkingFolder(t *testing.T) {
	dir := t.TempDir()
	h := newHarness(t, nil, "")
	dumpPath := filepath.Join(t.TempDir(), "dump.json")
	h.env["FAKEPI_DUMP"] = dumpPath
	id := h.agent(nil)
	ws := h.e.dirs(id).workspace
	if got := replyCwd(t, h, id); !samePlace(got, ws) {
		t.Fatalf("Pi works in %q, want its own folder %q", got, ws)
	}
	first := h.sessionFile(id)

	h.src.update(id, func(s *agentconfig.Snapshot) { s.WorkingDirectory = dir })
	if got := replyCwd(t, h, id); !samePlace(got, dir) {
		t.Fatalf("after picking a folder Pi works in %q, want %q", got, dir)
	}
	moved := h.sessionFile(id)
	if moved == first || argValue(readDump(t, dumpPath).Args, "--fork") != first {
		t.Fatalf("the conversation is forked into the folder: recorded %q (was %q), args %v", moved, first, readDump(t, dumpPath).Args)
	}
	if cwd, parent := sessionHeader(t, moved); !samePlace(cwd, dir) || parent != first {
		t.Fatalf("the fork works in %q (parent %q)", cwd, parent)
	}

	// Another start in the same folder resumes the fork.
	h.src.update(id, func(s *agentconfig.Snapshot) { s.Prompt = "restart" })
	if got := replyCwd(t, h, id); !samePlace(got, dir) {
		t.Fatalf("after a restart Pi works in %q, want %q", got, dir)
	}
	if args := readDump(t, dumpPath).Args; argValue(args, "--session") != moved || slices.Contains(args, "--fork") || h.sessionFile(id) != moved {
		t.Fatalf("the same folder resumes the session: %v, recorded %q", args, h.sessionFile(id))
	}

	// Clearing the folder brings the conversation back to the Agent's own folder.
	h.src.update(id, func(s *agentconfig.Snapshot) { s.WorkingDirectory = "" })
	if got := replyCwd(t, h, id); !samePlace(got, ws) {
		t.Fatalf("after clearing the folder Pi works in %q, want %q", got, ws)
	}
	if back := h.sessionFile(id); back == moved || argValue(readDump(t, dumpPath).Args, "--fork") != moved {
		t.Fatalf("the conversation is forked back: recorded %q", back)
	}
}

// A picked folder that was removed after the session started there still lets the conversation go on elsewhere: Pi
// would refuse to resume a session whose folder is gone, so it is forked into the folder the Agent works in now.
func TestPiSessionFolderGone(t *testing.T) {
	dir := filepath.Join(t.TempDir(), "picked")
	if err := os.Mkdir(dir, 0o700); err != nil {
		t.Fatal(err)
	}
	h := newHarness(t, nil, "")
	id := h.agent(func(s *agentconfig.Snapshot) { s.WorkingDirectory = dir })
	if got := replyCwd(t, h, id); !samePlace(got, dir) {
		t.Fatalf("Pi works in %q, want %q", got, dir)
	}
	if err := os.RemoveAll(dir); err != nil {
		t.Fatal(err)
	}
	h.src.update(id, func(s *agentconfig.Snapshot) { s.WorkingDirectory = "" })
	if got := replyCwd(t, h, id); !samePlace(got, h.e.dirs(id).workspace) {
		t.Fatalf("Pi works in %q, want its own folder", got)
	}
}

// A task step of a Pi Agent that has a working folder works where the other runtimes' steps work: in the task's
// worktree when the task has one (the regular conversation, started in the picked folder, is forked there), else in
// the step's own copy of the Agent's folder, never in the picked folder.
func TestPiTaskStepWithAWorkingFolder(t *testing.T) {
	picked, worktree := t.TempDir(), t.TempDir()
	h := newHarness(t, nil, "")
	regular := h.agent(func(s *agentconfig.Snapshot) { s.WorkingDirectory = picked })
	if got := replyCwd(t, h, regular); !samePlace(got, picked) {
		t.Fatalf("the regular conversation works in %q", got)
	}
	baseline := h.sessionFile(regular)

	step := h.agent(func(s *agentconfig.Snapshot) {
		taskStep(worktree)(s)
		s.WorkingDirectory, s.ForkSessionFile = picked, baseline
	})
	if got := replyCwd(t, h, step); !samePlace(got, worktree) {
		t.Fatalf("the step works in %q, want the worktree %q", got, worktree)
	}
	if cwd, parent := sessionHeader(t, h.sessionFile(step)); !samePlace(cwd, worktree) || parent != baseline {
		t.Fatalf("the step's session works in %q (parent %q)", cwd, parent)
	}

	plain := h.agent(func(s *agentconfig.Snapshot) {
		s.WorkingDirectory, s.TaskID, s.ConfigurationAgentID = picked, uuid.New(), uuid.New()
	})
	if got := replyCwd(t, h, plain); !samePlace(got, h.e.dirs(plain).workspace) {
		t.Fatalf("a step without a worktree works in %q, want its own folder", got)
	}
}
