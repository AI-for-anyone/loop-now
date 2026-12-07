//go:build unix && !darwin && !linux

package terminal

// sessionProcs knows only the leader on systems without a process list here.
func sessionProcs(leader int) []sessionProc { return leaderOnly(leader) }
