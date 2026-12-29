package drawings

import (
	"crypto/rand"
	"encoding/hex"
	"errors"
	"io"
	"io/fs"
	"os"
	"strings"
	"time"

	"loop-now/internal/privatefs"
	"loop-now/internal/server/folders"
)

// errFileChanged: another program wrote or removed the file since it was read. Look at it again.
var errFileChanged = errors.New("the file was changed by another program")

// tempPrefix begins the names of files that are being written. Files that begin with a dot are no drawings.
const tempPrefix = ".loop-now-tmp-"

// stamp tells whether another program wrote a file: its size and time are looked at instead of reading it.
type stamp struct {
	size, time int64 // bytes, nanoseconds since 1970
}

func stampOf(info fs.FileInfo) stamp { return stamp{info.Size(), info.ModTime().UnixNano()} }

// lookAt returns the stamp of a drawing's file; fs.ErrNotExist when there is no regular file of that name. A symbolic
// link is none: what it points to is not in the folder.
func lookAt(root *os.Root, name string) (fs.FileInfo, error) {
	info, err := root.Lstat(name)
	if err != nil {
		return nil, err
	}
	if !info.Mode().IsRegular() {
		return nil, fs.ErrNotExist
	}
	return info, nil
}

// readFile reads a file of at most limit bytes, with its stamp from before that: when it is written meanwhile, the next
// look finds another one. The stamp also comes with errTooLarge, and when the file is there but cannot be opened.
func readFile(root *os.Root, name string, limit int64) ([]byte, stamp, error) {
	info, err := lookAt(root, name)
	if err != nil {
		return nil, stamp{}, err
	}
	f, err := root.Open(name)
	if err != nil {
		return nil, stampOf(info), err
	}
	defer f.Close()
	opened, err := f.Stat()
	if err != nil {
		return nil, stamp{}, err
	}
	if !os.SameFile(info, opened) { // replaced in between, by what is not known
		return nil, stamp{}, errFileChanged
	}
	at := stampOf(opened)
	if at.size > limit {
		return nil, at, errTooLarge
	}
	data, err := io.ReadAll(io.LimitReader(f, limit+1))
	if err != nil {
		return nil, stamp{}, err
	}
	if int64(len(data)) > limit {
		return nil, at, errTooLarge
	}
	return data, at, nil
}

// beforeReplace runs between the last look at a file and its replacing, and afterReplace right after that, for tests.
var beforeReplace, afterReplace func()

// replaceFile gives a file other content, in one step, if it is still the one with the stamp seen; errFileChanged when
// it is not. It returns the new stamp and, where it can, the former file, open and without a name: another program may
// have written it in the last moment, so that it is no longer the one with the stamp seen, or still be about to.
func replaceFile(root *os.Root, name string, data []byte, seen stamp) (mine stamp, old *os.File, err error) {
	info, err := lookAt(root, name)
	if errors.Is(err, fs.ErrNotExist) || (err == nil && stampOf(info) != seen) {
		return stamp{}, nil, errFileChanged
	}
	if err != nil {
		return stamp{}, nil, err
	}
	temp, mine, err := writeTemp(root, data, info.Mode().Perm())
	if err != nil {
		return stamp{}, nil, err
	}
	defer func() { _ = root.Remove(temp) }()
	if beforeReplace != nil {
		beforeReplace()
	}
	dir, err := root.Open(".")
	if err != nil {
		return stamp{}, nil, err
	}
	defer dir.Close()
	switch err := exchange(dir, temp, name); {
	case errors.Is(err, errors.ErrUnsupported):
		if info, err := lookAt(root, name); err != nil || stampOf(info) != seen {
			return stamp{}, nil, errFileChanged
		}
		return mine, nil, root.Rename(temp, name)
	case errors.Is(err, fs.ErrNotExist):
		return stamp{}, nil, errFileChanged
	case err != nil:
		return stamp{}, nil, err
	}
	if afterReplace != nil {
		afterReplace()
	}
	// The former file has the temporary name now. It does not go back when another program has just written it: by then
	// that program may have read the new one and go on from there.
	info, err = lookAt(root, temp)
	if err == nil {
		if old, err = root.Open(temp); err == nil {
			return mine, old, nil
		}
		if stampOf(info) == seen {
			return mine, nil, nil // nobody can look at it later then, as where files cannot be exchanged
		}
	}
	// It is something else, or cannot be read: it is not lost, and the next look says what it is.
	if err := exchange(dir, temp, name); err != nil {
		return stamp{}, nil, err
	}
	return stamp{}, nil, errFileChanged
}

// createFile makes a file; fs.ErrExist when there is one of that name.
func createFile(root *os.Root, name string, data []byte) (stamp, error) {
	temp, mine, err := writeTemp(root, data, 0o644)
	if err != nil {
		return stamp{}, err
	}
	defer func() { _ = root.Remove(temp) }()
	return mine, moveFile(root, temp, root, name)
}

// moveFile moves a file to a name that must be free, in the same folder or another one; fs.ErrExist when it is not.
func moveFile(from *os.Root, name string, to *os.Root, next string) error {
	source, err := from.Open(".")
	if err != nil {
		return err
	}
	defer source.Close()
	target, err := to.Open(".")
	if err != nil {
		return err
	}
	defer target.Close()
	err = renameNew(source, name, target, next)
	if errors.Is(err, errors.ErrUnsupported) {
		if _, err := to.Lstat(next); err == nil {
			return fs.ErrExist
		}
		err = folders.RenameAt(source, name, target, next)
	}
	if !privatefs.IsCrossDevice(err) {
		return err
	}
	return copyFile(from, name, to, next)
}

// copyFile moves a file between two file systems.
func copyFile(from *os.Root, name string, to *os.Root, next string) error {
	in, err := from.Open(name)
	if err != nil {
		return err
	}
	defer in.Close()
	info, err := in.Stat()
	if err != nil {
		return err
	}
	out, err := to.OpenFile(next, os.O_WRONLY|os.O_CREATE|os.O_EXCL, info.Mode().Perm())
	if err != nil {
		return err
	}
	_, err = io.Copy(out, in)
	if err = errors.Join(err, out.Close()); err == nil {
		err = to.Chtimes(next, info.ModTime(), info.ModTime())
	}
	if err != nil {
		_ = to.Remove(next)
		return err
	}
	return from.Remove(name)
}

// writeTemp writes a new file under a temporary name and returns the name and its stamp.
func writeTemp(root *os.Root, data []byte, mode fs.FileMode) (string, stamp, error) {
	var b [8]byte
	_, _ = rand.Read(b[:])
	name := tempPrefix + hex.EncodeToString(b[:])
	f, err := root.OpenFile(name, os.O_WRONLY|os.O_CREATE|os.O_EXCL, mode)
	if err != nil {
		return "", stamp{}, err
	}
	_, err = f.Write(data)
	if err == nil {
		err = f.Chmod(mode)
	}
	if err == nil {
		err = flush(f)
	}
	var info fs.FileInfo
	if err == nil {
		info, err = f.Stat()
	}
	if err = errors.Join(err, f.Close()); err != nil {
		_ = root.Remove(name)
		return "", stamp{}, err
	}
	return name, stampOf(info), nil
}

// dropOldTemp removes a file that a killed server was writing.
func dropOldTemp(root *os.Root, entry fs.DirEntry, now time.Time) {
	if !strings.HasPrefix(entry.Name(), tempPrefix) {
		return
	}
	if info, err := entry.Info(); err == nil && info.Mode().IsRegular() && now.Sub(info.ModTime()) > time.Hour {
		_ = root.Remove(entry.Name())
	}
}
