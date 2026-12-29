//go:build unix

package local

import (
	"context"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
	"syscall"
	"testing"
	"time"
)

// A Claude Code that neither answers nor ends with its input is killed when the read's time is up.
func TestClaudeModelsKillsACLIThatHangs(t *testing.T) {
	h, _, tmp := newClaudeModelsHarness(t)
	dir := t.TempDir()
	bin, pidFile := filepath.Join(dir, "claude"), filepath.Join(dir, "pid")
	if err := os.WriteFile(bin, []byte("#!/bin/sh\n[ \"$1\" = warm ] && exit\necho $$ > "+pidFile+"\nwhile :; do sleep 1; done\n"), 0o700); err != nil {
		t.Fatal(err)
	}
	if err := exec.Command(bin, "warm").Run(); err != nil { // macOS takes a second or two to start a new file for the first time
		t.Fatal(err)
	}
	h.e.o.ClaudeBin = bin
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	if got, err := h.readClaudeModels(ctx); err == nil || len(got) != 0 {
		t.Fatalf("no list expected: %v %+v", err, got)
	}
	b, err := os.ReadFile(pidFile)
	if err != nil {
		t.Fatal(err)
	}
	pid, _ := strconv.Atoi(strings.TrimSpace(string(b)))
	if err := syscall.Kill(pid, 0); err != syscall.ESRCH {
		t.Fatalf("process %d is still there: %v", pid, err)
	}
	if left, _ := os.ReadDir(tmp); len(left) != 0 {
		t.Errorf("its folder is removed: %v", left)
	}
}
