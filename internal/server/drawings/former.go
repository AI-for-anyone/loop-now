package drawings

import (
	"context"
	"errors"
	"io"
	"os"
	"slices"
	"time"

	"loop-now/internal/server/store"
)

const (
	// formerFor is how long a file that was replaced is still looked at: a program that had it open when that happened
	// writes into it a moment later.
	formerFor = 2 * time.Second
	// While someone draws there is a new one with each stroke. formersMost is how many of a drawing are open at most, more
	// than anyone draws in that time, and formersBytes how much room they may take on the disk, where the last two always
	// may stay.
	formersMost  = 128
	formersBytes = 64 << 20
)

// former is a drawing's file that was replaced. It has no name any more, so nothing of it is left in the folder, whatever
// happens to the server; but it is still open here, because another program may have written it just before, or have
// opened it to write straight into it. What that program writes is taken over like any change from outside.
type former struct {
	file  *os.File
	held  *scene    // what was in it when it was last looked at
	at    stamp     // the file with that
	tried stamp     // the file when what was in it was no drawing: half of one, or something else
	since time.Time // when it was replaced
}

// keepFormer keeps the file that was just replaced (nil where that cannot be done). The caller holds e.mu.
func (e *entry) keepFormer(file *os.File, held *scene, at stamp, now time.Time) {
	if file == nil {
		return
	}
	e.formers = append(e.formers, &former{file: file, held: held, at: at, since: now})
	size := int64(0)
	for _, f := range e.formers {
		size += f.at.size
	}
	for len(e.formers) > formersMost || (len(e.formers) > 2 && size > formersBytes) {
		i := max(0, slices.IndexFunc(e.formers, func(f *former) bool { return !f.written() })) // the oldest
		size -= e.formers[i].at.size
		_ = e.formers[i].file.Close()
		e.formers = slices.Delete(e.formers, i, i+1)
	}
}

func (f *former) stamp() stamp {
	info, err := f.file.Stat()
	if err != nil {
		return f.at
	}
	return stampOf(info)
}

// written reports whether a program wrote into the file since it was last looked at.
func (f *former) written() bool { return f.stamp() != f.at }

// read returns what a program wrote into the file since the last look; nil when there is nothing new, or nothing that is
// a drawing yet.
func (f *former) read(now time.Time) (*scene, stamp) {
	at := f.stamp()
	if at == f.at || at == f.tried {
		return nil, at
	}
	if at.size <= MaxBytes {
		data, err := io.ReadAll(io.NewSectionReader(f.file, 0, at.size))
		if err != nil || f.stamp() != at {
			return nil, at // it is being written right now
		}
		if sc, err := parseScene(data, now); err == nil {
			return sc, at
		}
	}
	f.tried = at
	return nil, at
}

// over reports whether the file need not be looked at any longer.
func (f *former) over(now time.Time) bool {
	age, at := now.Sub(f.since), f.stamp()
	switch {
	case age < formerFor:
		return false
	case at == f.at:
		return true
	case at == f.tried:
		return now.Sub(time.Unix(0, at.time)) >= fresh
	default: // the drawing cannot be changed now; what was written is as good as new for as long as one from outside
		return age >= unseenFor
	}
}

// change is what a program changed that wrote sc into the file, as a change of what the drawing is now. The program does
// not know what came since the file was replaced, so only what it made different from the file counts.
func (f *former) change(e *entry, sc *scene, now time.Time) edit {
	m := mergeOutside(f.held, sc, &e.was, now)
	in := parsed{elements: m.changed, settings: AppState{}}
	for name, value := range m.scene.appState {
		if !sameJSON(f.held.appState[name], value) {
			in.settings[name] = value
		}
	}
	ed, _ := in.mergeInto(e.scene, now)
	for id, p := range sc.pictures {
		if f.held.pictures[id] == nil && ed.scene.pictures[id] == nil {
			ed.scene.pictures[id] = p
		}
	}
	return ed
}

// takeFormers takes over what was written into the former files of a drawing. When it returns an error the drawing is to
// be looked at again. The caller holds e.mu, and e.scene is the content at d.
func (s *Service) takeFormers(ctx context.Context, e *entry, d store.Drawing, root *os.Root) (store.Drawing, error) {
	for _, f := range slices.Clone(e.formers) { // a change adds one
		now := s.now()
		sc, at := f.read(now)
		if sc == nil {
			continue
		}
		var err error
		if ed := f.change(e, sc, now); len(ed.changed) > 0 || ed.settings || len(ed.scene.pictures) > len(e.scene.pictures) {
			d, err = s.write(ctx, e, d, root, byFile, ed)
		}
		if errors.Is(err, errFileChanged) {
			return d, err // what is in the drawing's file comes first
		}
		f.held, f.at = sc, at
		if err != nil {
			s.warn("could not take over what another program wrote into the file of a drawing while it was replaced", d.ID, err)
			return d, err
		}
	}
	return d, nil
}

// lookAtFormers takes over what was written into the former files of a drawing when nobody uses it, and closes those that
// are over; all of them when the server ends. The caller holds e.mu.
func (s *Service) lookAtFormers(ctx context.Context, e *entry, all bool) {
	if slices.ContainsFunc(e.formers, func(f *former) bool { at := f.stamp(); return at != f.at && at != f.tried }) {
		_, root, err := s.content(ctx, e)
		closeRoot(root)
		if ignoreNotFound(err) != nil && !errors.Is(err, errFileChanged) && !errors.Is(err, errDoubt) {
			s.warn("could not look at a drawing", e.id, err)
		}
	}
	now := s.now()
	e.formers = slices.DeleteFunc(e.formers, func(f *former) bool {
		if !all && !f.over(now) {
			return false
		}
		if f.written() {
			s.warn("what another program wrote into the file of a drawing while it was replaced is not a drawing, or could not be taken over", e.id, errUnreadable)
		}
		_ = f.file.Close()
		return true
	})
}
