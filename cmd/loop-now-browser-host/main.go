// loop-now-browser-host is Loop Now's Chrome native messaging host (see internal/browserhost): Chrome starts it for
// Loop Now's extension, with the extension's origin as the first argument, and it answers with the address and key in
// the connection.json next to it. It starts nothing else; the Loop Now server copies it into its data folder and
// registers it.
package main

import (
	"fmt"
	"os"
	"path/filepath"
	"strings"

	"loop-now/internal/browserhost"
)

func main() {
	if len(os.Args) < 2 || !strings.HasPrefix(os.Args[1], "chrome-extension://") {
		fmt.Fprintln(os.Stderr, "loop-now-browser-host is started by Chrome for Loop Now's extension; it is not run by hand.")
		os.Exit(2)
	}
	exe, err := os.Executable()
	if err == nil {
		if real, err := filepath.EvalSymlinks(exe); err == nil {
			exe = real
		}
	}
	if err != nil {
		fmt.Fprintln(os.Stderr, "loop-now-browser-host:", err)
		os.Exit(1)
	}
	if err := browserhost.Serve(os.Stdin, os.Stdout, filepath.Dir(exe)); err != nil {
		fmt.Fprintln(os.Stderr, "loop-now-browser-host:", err)
		os.Exit(1)
	}
}
