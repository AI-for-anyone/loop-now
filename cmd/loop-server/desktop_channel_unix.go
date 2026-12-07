//go:build unix

package main

import (
	"fmt"
	"net"
	"os"
	"strconv"
	"syscall"

	"loop-now/internal/server/config"
)

// takeDesktopChannel takes the desktop app's channel (see internal/server/confirmation) before anything else runs:
// the inherited descriptor is marked close-on-exec at once, so no child (an Agent, a terminal) gets it, and the
// variable naming it is removed from this process's environment. Nil when the app gave none.
func takeDesktopChannel() (net.Conn, error) {
	v, ok := os.LookupEnv(config.EnvDesktopChannel)
	if !ok {
		return nil, nil
	}
	_ = os.Unsetenv(config.EnvDesktopChannel)
	fd, err := strconv.Atoi(v)
	if err != nil || fd < 3 {
		return nil, fmt.Errorf("%s must be the number of an inherited file descriptor above 2 (got %q)", config.EnvDesktopChannel, v)
	}
	syscall.CloseOnExec(fd)
	f := os.NewFile(uintptr(fd), "desktop-channel")
	if f == nil {
		return nil, fmt.Errorf("%s names no open file descriptor (%d)", config.EnvDesktopChannel, fd)
	}
	defer f.Close()
	// FileConn works on a duplicate, also close-on-exec; the original is closed above.
	conn, err := net.FileConn(f)
	if err != nil {
		return nil, fmt.Errorf("%s (%d) is not a socket: %w", config.EnvDesktopChannel, fd, err)
	}
	if _, ok := conn.(*net.UnixConn); !ok {
		_ = conn.Close()
		return nil, fmt.Errorf("%s (%d) is not a local socket", config.EnvDesktopChannel, fd)
	}
	return conn, nil
}
