//go:build windows

package terminal

import (
	"os"
	"os/exec"
	"time"
)

// Supported reports whether this system runs terminals: not Windows.
func Supported() bool { return false }

func startShell(shellConfig) (*exec.Cmd, *os.File, error) { return nil, nil, errUnsupported }

func setSize(*os.File, int, int) error { return errUnsupported }

func endSession(int, time.Duration) {}
