package local

import (
	"context"
	"encoding/json"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"

	authhelper "loop-now/auth-helper"
	"loop-now/internal/server/agentconfig"
	"loop-now/internal/server/executor"
	"loop-now/internal/server/executor/local/pirpc"
)

// installedGate installs this build's helper assets in a private folder and returns the permission gate's path.
func installedGate(t *testing.T) string {
	t.Helper()
	root, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	private := filepath.Join(root, "private")
	if err := os.Mkdir(private, 0700); err != nil {
		t.Fatal(err)
	}
	dir, err := authhelper.Install(filepath.Join(private, "helper"))
	if err != nil {
		t.Fatal(err)
	}
	return filepath.Join(dir, "pi-permission-gate.mjs")
}

// newPiGateHarness is a Pi (fakepi) harness with the permission gate installed and asker answering.
func newPiGateHarness(t *testing.T, asker executor.PermissionAsker) (*harness, string) {
	gate := installedGate(t)
	h := newHarness(t, func(o *Options) {
		o.Permissions = asker
		o.PiPermissionGateExtension = gate
	}, "")
	return h, gate
}

func waitAsked(t *testing.T, a *fakeAsker) executor.PermissionAsk {
	t.Helper()
	select {
	case q := <-a.asking:
		return q
	case <-time.After(10 * time.Second):
		t.Fatal("nothing was asked")
		return executor.PermissionAsk{}
	}
}

// In the modes other than Full access Pi starts with Loop Now's permission gate (-e) and its settings: the mode and a
// nonce new at each start; with the person's own configuration too. Full access starts it without the gate. A mode
// change restarts Pi with the new one.
func TestPiModesLoadTheGate(t *testing.T) {
	h, gate := newPiGateHarness(t, newFakeAsker())
	dumpFile := filepath.Join(t.TempDir(), "dump.json")
	h.env["FAKEPI_DUMP"] = dumpFile
	nonces := map[string]bool{}
	for _, mode := range []string{"supervised", "accept_edits", "auto", "full"} {
		for _, own := range []bool{false, true} {
			id := h.agent(func(s *agentconfig.Snapshot) { s.PermissionMode = mode; s.UseLocalConfig = own })
			if res, _ := h.exec(id, "hello"); res.Outcome != executor.OutcomeCompleted {
				t.Fatalf("%s own=%v: %+v", mode, own, res)
			}
			d := readDump(t, dumpFile)
			loaded := argValue(d.Args, "-e") == gate
			if loaded != (mode != "full") || slices.Contains(d.Args, "--no-extensions") == own {
				t.Errorf("%s own=%v: %v", mode, own, d.Args)
			}
			nonce := d.Env["LOOP_NOW_PERMISSION_NONCE"]
			if mode == "full" {
				if _, set := d.Env["LOOP_NOW_PERMISSION_MODE"]; set || nonce != "" {
					t.Errorf("full: the gate's settings were given: %v", d.Env)
				}
				continue
			}
			if d.Env["LOOP_NOW_PERMISSION_MODE"] != mode || len(nonce) < 16 || nonces[nonce] {
				t.Errorf("%s own=%v: mode %q nonce %q", mode, own, d.Env["LOOP_NOW_PERMISSION_MODE"], nonce)
			}
			nonces[nonce] = true
		}
	}
	id := h.agent(func(s *agentconfig.Snapshot) { s.PermissionMode = "full" })
	h.exec(id, "hello")
	first := h.pid(id)
	h.src.update(id, func(s *agentconfig.Snapshot) { s.PermissionMode = "supervised" })
	h.exec(id, "again")
	if d := readDump(t, dumpFile); h.pid(id) == first || argValue(d.Args, "-e") != gate || d.Env["LOOP_NOW_PERMISSION_MODE"] != "supervised" {
		t.Fatalf("a mode change restarts Pi with the gate: %v %v", d.Args, d.Env)
	}
}

// Without this build's gate, Pi does not start in a mode that asks (it would run unchecked); Full access still runs.
func TestPiWithoutTheGateDoesNotStartInAskingModes(t *testing.T) {
	h := newHarness(t, func(o *Options) { o.Permissions = newFakeAsker() }, "")
	id := h.agent(func(s *agentconfig.Snapshot) { s.PermissionMode = "supervised" })
	if res, _ := h.exec(id, "hello"); res.ErrorCode != executor.ErrPiStartFailed || h.pid(id) != 0 {
		t.Fatalf("supervised without the gate: %+v", res)
	}
	full := h.agent(func(s *agentconfig.Snapshot) { s.PermissionMode = "full" })
	if res, _ := h.exec(full, "hello"); res.Outcome != executor.OutcomeCompleted {
		t.Fatalf("full: %+v", res)
	}
	g := newHarness(t, func(o *Options) {
		o.Permissions = newFakeAsker()
		o.PiPermissionGateExtension = filepath.Join(t.TempDir(), "pi-permission-gate.mjs")
	}, "")
	if err := os.WriteFile(g.e.o.PiPermissionGateExtension, []byte("export default () => {}"), 0600); err != nil {
		t.Fatal(err)
	}
	id = g.agent(func(s *agentconfig.Snapshot) { s.PermissionMode = "auto" })
	if res, _ := g.exec(id, "hello"); res.ErrorCode != executor.ErrPiStartFailed {
		t.Fatalf("a gate that is not this build's: %+v", res)
	}
}

