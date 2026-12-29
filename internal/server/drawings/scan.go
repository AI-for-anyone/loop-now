package drawings

import (
	"context"
	"errors"
	"io/fs"
	"os"
	"slices"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/google/uuid"

	"loop-now/internal/server/store"
)

// unsettledFor is how long after the last time of the folder or of a file in it the folder is looked through again: a
// program may be writing there, and writing into a file does not change the time of the folder.
const unsettledFor = 5 * time.Second

// folderTime is the time of a project's folder of drawings, which changes when a file comes, goes or is replaced; 0
// without a folder.
func (s *Service) folderTime(project uuid.UUID) (int64, error) {
	info, err := os.Lstat(s.folderPath(project))
	if errors.Is(err, fs.ErrNotExist) {
		return 0, nil
	}
	if err != nil {
		return 0, err
	}
	return info.ModTime().UnixNano(), nil
}

// drawingFiles returns the drawings' files in a folder by name; root is nil when there is no folder.
func drawingFiles(root *os.Root) (map[string]fs.FileInfo, error) {
	files := map[string]fs.FileInfo{}
	if root == nil {
		return files, nil
	}
	dir, err := root.Open(".")
	if err != nil {
		return nil, err
	}
	defer dir.Close()
	entries, err := dir.ReadDir(-1)
	if err != nil {
		return nil, err
	}
	for _, entry := range entries {
		name := entry.Name()
		if strings.HasPrefix(name, ".") {
			dropOldTemp(root, entry, time.Now())
			continue
		}
		if !strings.HasSuffix(name, fileExt) || !entry.Type().IsRegular() || !utf8.ValidString(name) {
			continue
		}
		info, err := entry.Info()
		if errors.Is(err, fs.ErrNotExist) {
			continue
		}
		if err != nil {
			return nil, err
		}
		files[name] = info
	}
	return files, nil
}

// scan looks through the folder of a project: files that are new, changed or gone. The caller holds p.mu.
func (s *Service) scan(ctx context.Context, p *project) error {
	at, err := s.folderTime(p.id)
	if err != nil {
		return err
	}
	root, err := s.openFolder(p.id)
	if err != nil && !errors.Is(err, fs.ErrNotExist) {
		return err
	}
	defer closeRoot(root)
	newest := at
	// What may only be being written is looked at a second time, all together after one wait.
	for _, sure := range []bool{false, true} {
		files, err := drawingFiles(root)
		if err != nil {
			return err
		}
		doubt, err := s.compare(ctx, p, root, files, sure)
		if err != nil {
			return err
		}
		for _, info := range files {
			newest = max(newest, info.ModTime().UnixNano())
		}
		if !doubt {
			break
		}
		select {
		case <-time.After(settling):
		case <-ctx.Done():
			return ctx.Err()
		}
	}
	p.looked, p.folderTime, p.unsettled = true, at, time.Since(time.Unix(0, newest)) < unsettledFor
	return nil
}

// compare brings the rows of a project in line with its files. doubt: something is to be looked at again in a moment.
func (s *Service) compare(ctx context.Context, p *project, root *os.Root, files map[string]fs.FileInfo, sure bool) (doubt bool, err error) {
	rows, err := s.Store.ListDrawings(ctx, &p.id)
	if err != nil {
		return false, err
	}
	known := map[string]bool{}
	for _, d := range rows {
		known[d.File] = true
	}
	var errs []error
	note := func(err error) {
		if errors.Is(err, errDoubt) || errors.Is(err, errFileChanged) {
			doubt = true
		} else if err != nil {
			errs = append(errs, err)
		}
	}
	for _, d := range rows {
		info := files[d.File]
		if info == nil {
			if file := s.otherSpelling(root, d.File, files, known); file != "" {
				known[file] = true
				note(s.respelled(ctx, d.ID, d.File, file))
				info = files[file]
			}
		}
		if info != nil && stampOf(info) == (stamp{d.FileSize, d.FileTime}) && (d.Problem != "" || (d.KeptRevision != nil && *d.KeptRevision == d.Revision)) {
			continue
		}
		if info == nil && !sure {
			doubt = true
			continue
		}
		note(s.lookAgain(ctx, d.ID))
	}
	for file := range files {
		if !known[file] {
			note(s.adopt(ctx, p, root, file, sure))
		}
	}
	return doubt, errors.Join(errs...)
}

