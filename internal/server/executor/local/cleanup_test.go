//go:build unix

package local

import (
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"testing"

	"github.com/google/uuid"

	"loop-now/internal/server/agentconfig"
)

func TestReleaseRemovesWholeAgentFolderWithReadOnlyHome(t *testing.T) {
	e := &Executor{o: Options{WorkRoot: t.TempDir()}, handoffs: map[uuid.UUID]*RuntimeHandoff{}}
	id := uuid.New()
	d := e.dirs(id)
	if err := d.ensure(); err != nil {
		t.Fatal(err)
	}
	cache := filepath.Join(d.home, "go/pkg/mod/fixture@v1/nested")
	if err := os.MkdirAll(cache, 0700); err != nil {
		t.Fatal(err)
	}
	for _, p := range []string{filepath.Join(cache, "source.go"), filepath.Join(d.workspace, "notes"), filepath.Join(d.sessions, "chat.jsonl"), filepath.Join(d.tmp, "scratch"), filepath.Join(d.root, "imported-session.jsonl"), d.prompt, d.pidFile} {
		if err := os.WriteFile(p, []byte("private fixture"), 0444); err != nil {
			t.Fatal(err)
		}
	}
	for _, p := range []string{cache, filepath.Dir(cache)} {
		if err := os.Chmod(p, 0555); err != nil {
			t.Fatal(err)
		}
	}
	for range 2 {
		if err := e.Release(context.Background(), id); err != nil {
			t.Fatal(err)
		}
	}
	if _, err := os.Lstat(d.root); !os.IsNotExist(err) {
		t.Fatalf("release retained the Agent folder: %v", err)
	}
}

func TestReleaseReadOnlyHomeDoesNotFollowLinks(t *testing.T) {
	e := &Executor{o: Options{WorkRoot: t.TempDir()}, handoffs: map[uuid.UUID]*RuntimeHandoff{}}
	id := uuid.New()
	d := e.dirs(id)
	if err := d.ensure(); err != nil {
		t.Fatal(err)
	}
	outside := t.TempDir()
	proof := filepath.Join(outside, "proof")
	if err := os.WriteFile(proof, []byte("outside"), 0444); err != nil {
		t.Fatal(err)
	}
	if err := os.Chmod(outside, 0555); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = os.Chmod(outside, 0700) })
	if err := os.Symlink(outside, filepath.Join(d.home, "host-cache")); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(outside, filepath.Join(d.workspace, "local")); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink("missing", filepath.Join(d.home, "dangling")); err != nil {
		t.Fatal(err)
	}
	if err := e.Release(context.Background(), id); err != nil {
		t.Fatal(err)
	}
	info, err := os.Stat(outside)
	if err != nil || info.Mode().Perm() != 0555 {
		t.Fatalf("outside directory mode changed: %v %v", info, err)
	}
	if b, err := os.ReadFile(proof); err != nil || string(b) != "outside" {
		t.Fatalf("outside contents changed: %q %v", b, err)
	}
}

func TestReleaseReadOnlyHomeRejectsManagedPathLinks(t *testing.T) {
	for _, component := range []string{"root", "agents", "runtime", "home"} {
		t.Run(component, func(t *testing.T) {
			e := &Executor{o: Options{WorkRoot: filepath.Join(t.TempDir(), "root")}, handoffs: map[uuid.UUID]*RuntimeHandoff{}}
			id := uuid.New()
			d := e.dirs(id)
			if err := d.ensure(); err != nil {
				t.Fatal(err)
			}
			p := map[string]string{"root": e.o.WorkRoot, "agents": filepath.Dir(d.root), "runtime": d.root, "home": d.home}[component]
			moved := p + "-original"
			if err := os.Rename(p, moved); err != nil {
				t.Fatal(err)
			}
			if err := os.Symlink(moved, p); err != nil {
				t.Fatal(err)
			}
			if err := e.Release(context.Background(), id); err == nil {
				t.Fatal("managed path symlink accepted")
			}
			if _, err := os.Lstat(moved); err != nil {
				t.Fatalf("link target removed: %v", err)
			}
		})
	}
}

func TestReleaseReadOnlyHomeRejectsOtherUID(t *testing.T) {
	root := t.TempDir()
	child := filepath.Join(root, "child")
	if err := os.Mkdir(child, 0555); err != nil {
		t.Fatal(err)
	}
	f, err := os.Open(root)
	if err != nil {
		t.Fatal(err)
	}
	defer f.Close()
	// Exercise the actual owner check without requiring chown or a second user.
	if err = removeOwnedDirectoryAt(int(f.Fd()), "child", uint32(os.Getuid())+1); err == nil {
		t.Fatal("foreign directory owner accepted")
	}
	info, err := os.Stat(child)
	if err != nil || info.Mode().Perm() != 0555 {
		t.Fatalf("rejected directory changed: %v %v", info, err)
	}
}