// The gate's request is a permission request of the run, shown as a command; approving runs the call, rejecting
// tells Pi's model the reason (or a default one), and the call does not run.
func TestPiGateRequestBecomesPermissionRequest(t *testing.T) {
	asker := newFakeAsker()
	h, _ := newPiGateHarness(t, asker)
	id := h.agent(func(s *agentconfig.Snapshot) { s.PermissionMode = "supervised" })
	asker.set(executor.PermissionAnswer{Approved: true}, false)
	run := uuid.Must(uuid.NewV7())
	res, err := h.e.Execute(context.Background(), executor.Request{AgentID: id, RunID: run, Message: "!bash=ls_-la"}, newSink())
	if err != nil || res.Text != "allowed ls -la" {
		t.Fatalf("approved: %+v %v", res, err)
	}
	if q := waitAsked(t, asker); q.AgentID != id || q.RunID != run || q.Runtime != "pi" || q.Kind != "command" || q.Title != "Run ls -la" || q.Detail != "ls -la" {
		t.Fatalf("request: %+v", q)
	}
	asker.set(executor.PermissionAnswer{Reason: "use make clean"}, false)
	if res, _ := h.exec(id, "!bash=rm_-rf_build"); res.Text != "blocked rm -rf build: use make clean" {
		t.Fatalf("rejected: %+v", res)
	}
	asker.set(executor.PermissionAnswer{}, false)
	if res, _ := h.exec(id, "!bash=rm_-rf_build"); res.Text != "blocked rm -rf build: "+piRejected {
		t.Fatalf("rejected without a reason: %+v", res)
	}
	// A request that cannot be read is refused without asking anyone.
	for len(asker.asking) > 0 {
		<-asker.asking
	}
	if res, _ := h.exec(id, "!gatebad !bash=ls"); !strings.HasPrefix(res.Text, "blocked ls: Loop Now could not read this permission request") {
		t.Fatalf("malformed: %+v", res)
	}
	if len(asker.asking) != 0 {
		t.Fatal("a request that cannot be read was asked about")
	}
	// Full access asks nothing.
	full := h.agent(func(s *agentconfig.Snapshot) { s.PermissionMode = "full" })
	if res, _ := h.exec(full, "!bash=ls"); res.Text != "allowed ls" {
		t.Fatalf("full: %+v", res)
	}
}

// Stopping a reply while a request waits cancels it (reply_stopped) and the call does not run.
func TestPiStopCancelsPending(t *testing.T) {
	asker := newFakeAsker()
	asker.set(executor.PermissionAnswer{}, true)
	h, _ := newPiGateHarness(t, asker)
	id := h.agent(func(s *agentconfig.Snapshot) { s.PermissionMode = "supervised" })
	run := uuid.Must(uuid.NewV7())
	done := make(chan executor.Result, 1)
	go func() {
		res, _ := h.e.Execute(context.Background(), executor.Request{AgentID: id, RunID: run, Message: "!bash=make_deploy"}, newSink())
		done <- res
	}()
	waitAsked(t, asker)
	if err := h.e.Interrupt(context.Background(), id, run); err != nil {
		t.Fatal(err)
	}
	select {
	case res := <-done:
		if res.Outcome != executor.OutcomeInterrupted {
			t.Fatalf("outcome: %+v", res)
		}
	case <-time.After(15 * time.Second):
		t.Fatal("the reply did not stop")
	}
	deadline := time.Now().Add(5 * time.Second)
	for len(asker.reasons()) == 0 && time.Now().Before(deadline) {
		time.Sleep(10 * time.Millisecond)
	}
	if r := asker.reasons(); len(r) != 1 || r[0] != "reply_stopped" {
		t.Fatalf("cancelled: %v", r)
	}
	// The process takes the next message.
	asker.set(executor.PermissionAnswer{Approved: true}, false)
	if res, _ := h.exec(id, "!bash=ls"); res.Text != "allowed ls" {
		t.Fatalf("after the stop: %+v", res)
	}
}

