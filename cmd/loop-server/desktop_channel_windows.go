//go:build windows

package main

import (
	"net"
	"os"

	"loop-now/internal/server/config"
)

// takeDesktopChannel: the desktop app gives no channel on Windows, which has no terminal.
func takeDesktopChannel() (net.Conn, error) {
	_ = os.Unsetenv(config.EnvDesktopChannel)
	return nil, nil
}
