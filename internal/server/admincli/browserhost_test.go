package admincli_test

import (
	"os"
	"path/filepath"
	"strings"
	"testing"

	"loop-now/internal/browserhost"
	"loop-now/internal/server/browser"
	"loop-now/internal/server/config"
)

func TestBrowserHostCommand(t *testing.T) {
	helper := filepath.Join(t.TempDir(), "loop-now-browser-host")
	if err := os.WriteFile(helper, []byte("#!/bin/sh\n"), 0o755); err != nil {
		t.Fatal(err)
	}
	hosts := filepath.Join(t.TempDir(), "profile", "NativeMessagingHosts")
	c := cli{t: t, dataDir: t.TempDir(), env: map[string]string{
		config.EnvBrowserHostBin:    helper,
		config.EnvBrowserNativeHost: hosts,
		config.EnvListenAddr:        "0.0.0.0:8790",
		"HOME":                      t.TempDir(),
	}}
	if out, _ := c.ok("browser-host", "status"); strings.TrimSpace(out) != "not installed" {
		t.Fatalf("status before: %q", out)
	}
	_, errs := c.ok("browser-host", "install")
	if !strings.Contains(errs, "http://127.0.0.1:8790") {
		t.Fatalf("install should say the address the extension gets: %q", errs)
	}
	if _, err := os.Stat(filepath.Join(hosts, browserhost.HostName+".json")); err != nil {
		t.Fatalf("manifest: %v", err)
	}
	key, err := os.ReadFile(filepath.Join(c.dataDir, browser.KeyFile))
	if err != nil || len(strings.TrimSpace(string(key))) < 32 {
		t.Fatalf("install should make the key the server uses: %q %v", key, err)
	}
	conn, err := os.ReadFile(filepath.Join(c.dataDir, browserhost.Folder, browserhost.ConnectionFile))
	if err != nil || !strings.Contains(string(conn), `"http://127.0.0.1:8790"`) || !strings.Contains(string(conn), strings.TrimSpace(string(key))) {
		t.Fatalf("connection: %s %v", conn, err)
	}
	if out, _ := c.ok("browser-host", "status"); !strings.HasPrefix(out, "installed: "+hosts) {
		t.Fatalf("status after: %q", out)
	}
	if ok, dirs := browserhost.Installed(c.dataDir); !ok || len(dirs) != 1 || dirs[0] != hosts {
		t.Fatalf("installed: %v %v", ok, dirs)
	}
	// Another Loop Now (its own data folder) registers in the same place: this one is not answering any more, and
	// removing it leaves the other's registration.
	other := cli{t: t, dataDir: t.TempDir(), env: map[string]string{config.EnvBrowserHostBin: helper, config.EnvBrowserNativeHost: hosts, config.EnvListenAddr: "127.0.0.1:8791", "HOME": c.env["HOME"]}}
	other.ok("browser-host", "install")
	if out, _ := c.ok("browser-host", "status"); !strings.HasPrefix(out, "not answering with this server") {
		t.Fatalf("status after another Loop Now registered: %q", out)
	}
	c.ok("browser-host", "uninstall")
	if out, _ := other.ok("browser-host", "status"); !strings.HasPrefix(out, "installed: "+hosts) {
		t.Fatalf("the other Loop Now lost its registration: %q", out)
	}
	other.ok("browser-host", "uninstall")
	if _, err := os.Stat(filepath.Join(hosts, browserhost.HostName+".json")); !os.IsNotExist(err) {
		t.Fatalf("uninstall left the manifest: %v", err)
	}
	if code, _, _ := c.run("browser-host"); code != 2 {
		t.Fatalf("no subcommand should be a usage error: %d", code)
	}
	if code, _, _ := c.run("browser-host", "fly"); code != 2 {
		t.Fatalf("an unknown subcommand should be a usage error: %d", code)
	}
	c.env[config.EnvBrowserNativeHost] = "relative/folder"
	if code, _, _ := c.run("browser-host", "install"); code != 2 {
		t.Fatalf("a relative folder should be a usage error: %d", code)
	}
}
