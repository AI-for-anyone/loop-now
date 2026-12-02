package browser_test

import (
	"encoding/json"
	"os"
	"path/filepath"
	"runtime"
	"testing"

	"loop-now/internal/server/browser"
)

func writeExt(t *testing.T, dir, version, popup string) {
	t.Helper()
	if err := os.MkdirAll(filepath.Join(dir, "popup"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, "manifest.json"), []byte(`{"manifest_version":3,"version":"`+version+`"}`), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, "popup", "popup.html"), []byte(popup), 0o644); err != nil {
		t.Fatal(err)
	}
}

const testKey = "0123456789abcdef0123456789abcdef-key"

func readConfig(t *testing.T, dir string) (server, key string) {
	t.Helper()
	b, err := os.ReadFile(filepath.Join(dir, browser.ConfigFile))
	if err != nil {
		t.Fatal(err)
	}
	var c struct{ Server, Key string }
	if err := json.Unmarshal(b, &c); err != nil {
		t.Fatal(err)
	}
	return c.Server, c.Key
}

func TestTheFolderIsACopyWithTheServerAndAKeptKey(t *testing.T) {
	root := t.TempDir()
	src, dst := filepath.Join(root, "bundle"), filepath.Join(root, "data", "browser-extension")
	writeExt(t, src, "0.4.0", "v1")
	f, err := browser.PrepareFolder(src, dst, "http://127.0.0.1:53157/", testKey)
	if err != nil {
		t.Fatal(err)
	}
	if f.Path != dst || f.Version != "0.4.0" || f.Key != testKey {
		t.Fatalf("%+v", f)
	}
	server, key := readConfig(t, dst)
	if server != "http://127.0.0.1:53157" || key != f.Key {
		t.Fatalf("config %q %q", server, key)
	}
	if info, err := os.Stat(filepath.Join(dst, browser.ConfigFile)); err != nil || (runtime.GOOS != "windows" && info.Mode().Perm() != 0o600) {
		t.Fatalf("config mode: %v %v", info.Mode(), err)
	}
	// A restart on another port keeps the copy and the key, and points at the new port.
	if err := os.WriteFile(filepath.Join(dst, "mine.txt"), []byte("kept"), 0o600); err != nil {
		t.Fatal(err)
	}
	if _, err := browser.PrepareFolder(src, dst, "http://127.0.0.1:6000", testKey); err != nil {
		t.Fatal(err)
	}
	if server, _ := readConfig(t, dst); server != "http://127.0.0.1:6000" {
		t.Fatalf("server %q", server)
	}
	if _, err := os.Stat(filepath.Join(dst, "mine.txt")); err != nil {
		t.Fatal("the same version was copied again")
	}
	// Another build of the same version replaces the copy too.
	if err := os.WriteFile(filepath.Join(src, browser.BuildFile), []byte("b2\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	if _, err := browser.PrepareFolder(src, dst, "http://127.0.0.1:6000", testKey); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(filepath.Join(dst, "mine.txt")); !os.IsNotExist(err) {
		t.Fatal("another build was not copied")
	}
	if b, _ := os.ReadFile(filepath.Join(dst, browser.BuildFile)); string(b) != "b2\n" {
		t.Fatalf("build %q", b)
	}
	// A newer bundle replaces the copy.
	writeExt(t, src, "0.5.0", "v2")
	h, err := browser.PrepareFolder(src, dst, "http://127.0.0.1:6000", testKey)
	if err != nil {
		t.Fatal(err)
	}
	if h.Version != "0.5.0" {
		t.Fatalf("%+v", h)
	}
	if b, _ := os.ReadFile(filepath.Join(dst, "popup", "popup.html")); string(b) != "v2" {
		t.Fatalf("popup %q", b)
	}
	if _, err := os.Stat(filepath.Join(dst, "mine.txt")); !os.IsNotExist(err) {
		t.Fatal("the old copy's files stayed")
	}
	for _, leftover := range []string{dst + ".new", dst + ".old"} {
		if _, err := os.Stat(leftover); !os.IsNotExist(err) {
			t.Fatalf("%s left behind", leftover)
		}
	}
}

func TestABuildWithoutTheExtensionHasNoFolder(t *testing.T) {
	root := t.TempDir()
	for _, src := range []string{"", filepath.Join(root, "missing")} {
		f, err := browser.PrepareFolder(src, filepath.Join(root, "dst"), "http://127.0.0.1:1", testKey)
		if err != nil || f.Path != "" {
			t.Fatalf("%q: %+v %v", src, f, err)
		}
	}
	if _, err := os.Stat(filepath.Join(root, "dst")); !os.IsNotExist(err) {
		t.Fatal("a folder was made without an extension")
	}
}

func TestTheKeyIsKeptInTheDataFolder(t *testing.T) {
	data := t.TempDir()
	k, err := browser.LoadKey(data)
	if err != nil || len(k) < 32 {
		t.Fatalf("a new key: %q %v", k, err)
	}
	if again, err := browser.LoadKey(data); err != nil || again != k {
		t.Fatalf("the key changed: %q %v", again, err)
	}
	if info, err := os.Stat(filepath.Join(data, browser.KeyFile)); err != nil || (runtime.GOOS != "windows" && info.Mode().Perm() != 0o600) {
		t.Fatalf("key file: %v %v", info, err)
	}
}

// A development copy loaded before the key had its own file keeps connecting: its key becomes the data folder's.
func TestTheKeyComesFromAnOlderFolder(t *testing.T) {
	data := t.TempDir()
	dst := filepath.Join(data, "browser-extension")
	if err := os.MkdirAll(dst, 0o700); err != nil {
		t.Fatal(err)
	}
	old := "an-older-key-of-at-least-32-characters-xyz"
	if err := os.WriteFile(filepath.Join(dst, browser.ConfigFile), []byte(`{"server":"http://127.0.0.1:1","key":"`+old+`"}`), 0o600); err != nil {
		t.Fatal(err)
	}
	if k, err := browser.LoadKey(data); err != nil || k != old {
		t.Fatalf("want the older key: %q %v", k, err)
	}
	if b, _ := os.ReadFile(filepath.Join(data, browser.KeyFile)); string(b) != old+"\n" {
		t.Fatalf("key file: %q", b)
	}
}