// otherSpelling returns the name a file has now when another program only changed upper and lower case (or how accents
// are encoded) in it, and both names mean the same file here.
func (s *Service) otherSpelling(root *os.Root, file string, files map[string]fs.FileInfo, known map[string]bool) string {
	if root == nil {
		return ""
	}
	info, err := lookAt(root, file)
	if err != nil {
		return ""
	}
	for name, other := range files {
		if !known[name] && os.SameFile(info, other) {
			return name
		}
	}
	return ""
}

func (s *Service) respelled(ctx context.Context, id uuid.UUID, from, to string) error {
	e := s.lock(id)
	defer s.unlock(e)
	d, err := s.Store.GetDrawing(ctx, id)
	if err != nil || d.DeletedAt != nil || d.File != from {
		return err
	}
	d.File = to
	if err := s.save(ctx, store.DrawingSave{Drawing: d}); err != nil {
		return err
	}
	e.row = &d
	s.tellChanged(e, d)
	return nil
}

// lookAgain looks at the file of a drawing, and keeps a copy of what it holds when there is none.
func (s *Service) lookAgain(ctx context.Context, id uuid.UUID) error {
	e := s.lock(id)
	defer s.unlock(e)
	inMemory := e.scene != nil
	d, root, err := s.look(ctx, e)
	if err != nil {
		return ignoreNotFound(err)
	}
	closeRoot(root)
	if d.Problem != "" || inMemory { // what is in memory is kept by the watching
		return nil
	}
	if d.KeptRevision == nil || *d.KeptRevision != d.Revision {
		if _, root, err = s.content(ctx, e); err != nil {
			return ignoreNotFound(err)
		}
		closeRoot(root)
		err = s.refreshCopy(ctx, e)
	}
	e.empty()
	return err
}

// adopt takes a file that has no row for a drawing: the one whose file of this name was gone, or a new one.
func (s *Service) adopt(ctx context.Context, p *project, root *os.Root, file string, sure bool) error {
	r, err := s.read(root, file, sure)
	if errors.Is(err, fs.ErrNotExist) {
		return nil
	}
	if err != nil {
		return err
	}
	if old, ok, err := s.Store.GoneDrawing(ctx, p.id, file); err != nil {
		return err
	} else if ok {
		e := s.lock(old.ID)
		defer s.unlock(e)
		if err := s.takeFile(ctx, e, old, root, r, true); err != nil {
			return err
		}
		e.empty()
		return nil
	}
	at := fileChangedAt(r.at, time.Time{}, s.now())
	d := store.Drawing{ID: uuid.Must(uuid.NewV7()), ProjectID: p.id, File: file, CreatedAt: at, UpdatedAt: at, By: byFile, Worker: who(byFile), Revision: 1, Problem: r.problem,
		FileSize: r.at.size, FileTime: r.at.time}
	e := s.lock(d.ID)
	defer s.unlock(e)
	if r.scene != nil {
		d.ElementCount = r.scene.live()
		if err := s.keepLast(r.scene, &d); err != nil {
			s.warn("could not keep a copy of a drawing", d.ID, err)
		}
	}
	if err := s.save(ctx, store.DrawingSave{Drawing: d, New: true}); err != nil {
		return err
	}
	s.tellList(e, EventCreated, Changed{Drawing: view(d)})
	return nil
}

// names tells which names of drawings are taken in a folder, without regard to case; whatever is there takes its name,
// a folder and a link too.
func names(root *os.Root) (func(name string) bool, error) {
	dir, err := root.Open(".")
	if err != nil {
		return nil, err
	}
	defer dir.Close()
	list, err := dir.Readdirnames(-1)
	if err != nil {
		return nil, err
	}
	return func(name string) bool {
		if _, err := root.Lstat(name + fileExt); err == nil {
			return true
		}
		return slices.ContainsFunc(list, func(other string) bool { return strings.EqualFold(other, name+fileExt) })
	}, nil
}