func TestReleaseReadOnlyHomePermissionFailure(t *testing.T) {
	if os.Geteuid() == 0 {
		t.Skip("OS directory-access denial requires an unprivileged test uid")
	}
	e := &Executor{o: Options{WorkRoot: t.TempDir()}, handoffs: map[uuid.UUID]*RuntimeHandoff{}}
	id := uuid.New()
	d := e.dirs(id)
	if err := d.ensure(); err != nil {
		t.Fatal(err)
	}
	proof := filepath.Join(d.home, "proof")
	if err := os.WriteFile(proof, []byte("do not lose"), 0600); err != nil {
		t.Fatal(err)
	}
	if err := os.Chmod(d.home, 0000); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = os.Chmod(d.home, 0700) })
	if err := e.Release(context.Background(), id); err == nil {
		t.Fatal("unreadable HOME should fail without widening permissions")
	}
	info, err := os.Lstat(d.home)
	if err != nil || info.Mode().Perm() != 0000 {
		t.Fatalf("access-denied directory changed: %v %v", info, err)
	}
	if err := os.Chmod(d.home, 0700); err != nil { // inspect fixture after the failed release
		t.Fatal(err)
	}
	if b, err := os.ReadFile(proof); err != nil || string(b) != "do not lose" {
		t.Fatalf("failed release lost data: %q %v", b, err)
	}
}

func TestCleanupProtectsWorkingFolderThroughAlias(t *testing.T) {
	h := newHarness(t, nil, "")
	id := h.agent(nil)
	d := h.e.dirs(id)
	if err := d.ensure(); err != nil {
		t.Fatal(err)
	}
	alias := filepath.Join(t.TempDir(), "my-work")
	if err := os.Symlink(d.workspace, alias); err != nil {
		t.Fatal(err)
	}
	h.src.update(id, func(s *agentconfig.Snapshot) { s.WorkingDirectory = alias })
	h.src.deleted = []uuid.UUID{id}
	if err := os.WriteFile(filepath.Join(alias, "notes"), []byte("mine"), 0600); err != nil {
		t.Fatal(err)
	}
	if err := h.e.Release(t.Context(), id); err != nil {
		t.Fatal(err)
	}
	if err := h.e.CleanupStale(t.Context()); err != nil {
		t.Fatal(err)
	}
	if b, err := os.ReadFile(filepath.Join(alias, "notes")); err != nil || string(b) != "mine" {
		t.Fatalf("working folder changed through an alias: %q, %v", b, err)
	}
}

func TestCleanupStaleSkipsLinkedAgentRoot(t *testing.T) {
	h := newHarness(t, nil, "")
	id := h.agent(nil)
	d := h.e.dirs(id)
	if err := os.MkdirAll(filepath.Dir(d.root), 0700); err != nil {
		t.Fatal(err)
	}
	outside := t.TempDir()
	if err := os.Symlink(outside, d.root); err != nil {
		t.Fatal(err)
	}
	for _, name := range []string{"pi.pid", providerLinksFile} {
		if err := os.WriteFile(filepath.Join(outside, name), []byte("mine"), 0600); err != nil {
			t.Fatal(err)
		}
	}
	h.src.deleted = []uuid.UUID{id}
	if err := h.e.CleanupStale(t.Context()); err != nil {
		t.Fatal(err)
	}
	for _, name := range []string{"pi.pid", providerLinksFile} {
		if b, err := os.ReadFile(filepath.Join(outside, name)); err != nil || string(b) != "mine" {
			t.Errorf("outside file %s changed: %q, %v", name, b, err)
		}
	}
}

func TestReleaseUnlinksOnlyManagedProviderLinks(t *testing.T) {
	h := newHarness(t, nil, "")
	id := h.agent(nil)
	d := h.e.dirs(id)
	if err := d.ensure(); err != nil {
		t.Fatal(err)
	}
	outside := t.TempDir()
	link := filepath.Join(d.home, "local")
	if err := os.Symlink(outside, link); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink("my-file", filepath.Join(outside, "keep")); err != nil {
		t.Fatal(err)
	}
	record, _ := json.Marshal([]string{filepath.Join(link, "keep")})
	if err := os.WriteFile(filepath.Join(d.root, providerLinksFile), record, 0600); err != nil {
		t.Fatal(err)
	}
	if err := h.e.Release(t.Context(), id); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Lstat(d.root); !os.IsNotExist(err) {
		t.Fatalf("built-in folder remains: %v", err)
	}
	if target, err := os.Readlink(filepath.Join(outside, "keep")); err != nil || target != "my-file" {
		t.Fatalf("user link changed: %q, %v", target, err)
	}
}

func TestTemporaryTranscriptCopiesStayInAgentFolder(t *testing.T) {
	e := &Executor{o: Options{WorkRoot: t.TempDir()}}
	d := e.dirs(uuid.New())
	if err := d.ensure(); err != nil {
		t.Fatal(err)
	}
	src, outside := t.TempDir(), t.TempDir()
	name := uuid.NewString() + ".jsonl"
	if err := os.WriteFile(filepath.Join(src, name), []byte("transcript"), 0600); err != nil {
		t.Fatal(err)
	}
	dst := filepath.Join(d.sessions, "claude")
	if err := archiveClaudeTranscripts(src, d); err != nil {
		t.Fatal(err)
	}
	if b, err := os.ReadFile(filepath.Join(dst, name)); err != nil || string(b) != "transcript" {
		t.Fatalf("transcript copy: %q, %v", b, err)
	}
	if err := os.Rename(dst, dst+"-old"); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(outside, dst); err != nil {
		t.Fatal(err)
	}
	if err := archiveClaudeTranscripts(src, d); err == nil {
		t.Error("copied into a linked directory")
	}
	if _, err := os.Lstat(filepath.Join(outside, name)); !os.IsNotExist(err) {
		t.Fatalf("wrote outside the Agent folder: %v", err)
	}
}
