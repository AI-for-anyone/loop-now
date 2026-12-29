//go:build unix

package terminal

import (
	"os"
	"os/exec"
	"path/filepath"
	"syscall"
	"time"

	"github.com/creack/pty"
	"golang.org/x/sys/unix"
)

// Supported reports whether this system runs terminals.
func Supported() bool { return true }

// startShell starts the login shell in its folder on a new pseudo-terminal, in its own session with the pseudo-terminal as its
// controlling terminal. The master side is returned non-blocking, so closing it stops a read in progress.
func startShell(c shellConfig) (*exec.Cmd, *os.File, error) {
	cmd := &exec.Cmd{Path: c.shell, Args: []string{"-" + filepath.Base(c.shell)}, Env: c.env, Dir: c.dir}
	f, err := pty.StartWithSize(cmd, &pty.Winsize{Cols: uint16(c.cols), Rows: uint16(c.rows)})
	if err != nil {
		return nil, nil, err
	}
	// pty's file is blocking; a duplicate made non-blocking goes through the runtime's poller instead.
	fd, err := unix.Dup(int(f.Fd()))
	_ = f.Close()
	if err == nil {
		unix.CloseOnExec(fd)
		err = unix.SetNonblock(fd, true)
	}
	if err != nil {
		_ = cmd.Process.Kill()
		_ = cmd.Wait()
		return nil, nil, err
	}
	return cmd, os.NewFile(uintptr(fd), "pty"), nil
}

// setSize sets the pseudo-terminal's size; the foreground programs get SIGWINCH.
func setSize(master *os.File, cols, rows int) error {
	raw, err := master.SyscallConn()
	if err != nil {
		return err
	}
	var serr error
	err = raw.Control(func(fd uintptr) {
		serr = unix.IoctlSetWinsize(int(fd), unix.TIOCSWINSZ, &unix.Winsize{Col: uint16(cols), Row: uint16(rows)})
	})
	if err != nil {
		return err
	}
	return serr
}

// sessionProc is a process of a terminal's session.
type sessionProc struct {
	pid int
	// ignoresHangup: it ignores SIGHUP (nohup), so it keeps running like over SSH.
	ignoresHangup bool
}

// endSession ends the session led by leader: every process in it gets SIGHUP (and SIGCONT, so stopped jobs see it);
// those still there after grace, apart from the ones that ignore SIGHUP, get SIGKILL, and so does the leader. A
// process that left the session (setsid, a tmux server) is not in it and keeps running. The leader's process ID is not
// given to another process while its session has members, so the list never reaches someone else's processes.
func endSession(leader int, grace time.Duration) {
	signalAll := func(procs []sessionProc, sig syscall.Signal, all bool) {
		for _, p := range procs {
			if all || !p.ignoresHangup || p.pid == leader {
				_ = syscall.Kill(p.pid, sig)
			}
		}
	}
	procs := sessionProcs(leader)
	if len(procs) == 0 {
		return
	}
	signalAll(procs, syscall.SIGHUP, true)
	signalAll(procs, syscall.SIGCONT, true)
	deadline := time.Now().Add(grace)
	for time.Now().Before(deadline) {
		time.Sleep(100 * time.Millisecond)
		if !hasEnding(sessionProcs(leader), leader) {
			return
		}
	}
	signalAll(sessionProcs(leader), syscall.SIGKILL, false)
}

// leaderOnly is the leader while it still leads its session, for when the session's other processes cannot be listed.
func leaderOnly(leader int) []sessionProc {
	if sid, err := unix.Getsid(leader); err == nil && sid == leader {
		return []sessionProc{{pid: leader}}
	}
	return nil
}

// hasEnding reports whether any of procs should still end: the leader, or one that does not ignore SIGHUP.
func hasEnding(procs []sessionProc, leader int) bool {
	for _, p := range procs {
		if p.pid == leader || !p.ignoresHangup {
			return true
		}
	}
	return false
}
