package drawings

import (
	"context"
	"errors"
	"io/fs"
	"os"
	"time"

	"loop-now/internal/server/apperr"
	"loop-now/internal/server/store"
)

const (
	// settling is how long a file that is missing or broken may be in the middle of being written: it is looked at again
	// after that before anyone is told.
	settling = 100 * time.Millisecond
	// fresh is how long ago a file was written for that to be likely.
	fresh = 2 * time.Second
	// attempts is how often a file that another program keeps writing is looked at in one request.
	attempts = 10
)

// errDoubt: the file is missing or broken, but perhaps only for this moment.
var errDoubt = errors.New("the file may be being written")

// reading is what a file holds: a scene, or why it cannot be opened.
type reading struct {
	scene   *scene
	problem string
	at      stamp
}

// read reads a drawing's file; fs.ErrNotExist when there is none. Unless sure, errDoubt when it should be looked at
// again in a moment.
func (s *Service) read(root *os.Root, file string, sure bool) (reading, error) {
	data, at, err := readFile(root, file, MaxBytes)
	switch {
	case errors.Is(err, errTooLarge):
		return reading{problem: store.DrawingTooLarge, at: at}, nil
	case errors.Is(err, fs.ErrPermission) && at != stamp{}:
		// The time of a file does not change when it may be read again, so any later look is to try it.
		return reading{problem: store.DrawingUnreadable, at: stamp{size: -1}}, nil
	case (errors.Is(err, fs.ErrNotExist) || errors.Is(err, errFileChanged)) && !sure:
		return reading{}, errDoubt
	case err != nil:
		return reading{}, err
	}
	sc, err := parseScene(data, s.now())
	switch {
	case errors.Is(err, errTooLarge):
		return reading{problem: store.DrawingTooLarge, at: at}, nil
	case err != nil && !sure && time.Since(time.Unix(0, at.time)) < fresh:
		return reading{}, errDoubt
	case err != nil:
		return reading{problem: store.DrawingUnreadable, at: at}, nil
	}
	return reading{scene: sc, at: at}, nil
}

// look returns the row of a drawing after taking over what another program did to its file; not_found when the drawing
// is deleted or its file is gone. The caller holds e.mu.
func (s *Service) look(ctx context.Context, e *entry) (store.Drawing, *os.Root, error) {
	d, err := s.Store.GetDrawing(ctx, e.id)
	if err != nil {
		e.empty()
		return store.Drawing{}, nil, err
	}
	e.row = &d
	if d.DeletedAt != nil {
		return store.Drawing{}, nil, notFound()
	}
	root, err := s.openFolder(d.ProjectID)
	if err != nil && !errors.Is(err, fs.ErrNotExist) {
		return store.Drawing{}, nil, err
	}
	for try := 0; try < attempts; try++ {
		if root == nil {
			err = fs.ErrNotExist
			if try == 0 {
				err = errDoubt
			}
		} else if info, lookErr := lookAt(root, d.File); lookErr == nil && stampOf(info) == (stamp{d.FileSize, d.FileTime}) {
			return d, root, nil
		} else {
			var r reading
			if r, err = s.read(root, d.File, try > 0); err == nil {
				if err = s.takeFile(ctx, e, d, root, r, false); err == nil {
					return *e.row, root, nil
				}
			}
		}
		switch {
		case errors.Is(err, errDoubt), errors.Is(err, errFileChanged):
			select {
			case <-time.After(settling):
			case <-ctx.Done():
				closeRoot(root)
				return store.Drawing{}, nil, ctx.Err()
			}
			if root == nil {
				root, _ = s.openFolder(d.ProjectID)
			}
			continue
		case errors.Is(err, fs.ErrNotExist):
			err = s.fileGone(ctx, e, d)
			if err == nil {
				err = notFound()
			}
		}
		break
	}
	closeRoot(root)
	return store.Drawing{}, nil, err
}

func closeRoot(root *os.Root) {
	if root != nil {
		_ = root.Close()
	}
}

// content is look for those who need what the drawing holds: afterwards it is in e.scene, with what was written into its
// former files.
func (s *Service) content(ctx context.Context, e *entry) (store.Drawing, *os.Root, error) {
	for range attempts {
		d, root, err := s.look(ctx, e)
		if err != nil {
			return d, nil, err
		}
		if d.Problem != "" {
			closeRoot(root)
			return d, nil, problemError(d)
		}
		e.used = s.now()
		if e.scene == nil {
			err = s.load(e, d, root)
		}
		if err == nil {
			if d, err = s.takeFormers(ctx, e, d, root); err == nil {
				return d, root, nil
			}
			closeRoot(root)
			continue
		}
		closeRoot(root)
		if !errors.Is(err, fs.ErrNotExist) && !errors.Is(err, errFileChanged) {
			return d, nil, err
		}
		// It was written since the look a moment ago.
	}
	return store.Drawing{}, nil, errFileChanged
}

// load reads what a drawing holds into memory; errFileChanged when its file is not the one of d.
func (s *Service) load(e *entry, d store.Drawing, root *os.Root) error {
	// What the drawing holds is ahead of its file: the copy has it all.
	if d.Ahead && d.KeptRevision != nil && *d.KeptRevision == d.Revision {
		sc, err := s.keptSceneOf(d.ID, lastFile)
		if err == nil {
			e.scene = sc
			return nil
		}
		s.warn("could not read the copy of a drawing", d.ID, err)
	}
	r, err := s.read(root, d.File, true)
	if err != nil {
		return err
	}
	if r.scene == nil || r.at != (stamp{d.FileSize, d.FileTime}) {
		return errFileChanged
	}
	e.scene = r.scene
	return nil
}

