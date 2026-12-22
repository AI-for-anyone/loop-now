package app_test

import (
	"encoding/json"
	"os"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"testing"
	"time"

	"loop-now/internal/procgroup"
	"loop-now/internal/server/app"
	"loop-now/internal/server/runtimes"
	"loop-now/internal/testutil/fakeacpbin"
	"loop-now/internal/testutil/fakecodexbin"
)

// GET /runtime-quotas asks the CLIs the status check finds, on this computer's login; a read under way when the server
// stops ends with it, and leaves no process.
func TestRuntimeQuotasEndWithTheServer(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("the stand-in is a shell script")
	}
	w := newWorld(t)
	realHome := t.TempDir()
	if err := os.MkdirAll(filepath.Join(realHome, ".codex"), 0o700); err != nil {
		t.Fatal(err)
	}
	w.options = func(o *app.Options) {
		o.CodexBin, o.GrokBin, o.AntigravityBin = fakecodexbin.Path(t), fakeacpbin.Path(t), fakeacpbin.Path(t)
		o.RealHome = func() (string, error) { return realHome, nil }
	}
	s := w.start(nil)
	stopped := false
	defer func() {
		if !stopped {
			s.stop()
		}
	}()
	pidFile := filepath.Join(realHome, "pid")
	claude := filepath.Join(t.TempDir(), "claude")
	script := "#!/bin/sh\ncase \"$1\" in\n--version) echo '2.1.354 (Claude Code)';;\nauth) echo '{\"loggedIn\":true}';;\n" +
		"*) echo $$ > \"$HOME/pid.new\"; mv \"$HOME/pid.new\" \"$HOME/pid\"; sleep 60;;\nesac\n"
	if err := os.WriteFile(claude, []byte(script), 0o755); err != nil {
		t.Fatal(err)
	}
	s.a.API.Runtimes.ClaudeBin = claude // never the claude of the computer the test runs on
	var list struct {
		Quotas []runtimes.Quota `json:"quotas"`
	}
	if err := json.Unmarshal(s.must(200, "GET", "/runtime-quotas", nil), &list); err != nil || len(list.Quotas) != 4 || list.Quotas[0].Runtime != "claude-code" || !list.Quotas[0].Reading {
		t.Fatalf("quotas: %+v %v", list, err)
	}
	pid := 0
	for deadline := time.Now().Add(20 * time.Second); pid == 0; time.Sleep(20 * time.Millisecond) {
		if b, err := os.ReadFile(pidFile); err == nil {
			pid, _ = strconv.Atoi(strings.TrimSpace(string(b)))
		}
		if time.Now().After(deadline) {
			t.Fatalf("claude was not asked: %s", s.must(200, "GET", "/runtime-quotas", nil))
		}
	}
	if !procgroup.Alive(pid) {
		t.Fatal("the read outlives the request that started it")
	}
	s.stop()
	stopped = true
	if procgroup.Alive(pid) {
		t.Fatal("the CLI still runs after the server stopped")
	}
}
