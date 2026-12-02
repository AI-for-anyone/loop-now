package admincli

import (
	"fmt"
	"net"
	"os"
	"path/filepath"
	"strings"

	"loop-now/internal/browserhost"
	"loop-now/internal/server/browser"
	"loop-now/internal/server/config"
)

// browserHost is `loop-server browser-host install|uninstall|status`: Chrome's native messaging helper for a server
// that runs without the desktop app (the desktop app registers it on every start). It uses the server's environment:
// LOOP_NOW_DATA_DIR, LOOP_NOW_LISTEN_ADDR, LOOP_NOW_BROWSER_HOST_BIN, and LOOP_NOW_BROWSER_NATIVE_HOST when it names
// NativeMessagingHosts folders.
func browserHost(args []string, o Options) int {
	if len(args) != 1 {
		fmt.Fprint(o.Stderr, usage)
		return exitUsage
	}
	data := dataDir(o)
	if data == "" {
		fmt.Fprintf(o.Stderr, "Set %s: there is no home folder to keep Loop Now's data in.\n", config.EnvDataDir)
		return exitUsage
	}
	home, _ := os.UserHomeDir()
	if h := o.Getenv("HOME"); h != "" {
		home = h
	}
	server := listenURL(o.Getenv(config.EnvListenAddr))
	opts := browserhost.Options{DataDir: data, Home: home, Helper: o.Getenv(config.EnvBrowserHostBin)}
	if opts.Helper == "" {
		opts.Helper = config.Bundled(config.BundledBrowserHost)
	}
	if v := strings.TrimSpace(o.Getenv(config.EnvBrowserNativeHost)); v != "" && !strings.EqualFold(v, config.NativeHostOn) && !strings.EqualFold(v, config.NativeHostOff) {
		for _, d := range strings.Split(v, string(os.PathListSeparator)) {
			if d = strings.TrimSpace(d); d != "" {
				if !filepath.IsAbs(d) {
					fmt.Fprintf(o.Stderr, "%s: %q is not an absolute folder.\n", config.EnvBrowserNativeHost, d)
					return exitUsage
				}
				opts.Dirs = append(opts.Dirs, d)
			}
		}
	}
	switch args[0] {
	case "install":
		key, err := browser.LoadKey(data)
		if err != nil {
			fmt.Fprintln(o.Stderr, "Could not read the browser extension's key:", err)
			return exitFail
		}
		opts.Connection = browserhost.Connection{Server: server, Key: key}
		st, err := browserhost.Install(opts)
		if err != nil {
			fmt.Fprintln(o.Stderr, "Could not register the browser helper:", err)
			return exitFail
		}
		where := strings.Join(st.Browsers, ", ")
		if where == "" {
			where = strings.Join(opts.Dirs, ", ")
		}
		fmt.Fprintf(o.Stderr, "Registered Loop Now's browser helper with %s (data folder %s).\n", where, data)
		if server == "" {
			fmt.Fprintln(o.Stderr, "Start Loop Now: it tells the helper its address on every start.")
		} else {
			fmt.Fprintf(o.Stderr, "Loop Now's extension from the Chrome Web Store now finds this server (%s) by itself; the server keeps the helper current on every start.\n", server)
		}
		return exitOK
	case "uninstall":
		if err := browserhost.Uninstall(opts); err != nil {
			fmt.Fprintln(o.Stderr, "Could not remove the browser helper:", err)
			return exitFail
		}
		fmt.Fprintln(o.Stderr, "Removed Loop Now's browser helper. The extension now needs a pairing code from Settings › Browser.")
		return exitOK
	case "status":
		ok, dirs := browserhost.Installed(data)
		if !ok {
			fmt.Fprintln(o.Stdout, "not installed")
			return exitOK
		}
		st := browserhost.Check(opts, server)
		where := strings.Join(st.Browsers, ", ")
		if len(dirs) > 0 {
			where = strings.Join(dirs, ", ")
		}
		if st.Installed {
			fmt.Fprintf(o.Stdout, "installed: %s\n", where)
		} else {
			fmt.Fprintln(o.Stdout, "not answering with this server: another Loop Now on this computer registered the helper after it, or this server has not started since; run install again to take it back")
		}
		return exitOK
	}
	fmt.Fprint(o.Stderr, usage)
	return exitUsage
}

// listenURL is the console address of a server listening on addr (config.DefaultListenAddr when empty): on this
// computer's loopback, whatever address it listens on; "" when the system picks the port.
func listenURL(addr string) string {
	if strings.TrimSpace(addr) == "" {
		addr = config.DefaultListenAddr
	}
	host, port, err := net.SplitHostPort(strings.TrimSpace(addr))
	if err != nil || port == "" || port == "0" {
		return ""
	}
	if ip := net.ParseIP(host); host == "" || (ip != nil && ip.IsUnspecified()) {
		host = "127.0.0.1"
	}
	return "http://" + net.JoinHostPort(host, port)
}