// problemError says why a drawing cannot be opened.
func problemError(d store.Drawing) error {
	if d.Problem == store.DrawingTooLarge {
		return apperr.TooLarge("The file of this drawing is larger than a drawing may be.")
	}
	return errNotReadable()
}

func errNotReadable() error {
	return apperr.Conflict(apperr.CodeDrawingUnreadable, "The file of this drawing cannot be read as a drawing right now. It was left as it is.")
}

// writable is content for a change: a file that cannot be opened, for whatever reason, is not written, and the change
// can be sent again once it can.
func (s *Service) writable(ctx context.Context, e *entry) (store.Drawing, *os.Root, error) {
	d, root, err := s.content(ctx, e)
	if err != nil && d.Problem != "" {
		return d, nil, errNotReadable()
	}
	return d, root, err
}

// takeFile takes over a file that another program wrote. back: the drawing was gone and its file is there again.
// errFileChanged when the file was written once more in the meantime. The caller holds e.mu.
func (s *Service) takeFile(ctx context.Context, e *entry, d store.Drawing, root *os.Root, r reading, back bool) error {
	now, next := s.now(), d
	next.FileSize, next.FileTime, next.DeletedAt, next.Gone = r.at.size, r.at.time, nil, false
	if r.problem != "" {
		if next.Problem = r.problem; !back && d.Problem == next.Problem && d.FileSize == next.FileSize && d.FileTime == next.FileTime {
			return nil // still not to be opened
		}
		// What it held before is kept: when the file is whole again it is merged with that.
		if err := s.refreshCopy(ctx, e); err != nil {
			s.warn("could not keep a copy of a drawing", d.ID, err)
		} else if e.row != nil && e.row.DeletedAt == nil {
			next.KeptRevision, next.KeptPictures = e.row.KeptRevision, e.row.KeptPictures
			e.scene = nil
		}
		next.ElementCount = 0
		if err := s.save(ctx, store.DrawingSave{Drawing: next}); err != nil {
			return err
		}
		e.row = &next
		if back {
			s.tellBack(e, next)
		} else if d.Problem != next.Problem {
			s.tellChanged(e, next)
		}
		return nil
	}

	prior := e.scene
	if prior == nil && d.KeptRevision != nil {
		var err error
		if prior, err = s.keptSceneOf(d.ID, lastFile); err != nil {
			s.warn("could not read the copy of a drawing", d.ID, err)
			prior = nil
		}
	}
	m := merged{scene: r.scene, changed: append(r.scene.sorted(false), r.scene.sorted(true)...), settings: true}
	if prior != nil {
		m = mergeOutside(prior, r.scene, &e.was, now)
	}
	ahead := m.ahead
	if m.rewrite {
		if at, err := s.rewrite(e, root, d.File, m.scene, r); errors.Is(err, errFileChanged) {
			return err
		} else if err != nil {
			s.warn("could not write a drawing back into its file", d.ID, err)
			ahead = true
		} else {
			next.FileSize, next.FileTime, ahead = at.size, at.time, false
		}
	}
	save := store.DrawingSave{}
	var old *scene
	changed := len(m.changed) > 0 || m.settings
	next.Problem, next.ElementCount, next.Ahead = "", m.scene.live(), ahead
	if changed {
		e.scene = prior
		save.Version, old = s.versionBefore(ctx, e, d, byFile, false)
		next.Revision, next.By, next.UpdatedAt, next.Worker = d.Revision+1, byFile, fileChangedAt(r.at, d.UpdatedAt, now), who(byFile)
		if prior != nil {
			save.Changed = ids(m.changed)
		}
	}
	if changed || ahead || next.KeptRevision == nil {
		if err := s.keepLast(m.scene, &next); err != nil {
			s.warn("could not keep a copy of a drawing", d.ID, err)
			next.Ahead = false
		}
	}
	save.Drawing = next
	if err := s.saveWithVersion(ctx, e, save, old); err != nil {
		e.scene = nil
		return err
	}
	e.scene, e.row, e.keptAt, e.newPictures = m.scene, &next, now, false
	if back {
		s.tellBack(e, next)
		return nil
	}
	if d.Problem != "" {
		s.tellChanged(e, next)
		s.cameBack(next)
	}
	if changed {
		s.tellContent(e, next, edit{scene: m.scene, changed: m.changed, settings: m.settings})
		s.broughtBack(next, prior, m.changed)
	}
	return nil
}

// rewrite writes a drawing into the file that another program wrote a moment ago. The caller holds e.mu.
func (s *Service) rewrite(e *entry, root *os.Root, file string, sc *scene, wrote reading) (stamp, error) {
	now := s.now()
	data, err := sc.fit(MaxBytes, now)
	if err != nil {
		return stamp{}, err
	}
	at, replaced, err := replaceFile(root, file, data, wrote.at)
	if err == nil {
		e.keepFormer(replaced, wrote.scene, wrote.at, now)
	}
	return at, err
}

// fileChangedAt is when a file was changed, as far as its time can be believed.
func fileChangedAt(at stamp, after, now time.Time) time.Time {
	t := time.Unix(0, at.time).UTC().Truncate(time.Microsecond)
	if at.time == 0 || t.After(now) || t.Before(after) {
		return now
	}
	return t
}

// fileGone marks a drawing whose file was removed from outside; what it held last is kept.
func (s *Service) fileGone(ctx context.Context, e *entry, d store.Drawing) error {
	if err := s.refreshCopy(ctx, e); err != nil {
		s.warn("could not keep a copy of a drawing", d.ID, err)
	} else if e.row != nil {
		d = *e.row
	}
	now := s.now()
	d.DeletedAt, d.Gone = &now, true
	if err := s.save(ctx, store.DrawingSave{Drawing: d}); err != nil {
		return err
	}
	e.empty()
	e.row = &d
	s.tellRemoved(e, d)
	return nil
}
