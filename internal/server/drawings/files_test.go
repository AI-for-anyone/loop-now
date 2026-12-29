package drawings

import (
	"errors"
	"io"
	"io/fs"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"
)

func openDir(t *testing.T) (*os.Root, string) {
	t.Helper()
	dir := t.TempDir()
	root, err := os.OpenRoot(dir)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = root.Close() })
	return root, dir
}

func write(t *testing.T, path, text string) {
	t.Helper()
	if err := os.WriteFile(path, []byte(text), 0o644); err != nil {
		t.Fatal(err)
	}
}

func text(t testing.TB, path string) string {
	t.Helper()
	b, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	return string(b)
}

func onlyFiles(t *testing.T, dir string, want ...string) {
	t.Helper()
	list, _ := os.ReadDir(dir)
	var got []string
	for _, e := range list {
		got = append(got, e.Name())
	}
	if strings.Join(got, "|") != strings.Join(want, "|") {
		t.Errorf("files: %q, want %q", got, want)
	}
}

// A file is replaced only while it is the one that was read.
func TestReplaceAFile(t *testing.T) {
	root, dir := openDir(t)
	path := filepath.Join(dir, "a")
	write(t, path, "one")
	_ = os.Chmod(path, 0o600)
	_, seen, err := readFile(root, "a", 100)
	if err != nil {
		t.Fatal(err)
	}
	next, old, err := replaceFile(root, "a", []byte("two!"), seen)
	if err != nil || text(t, path) != "two!" {
		t.Fatalf("replace: %v, %q", err, text(t, path))
	}
	if old != nil { // where files can be exchanged
		defer old.Close()
		if data, err := io.ReadAll(old); err != nil || string(data) != "one" {
			t.Errorf("the former file: %q, %v", data, err)
		}
	}
	if info, _ := os.Stat(path); stampOf(info) != next || (runtime.GOOS != "windows" && info.Mode().Perm() != 0o600) {
		t.Errorf("it returns the stamp of the new file and keeps the permissions: %v", info.Mode())
	}
	write(t, path, "someone else")
	if _, _, err := replaceFile(root, "a", []byte("three"), next); !errors.Is(err, errFileChanged) || text(t, path) != "someone else" {
		t.Errorf("a file changed since then stays: %v, %q", err, text(t, path))
	}
	onlyFiles(t, dir, "a")
}

// Another program may write the file in the moment between the last look at it and the replacing: then what it wrote is
// in the former file. What cannot be looked at later stays in its place.
func TestReplaceWhileAnotherProgramWrites(t *testing.T) {
	root, dir := openDir(t)
	if d, err := root.Open("."); err == nil {
		write(t, filepath.Join(dir, "x"), "x")
		write(t, filepath.Join(dir, "y"), "y")
		if errors.Is(exchange(d, "x", "y"), errors.ErrUnsupported) {
			t.Skip("this file system cannot exchange two files")
		}
		_ = d.Close()
		_ = os.Remove(filepath.Join(dir, "x"))
		_ = os.Remove(filepath.Join(dir, "y"))
	}
	path := filepath.Join(dir, "a")
	renamed := func() {
		write(t, path+".new", "someone else")
		if err := os.Rename(path+".new", path); err != nil {
			t.Fatal(err)
		}
	}
	for name, c := range map[string]struct {
		other func()
		stays bool
	}{
		"in place":    {func() { write(t, path, "someone else") }, false},
		"by renaming": {renamed, false},
		"a file that cannot be read": {func() {
			renamed()
			if err := os.Chmod(path, 0); err != nil {
				t.Fatal(err)
			}
		}, true},
		"a link": {func() {
			if err := errors.Join(os.Remove(path), os.Symlink("elsewhere", path)); err != nil {
				t.Fatal(err)
			}
		}, true},
	} {
		if name == "a file that cannot be read" && os.Getuid() == 0 {
			continue // root reads every file
		}
		_ = os.Remove(path)
		write(t, path, "one")
		_, seen, err := readFile(root, "a", 100)
		if err != nil {
			t.Fatal(err)
		}
		beforeReplace = c.other
		mine, old, err := replaceFile(root, "a", []byte("two"), seen)
		beforeReplace = nil
		info, _ := os.Lstat(path)
		if c.stays {
			if !errors.Is(err, errFileChanged) || old != nil || (info.Mode().IsRegular() && info.Mode().Perm() != 0) {
				t.Errorf("%s: %v, %v", name, err, info.Mode())
			}
		} else if err != nil || old == nil || text(t, path) != "two" || stampOf(info) != mine {
			t.Errorf("%s: %v, %q", name, err, text(t, path))
		} else if data, err := io.ReadAll(old); err != nil || string(data) != "someone else" {
			t.Errorf("%s: the former file: %q, %v", name, data, err)
		}
		if old != nil {
			_ = old.Close()
		}
		onlyFiles(t, dir, "a")
	}
}

// A new file never takes the place of one that is there, whatever the case of its letters where that is the same file.
func TestCreateAFile(t *testing.T) {
	root, dir := openDir(t)
	stamp, err := createFile(root, "a", []byte("new"))
	if err != nil || text(t, filepath.Join(dir, "a")) != "new" {
		t.Fatal(err)
	}
	if info, _ := os.Stat(filepath.Join(dir, "a")); stampOf(info) != stamp {
		t.Error("the stamp of the new file")
	}
	if _, err := createFile(root, "a", []byte("newer")); !errors.Is(err, fs.ErrExist) || text(t, filepath.Join(dir, "a")) != "new" {
		t.Errorf("a file that is there: %v", err)
	}
	onlyFiles(t, dir, "a")
}

// Only a regular file directly in the folder is read, and no more than its limit.
func TestReadAFile(t *testing.T) {
	root, dir := openDir(t)
	secret := filepath.Join(t.TempDir(), "secret")
	write(t, secret, "secret")
	if err := os.Symlink(secret, filepath.Join(dir, "link")); err != nil {
		t.Skip("no symlinks here")
	}
	write(t, filepath.Join(dir, "large"), strings.Repeat("x", 101))
	write(t, filepath.Join(dir, "fits"), strings.Repeat("x", 100))
	_ = os.Mkdir(filepath.Join(dir, "folder"), 0o755)
	for name, want := range map[string]error{"link": fs.ErrNotExist, "folder": fs.ErrNotExist, "none": fs.ErrNotExist, "large": errTooLarge, "fits": nil} {
		data, stamp, err := readFile(root, name, 100)
		if !errors.Is(err, want) {
			t.Errorf("%s: %q %v, want %v", name, data, err, want)
		}
		if (name == "large" || name == "fits") && (stamp.size == 0 || stamp.time == 0 || time.Since(time.Unix(0, stamp.time)) > time.Minute) {
			t.Errorf("%s: the stamp %+v", name, stamp)
		}
	}
}
