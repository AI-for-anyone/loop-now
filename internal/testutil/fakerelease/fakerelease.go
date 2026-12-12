// Package fakerelease lays out a fake CLI the way self-updating CLIs install themselves, so a test can update the CLI
// under a running server: each version in a folder of its own and a link on the PATH that moves to the new one (Codex's
// standalone install, Claude Code's native one), or one file replaced in place (a package manager). The fake CLIs read
// the version they play with Version.
package fakerelease

import (
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
)

// versionFile holds the version a release plays; it sits beside the release's executable.
const versionFile = "fake-version"

// Version is the version a fake CLI plays when a test laid it out here: what the fake-version file beside its executable
// (after symlinks) says; empty otherwise. A fake reads it once when it starts, so a process keeps its version after its
// file is replaced, as a real one does.
func Version() string {
	exe, err := os.Executable()
	if err != nil {
		return ""
	}
	if real, err := filepath.EvalSymlinks(exe); err == nil {
		exe = real
	}
	b, err := os.ReadFile(filepath.Join(filepath.Dir(exe), versionFile))
	if err != nil {
		return ""
	}
	return strings.TrimSpace(string(b))
}

// CLI is a fake CLI laid out under a test's folder; Path is what the server is told to run.
type CLI struct {
	t     testing.TB
	built string
	name  string
	dir   string
	// Path is bin/<name>: a link to the release in use (New) or the file itself (NewFile).
	Path string
}

// New lays out the fake built at built as the CLI name (with .exe on Windows): every version in releases/<version>/,
// and Path a symlink to the release of the first one. The test is skipped where symlinks cannot be made (Windows
// without the right).
func New(t testing.TB, built, name string, versions ...string) *CLI {
	t.Helper()
	c := &CLI{t: t, built: built, name: exe(name), dir: t.TempDir()}
	c.Path = filepath.Join(c.dir, "bin", c.name)
	for _, v := range versions {
		c.release(v)
	}
	if err := os.MkdirAll(filepath.Dir(c.Path), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(c.releasePath(versions[0]), c.Path); err != nil {
		if runtime.GOOS == "windows" {
			t.Skipf("cannot make symlinks here: %v", err)
		}
		t.Fatal(err)
	}
	return c
}

// NewFile lays out the fake built at built as the CLI name playing version, as one file at Path (no link).
func NewFile(t testing.TB, built, name, version string) *CLI {
	t.Helper()
	c := &CLI{t: t, built: built, name: exe(name), dir: t.TempDir()}
	c.Path = filepath.Join(c.dir, "bin", c.name)
	if err := os.MkdirAll(filepath.Dir(c.Path), 0o755); err != nil {
		t.Fatal(err)
	}
	c.Replace(version)
	return c
}

// Update moves the link at Path to version's release in one step (a new link renamed over the old one), as an updater
// does.
func (c *CLI) Update(version string) {
	c.t.Helper()
	next := c.Path + ".next"
	if err := os.Symlink(c.releasePath(version), next); err != nil {
		c.t.Fatal(err)
	}
	if err := os.Rename(next, c.Path); err != nil {
		c.t.Fatal(err)
	}
}

// Replace puts a fresh copy of the fake playing version at Path, renamed over what was there (a file of its own, so
// the old one's processes keep theirs).
func (c *CLI) Replace(version string) {
	c.t.Helper()
	next := c.Path + ".next"
	c.copyTo(next)
	if err := os.WriteFile(filepath.Join(filepath.Dir(c.Path), versionFile), []byte(version+"\n"), 0o644); err != nil {
		c.t.Fatal(err)
	}
	if err := os.Rename(next, c.Path); err != nil {
		c.t.Fatal(err)
	}
	c.preRun(c.Path)
}

// Remove deletes the release of version (the link to it then leads nowhere).
func (c *CLI) Remove(version string) {
	c.t.Helper()
	if err := os.RemoveAll(filepath.Dir(c.releasePath(version))); err != nil {
		c.t.Fatal(err)
	}
}

func (c *CLI) releasePath(version string) string {
	return filepath.Join(c.dir, "releases", version, c.name)
}

// release writes version's release: a hard link to the built fake when the file system allows (a file of its own name
// but no new copy to check, see preRun), else a copy. Windows gets a copy: a link to an executable some other test is
// running cannot be removed there, and the test's folder could not be cleaned up.
func (c *CLI) release(version string) {
	c.t.Helper()
	p := c.releasePath(version)
	if err := os.MkdirAll(filepath.Dir(p), 0o755); err != nil {
		c.t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(filepath.Dir(p), versionFile), []byte(version+"\n"), 0o644); err != nil {
		c.t.Fatal(err)
	}
	if runtime.GOOS != "windows" && os.Link(c.built, p) == nil {
		return
	}
	c.copyTo(p)
	c.preRun(p)
}

func (c *CLI) copyTo(dst string) {
	c.t.Helper()
	in, err := os.Open(c.built)
	if err != nil {
		c.t.Fatal(err)
	}
	defer in.Close()
	out, err := os.OpenFile(dst, os.O_CREATE|os.O_TRUNC|os.O_WRONLY, 0o755)
	if err != nil {
		c.t.Fatal(err)
	}
	if _, err := io.Copy(out, in); err != nil {
		out.Close()
		c.t.Fatal(err)
	}
	if err := out.Close(); err != nil {
		c.t.Fatal(err)
	}
}

// preRun runs a new copy once, so the system's first-run check of a new executable (seconds on macOS under load) is
// paid here and not against a test's start deadline.
func (c *CLI) preRun(p string) {
	c.t.Helper()
	if out, err := exec.Command(p, "--version").CombinedOutput(); err != nil {
		c.t.Fatalf("pre-run %s: %v\n%s", p, err, out)
	}
}

func exe(name string) string {
	if runtime.GOOS == "windows" && !strings.HasSuffix(name, ".exe") {
		return name + ".exe"
	}
	return name
}
