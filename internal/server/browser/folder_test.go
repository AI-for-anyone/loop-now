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
	f, err := browser.PrepareFolder(src, dst, "http://127.0.0.1:53157/")
	if err != nil {
		t.Fatal(err)
	}
	if f.Path != dst || f.Version != "0.4.0" || len(f.Key) < 32 {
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
	g, err := browser.PrepareFolder(src, dst, "http://127.0.0.1:6000")
	if err != nil {
		t.Fatal(err)
	}
	if g.Key != f.Key {
		t.Fatal("the key changed on a restart")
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
	if _, err := browser.PrepareFolder(src, dst, "http://127.0.0.1:6000"); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(filepath.Join(dst, "mine.txt")); !os.IsNotExist(err) {
		t.Fatal("another build was not copied")
	}
	if b, _ := os.ReadFile(filepath.Join(dst, browser.BuildFile)); string(b) != "b2\n" {
		t.Fatalf("build %q", b)
	}
	// A newer bundle replaces the copy, keeping the key.
	writeExt(t, src, "0.5.0", "v2")
	h, err := browser.PrepareFolder(src, dst, "http://127.0.0.1:6000")
	if err != nil {
		t.Fatal(err)
	}
	if h.Key != f.Key || h.Version != "0.5.0" {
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
		f, err := browser.PrepareFolder(src, filepath.Join(root, "dst"), "http://127.0.0.1:1")
		if err != nil || f.Path != "" {
			t.Fatalf("%q: %+v %v", src, f, err)
		}
	}
	if _, err := os.Stat(filepath.Join(root, "dst")); !os.IsNotExist(err) {
		t.Fatal("a folder was made without an extension")
	}
}
