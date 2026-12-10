package httpapi_test

import (
	"encoding/json"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"

	"loop-now/internal/server/apitypes"
	"loop-now/internal/server/tasks"
)

// checkReadOnlyRawFolder writes a small site into dir and checks that the raw view at base serves it as the Agent
// folder's raw view does, sandboxed, and keeps every path rule: nothing missing, no directory, nothing over the limit,
// no way out through a symlink or "..".
func checkReadOnlyRawFolder(t *testing.T, e *env, base, dir string) {
	t.Helper()
	write := func(rel, body string) {
		t.Helper()
		p := filepath.Join(dir, rel)
		if err := os.MkdirAll(filepath.Dir(p), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(p, []byte(body), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	write("page.html", `<link rel="stylesheet" href="sub/style.css">`)
	write("sub/style.css", "body{color:red}")
	write("big.txt", strings.Repeat("t", 2048)) // the test limit (textEdit.maxBytes) is 1024

	write("前端 清单.md", "# 清单") // check-english: zh (a Chinese file name with a space, as Agents write them)
	outside := t.TempDir()
	if err := os.WriteFile(filepath.Join(outside, "secret.txt"), []byte("secret"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(filepath.Join(outside, "secret.txt"), filepath.Join(dir, "escape.txt")); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(outside, filepath.Join(dir, "away")); err != nil {
		t.Fatal(err)
	}

	code, body, h := e.do("GET", base+"/raw/page.html", nil)
	if code != 200 || h.Get("Content-Type") != "text/html; charset=utf-8" || !strings.Contains(string(body), "sub/style.css") {
		t.Fatalf("%s page: %d %q %v", base, code, body, h)
	}
	checkRawHeaders(t, base+" page", h)
	for _, c := range []struct {
		path string
		code int
		hdr  []string
	}{
		{"missing.html", 404, nil},
		{"sub", 422, nil},
		{"escape.txt", 422, nil},
		{"away%2Fsecret.txt", 422, nil},
		{"big.txt", 413, nil},
		{"sub%2F..%2F..%2Fsecret.txt", 422, invalid},
		{"%2Fetc%2Fpasswd", 422, invalid},
	} {
		code, out, h := e.do("GET", base+"/raw/"+c.path, nil, c.hdr...)
		if code != c.code {
			t.Errorf("%s %s: want %d, got %d: %s", base, c.path, c.code, code, out)
		}
		checkRawHeaders(t, base+" "+c.path, h)
		if strings.Contains(string(out), "secret") {
			t.Errorf("%s %s: a file outside the folder was served", base, c.path)
		}
	}

	// As a browser asks: one URL segment per level, each percent-encoded.
	get := func(p string) (int, string, http.Header) {
		t.Helper()
		resp, err := http.Get(e.srv.URL + "/api/v1" + base + "/raw/" + p)
		if err != nil {
			t.Fatal(err)
		}
		defer resp.Body.Close()
		b, _ := io.ReadAll(resp.Body)
		return resp.StatusCode, string(b), resp.Header
	}
	if code, body, h := get("sub/style.css"); code != 200 || body != "body{color:red}" {
		t.Errorf("%s nested: %d %q", base, code, body)
	} else {
		checkRawHeaders(t, base+" nested", h)
	}
	if code, body, _ := get("%E5%89%8D%E7%AB%AF%20%E6%B8%85%E5%8D%95.md"); code != 200 || body != "# 清单" { // check-english: zh (the Chinese file above)
		t.Errorf("%s Chinese name with a space: %d %q", base, code, body)
	}
	if code, body, h := get("sub/%2E%2E/%2E%2E/secret.txt"); code == 200 || strings.Contains(body, "secret") {
		t.Errorf("%s encoded ..: %d %q", base, code, body)
	} else {
		checkRawHeaders(t, base+" encoded ..", h)
	}
}

// The project and global context folders tell where they are and open their files sandboxed, read only: reading
// never creates the folder.
func TestContextFolderLocationAndRawFile(t *testing.T) {
	e := newEnv(t)
	// No subtests: the env's helpers fail the parent test.
	for name, base := range map[string]string{
		"project": "/projects/" + e.dc.Project.ID.String() + "/context-folder",
		"global":  "/context-folder",
	} {
		loc := decode[apitypes.FolderLocation](t, e.expect(200, "GET", base, nil))
		if !filepath.IsAbs(loc.Path) {
			t.Fatalf("%s location: %+v", name, loc)
		}
		if name == "project" && filepath.Base(loc.Path) != e.dc.Project.ID.String() {
			t.Fatalf("the project's own folder: %+v", loc)
		}
		// Nothing on the way created the folder: the location and a missing file only read.
		e.expect(404, "GET", base+"/raw/notes.md", nil)
		if _, err := os.Stat(loc.Path); !os.IsNotExist(err) {
			t.Fatalf("%s: reading created the folder: %v", name, err)
		}
		if err := os.MkdirAll(loc.Path, 0o755); err != nil {
			t.Fatal(err)
		}
		if real, _ := filepath.EvalSymlinks(loc.Path); decode[apitypes.FolderLocation](t, e.expect(200, "GET", base, nil)).RealPath != real {
			t.Fatalf("%s: realPath should resolve symlinks to %q", name, real)
		}
		checkReadOnlyRawFolder(t, e, base, loc.Path)
		// The same file through the content endpoint the Folder page uses.
		if _, body, _ := e.do("GET", base+"/content?path=sub/style.css", nil); string(body) != "body{color:red}" {
			t.Fatalf("%s content: %q", name, body)
		}
	}
	unknown := "/projects/" + uuid.NewString() + "/context-folder"
	e.expect(404, "GET", unknown, nil)
	code, _, h := e.do("GET", unknown+"/raw/notes.md", nil)
	if code != 404 {
		t.Fatalf("unknown project: %d", code)
	}
	checkRawHeaders(t, "unknown project", h)
}

// A task step's workspace: the task's worktree or copy, or its parallel branch's own while that is there. It tells
// where it is and serves its files read only, with the same rules as the step's own folder.
func TestTaskNodeWorkspace(t *testing.T) {
	e := newEnv(t)
	e.api.Tasks = &tasks.Service{Store: e.st, Options: tasks.Options{MaxRequest: 1 << 20}}
	taskDir, branchDir := t.TempDir(), t.TempDir()
	main, inBranch, merged, other := uuid.New(), uuid.New(), uuid.New(), uuid.New()
	node := func(id uuid.UUID, branch any) map[string]any {
		return map[string]any{"id": id, "stepId": "s", "visit": 1, "attempt": 1, "agentId": uuid.New(), "agentName": "a",
			"runtimeId": uuid.New(), "status": "running", "branch": branch}
	}
	insert := func(nodes []any, workspace any) uuid.UUID {
		t.Helper()
		id := uuid.New()
		at := time.Date(2026, 12, 9, 0, 0, 0, 0, time.UTC)
		doc, _ := json.Marshal(map[string]any{"view": map[string]any{"task": map[string]any{"id": id, "projectId": e.dc.Project.ID,
			"title": "Links", "status": "running", "version": 1, "createdAt": at, "updatedAt": at}, "nodes": nodes, "workspace": workspace}})
		if _, err := e.st.Pool.Exec(t.Context(), `INSERT INTO task_records(id,project_id,status,document,version,created_at,updated_at,ended_at) VALUES($1,$2,'running',json_set($3,'$.view.task.number',(SELECT coalesce(max(number),0)+1 FROM task_records)),1,$4,$4,NULL)`,
			id, e.dc.Project.ID, json.RawMessage(doc), at); err != nil {
			t.Fatal(err)
		}
		return id
	}
	withWorkspace := insert([]any{node(main, nil), node(inBranch, "b"), node(merged, "gone")}, map[string]any{
		"mode": "copy", "folder": "/x", "path": taskDir, "state": "active", "branches": []any{
			map[string]any{"step": "b", "path": branchDir, "state": "active"},
			map[string]any{"step": "gone", "path": filepath.Join(branchDir, "removed"), "state": "removed"},
		}})
	without := insert([]any{node(other, nil)}, nil)
	at := func(task, node uuid.UUID) string {
		return "/tasks/" + task.String() + "/nodes/" + node.String() + "/workspace"
	}

	for n, want := range map[uuid.UUID]string{main: taskDir, inBranch: branchDir, merged: taskDir} {
		loc := decode[apitypes.FolderLocation](t, e.expect(200, "GET", at(withWorkspace, n), nil))
		if real, _ := filepath.EvalSymlinks(want); loc.Path != want || loc.RealPath != real {
			t.Errorf("node %s: %+v, want %q", n, loc, want)
		}
	}
	checkReadOnlyRawFolder(t, e, at(withWorkspace, main), taskDir)
	if _, body, _ := e.do("GET", at(withWorkspace, main)+"/content?path=sub/style.css", nil); string(body) != "body{color:red}" {
		t.Fatalf("content: %q", body)
	}
	e.expect(422, "GET", at(withWorkspace, main)+"/content?path=../x", nil)
	e.expect(422, "GET", at(withWorkspace, main)+"/content?path=escape.txt", nil)
	if err := os.WriteFile(filepath.Join(branchDir, "branch.txt"), []byte("in the branch"), 0o644); err != nil {
		t.Fatal(err)
	}
	if _, body, _ := e.do("GET", at(withWorkspace, inBranch)+"/raw/branch.txt", nil); string(body) != "in the branch" {
		t.Fatalf("a branch step reads its branch's copy: %q", body)
	}
	e.expect(404, "GET", at(withWorkspace, main)+"/raw/branch.txt", nil)

	// No workspace, an unknown node: 404, still sandboxed.
	e.expect(404, "GET", at(without, other), nil)
	e.expect(404, "GET", at(without, other)+"/content?path=a.txt", nil)
	for _, p := range []string{at(without, other) + "/raw/a.txt", at(withWorkspace, uuid.New()) + "/raw/a.txt"} {
		code, _, h := e.do("GET", p, nil)
		if code != 404 {
			t.Errorf("%s: %d", p, code)
		}
		checkRawHeaders(t, p, h)
	}
	// A workspace that is gone answers 404 for its files; its location is still given.
	if err := os.RemoveAll(branchDir); err != nil {
		t.Fatal(err)
	}
	e.expect(200, "GET", at(withWorkspace, inBranch), nil)
	e.expect(404, "GET", at(withWorkspace, inBranch)+"/raw/branch.txt", nil)
}

// An Agent's working folder (the folder its CLI works in) tells where it is and serves its files read only, with the
// same rules as the Agent folder; an Agent without one answers 404, still sandboxed.
func TestAgentWorkingFolder(t *testing.T) {
	e := newEnv(t)
	dir := t.TempDir()
	model := map[string]string{"provider": "anthropic", "modelId": "claude-x"}
	with := decode[apitypes.Agent](t, e.expect(201, "POST", e.agents(), map[string]any{"name": "Site", "model": model, "workingDirectory": dir}))
	without := decode[apitypes.Agent](t, e.expect(201, "POST", e.agents(), map[string]any{"name": "Plain", "model": model}))
	at := func(a uuid.UUID) string { return "/agents/" + a.String() + "/working-folder" }

	loc := decode[apitypes.FolderLocation](t, e.expect(200, "GET", at(with.ID), nil))
	if real, _ := filepath.EvalSymlinks(dir); loc.Path != dir || loc.RealPath != real {
		t.Fatalf("location: %+v, want %q", loc, dir)
	}
	checkReadOnlyRawFolder(t, e, at(with.ID), dir)
	if _, body, _ := e.do("GET", at(with.ID)+"/content?path=sub/style.css", nil); string(body) != "body{color:red}" {
		t.Fatalf("content: %q", body)
	}
	e.expect(422, "GET", at(with.ID)+"/content?path=../x", nil)
	e.expect(422, "GET", at(with.ID)+"/content?path=escape.txt", nil)

	// No working folder, an unknown Agent: 404, still sandboxed.
	e.expect(404, "GET", at(without.ID), nil)
	e.expect(404, "GET", at(without.ID)+"/content?path=a.txt", nil)
	for _, p := range []string{at(without.ID) + "/raw/a.txt", at(uuid.New()) + "/raw/a.txt"} {
		code, _, h := e.do("GET", p, nil)
		if code != 404 {
			t.Errorf("%s: %d", p, code)
		}
		checkRawHeaders(t, p, h)
	}

	// A working folder that was deleted answers 404 for its files, and reading never creates it; cleared, it is gone.
	gone := filepath.Join(t.TempDir(), "gone")
	if err := os.Mkdir(gone, 0o755); err != nil {
		t.Fatal(err)
	}
	moved := decode[apitypes.Agent](t, e.expect(200, "PATCH", "/agents/"+with.ID.String(), map[string]any{"workingDirectory": gone}))
	if moved.WorkingDirectory == nil || *moved.WorkingDirectory != gone {
		t.Fatalf("moved: %+v", moved.WorkingDirectory)
	}
	if err := os.Remove(gone); err != nil {
		t.Fatal(err)
	}
	e.expect(200, "GET", at(with.ID), nil)
	e.expect(404, "GET", at(with.ID)+"/raw/page.html", nil)
	if _, err := os.Stat(gone); !os.IsNotExist(err) {
		t.Fatalf("reading created the working folder: %v", err)
	}
	e.expect(200, "PATCH", "/agents/"+with.ID.String(), map[string]any{"workingDirectory": nil})
	e.expect(404, "GET", at(with.ID), nil)
}
