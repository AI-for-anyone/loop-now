package terminal

import (
	"os"
	"syscall"

	"golang.org/x/sys/unix"
)

// sessionProcs lists the live processes of this user in the session led by leader.
func sessionProcs(leader int) []sessionProc {
	procs, err := unix.SysctlKinfoProcSlice("kern.proc.uid", os.Getuid())
	if err != nil {
		return leaderOnly(leader)
	}
	var out []sessionProc
	for _, p := range procs {
		pid := int(p.Proc.P_pid)
		if pid <= 1 || p.Proc.P_stat == 5 { // SZOMB: already gone, waiting to be reaped
			continue
		}
		if sid, err := unix.Getsid(pid); err != nil || sid != leader {
			continue
		}
		out = append(out, sessionProc{pid: pid, ignoresHangup: p.Proc.P_sigignore&(1<<(uint(syscall.SIGHUP)-1)) != 0})
	}
	return out
}