// In auto, the gate's model review is counted in the run's usage (kind other, on the Agent's model); a "yes" runs the
// call without asking, anything else asks the person.
func TestPiReviewCountsInUsage(t *testing.T) {
	asker := newFakeAsker()
	h, _ := newPiGateHarness(t, asker)
	id := h.agent(func(s *agentconfig.Snapshot) { s.PermissionMode = "auto" })
	run, res := h.execRun(id, "!review=yes !bash=npm_test")
	if res.Text != "allowed npm test" || len(asker.asking) != 0 {
		t.Fatalf("yes: %+v, %d asked", res, len(asker.asking))
	}
	found := false
	h.obs.mu.Lock()
	for _, u := range h.obs.usage {
		if u.agent == id && u.run != nil && *u.run == run && u.u.Kind == pirpc.UsageOther {
			found = u.u.Provider == "anthropic" && u.u.Model == "claude-x" && u.u.Input == 50 && u.u.Output == 1 && u.u.Calls == nil
		}
	}
	h.obs.mu.Unlock()
	if !found {
		t.Fatalf("the review's usage is not in the run: %+v", h.obs.usage)
	}
	asker.set(executor.PermissionAnswer{Approved: true}, false)
	if res, _ := h.exec(id, "!review=no !bash=npm_run_deploy"); res.Text != "allowed npm run deploy" {
		t.Fatalf("no: %+v", res)
	}
	if q := waitAsked(t, asker); q.Title != "Run npm run deploy" {
		t.Fatalf("request: %+v", q)
	}
}

// How each gate request is shown: a command, a file change with the diff, a tool with its input.
func TestPiToolRequest(t *testing.T) {
	req := func(tool string, input any) pirpc.PermissionRequest {
		b, _ := json.Marshal(input)
		return pirpc.PermissionRequest{V: 1, ToolName: tool, Input: b}
	}
	cases := []struct {
		r                    pirpc.PermissionRequest
		kind, title, details string
	}{
		{req("bash", map[string]any{"command": "go test ./...\necho done"}), "command", "Run go test ./...", "go test ./...\necho done"},
		{req("powershell", map[string]any{"command": "Get-ChildItem"}), "command", "Run Get-ChildItem", "Get-ChildItem"},
		{req("write", map[string]any{"path": "/w/a.txt", "content": "one\ntwo"}), "file_change", "Write /w/a.txt", "/w/a.txt\n+one\n+two"},
		{req("edit", map[string]any{"path": "a.go", "edits": []any{map[string]any{"oldText": "x := 1", "newText": "x := 2"}}}), "file_change", "Edit a.go", "a.go\n-x := 1\n+x := 2"},
		{req("edit", map[string]any{"path": "a.go", "edits": []any{map[string]any{"oldText": "a", "newText": "b"}, map[string]any{"oldText": "c", "newText": "d"}}}),
			"file_change", "Edit a.go", "a.go\n@@ Edit 1 of 2\n-a\n+b\n@@ Edit 2 of 2\n-c\n+d"},
		{req("read", map[string]any{"path": "~/.ssh/config"}), "tool", "Read ~/.ssh/config", "{\n  \"path\": \"~/.ssh/config\"\n}"},
		{req("mcp_deploy", map[string]any{"env": "prod"}), "tool", "mcp_deploy", "{\n  \"env\": \"prod\"\n}"},
	}
	for _, c := range cases {
		kind, title, detail := piToolRequest(c.r)
		if kind != c.kind || title != c.title || detail != c.details {
			t.Errorf("%s: %q %q %q", c.r.ToolName, kind, title, detail)
		}
	}
}

// The gate's settings never come from the platform's environment: only the start sets them.
func TestPiEnvDropsGateSettings(t *testing.T) {
	env := piEnv([]string{"PATH=/usr/bin", "LOOP_NOW_PERMISSION_MODE=full", "LOOP_NOW_PERMISSION_NONCE=x", "LANG=C"}, "/agent", "/usr/bin")
	for _, kv := range env {
		if strings.HasPrefix(kv, "LOOP_NOW_PERMISSION_") {
			t.Fatalf("leaked: %v", env)
		}
	}
}

// The gate's own rules (paths, the read-only command list, the danger list, the model review and the dialog with Loop
// Now) are tested in JavaScript with Node's test runner against the embedded file itself
// (auth-helper/testdata/pi-permission-gate.test.mjs); CI's server job has Node.
func TestPiPermissionGateRules(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("the rule tests use Unix paths")
	}
	node, err := exec.LookPath("node")
	if err != nil {
		t.Skip("node is not on PATH")
	}
	cmd := exec.Command(node, "--test", "--test-reporter=spec", filepath.Join("testdata", "pi-permission-gate.test.mjs"))
	cmd.Dir = filepath.Join("..", "..", "..", "..", "auth-helper")
	out, err := cmd.CombinedOutput()
	if err != nil {
		t.Fatalf("node --test failed: %v\n%s", err, out)
	}
}
