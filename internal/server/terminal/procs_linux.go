package terminal

import (
	"bytes"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"syscall"
)

// sessionProcs lists the live processes in the session led by leader, from /proc.
func sessionProcs(leader int) []sessionProc {
	entries, err := os.ReadDir("/proc")
	if err != nil {
		return leaderOnly(leader)
	}
	var out []sessionProc
	for _, e := range entries {
		pid, err := strconv.Atoi(e.Name())
		if err != nil || pid <= 1 {
			continue
		}
		stat, err := os.ReadFile(filepath.Join("/proc", e.Name(), "stat"))
		if err != nil {
			continue
		}
		// pid (comm) state ppid pgrp session ...; comm may hold spaces and parentheses, so read after the last ')'.
		i := bytes.LastIndexByte(stat, ')')
		if i < 0 {
			continue
		}
		f := strings.Fields(string(stat[i+1:]))
		if len(f) < 4 || f[0] == "Z" || f[0] == "X" {
			continue
		}
		if sid, err := strconv.Atoi(f[3]); err != nil || sid != leader {
			continue
		}
		out = append(out, sessionProc{pid: pid, ignoresHangup: ignoresHangup(pid)})
	}
	return out
}

// ignoresHangup reads the process's ignored signals (SigIgn in /proc/<pid>/status).
func ignoresHangup(pid int) bool {
	status, err := os.ReadFile(filepath.Join("/proc", strconv.Itoa(pid), "status"))
	if err != nil {
		return false
	}
	for _, line := range strings.Split(string(status), "\n") {
		if v, ok := strings.CutPrefix(line, "SigIgn:"); ok {
			mask, err := strconv.ParseUint(strings.TrimSpace(v), 16, 64)
			return err == nil && mask&(1<<(uint(syscall.SIGHUP)-1)) != 0
		}
	}
	return false
}
