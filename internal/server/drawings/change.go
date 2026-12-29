package drawings

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"time"

	"loop-now/internal/server/apperr"
	"loop-now/internal/server/store"
)

// edit is a change of a drawing: the scene after it and what of it is new.
type edit struct {
	scene    *scene
	changed  []*element
	settings bool
	client   *string // the window that sent it
	restored *string // the old version someone went back to
}

// parsed is a change someone sent, checked.
type parsed struct {
	elements []*element
	settings AppState
	client   *string
}

func (c Change) parse() (parsed, error) {
	var out parsed
	var problems []apperr.FieldError
	for i, raw := range c.Elements {
		e, err := parseElement(raw)
		if err != nil {
			problems = append(problems, apperr.Field(fmt.Sprintf("elements[%d]", i), err.Error()))
			if len(problems) == 10 {
				break
			}
			continue
		}
		out.elements = append(out.elements, e)
	}
	if len(c.AppState) > 0 {
		out.settings = AppState{}
	}
	for name, value := range c.AppState {
		check := settingChecks[name]
		if check == nil || !json.Valid(value) || !check(fields(c.AppState)) {
			problems = append(problems, apperr.Field("appState."+name, "is no setting of a drawing, or of the wrong type"))
			continue
		}
		out.settings[name] = oneLine(value)
	}
	if len(problems) > 0 {
		return out, apperr.Validation(problems...)
	}
	if c.ClientID != "" {
		out.client = &c.ClientID
	}
	return out, nil
}

// mergeInto merges a change into a scene. outdated are the elements that were not taken because the scene has a newer
// state of them that says something else.
func (c parsed) mergeInto(sc *scene, now time.Time) (ed edit, outdated []string) {
	ed = edit{scene: sc.clone(), client: c.client}
	next := ed.scene
	at := map[string]int{} // where an element is in changed
	for _, e := range c.elements {
		current := next.elements[e.id]
		if current == nil && e.deleted && e.updated != 0 && e.updated < float64(millis(now.Add(-keepDeleted))) {
			continue // it was deleted long ago, here nobody knows it any more
		}
		if !newer(e, current) {
			if !sameContent(e, current) {
				outdated = append(outdated, e.id)
			}
			continue
		}
		fix := map[string]any{}
		if e.index == "" && current != nil && current.index != "" {
			fix["index"] = current.index
		} else if e.index == "" && !e.deleted {
			fix["index"] = placesBetween(next.top(), "", 1)[0]
		}
		if e.deleted && (current == nil || !current.deleted) && !near(e.updated, now) {
			fix["updated"] = millis(now) // from now on it is kept for a day, whatever the clock of the window says
		}
		if len(fix) > 0 {
			e = e.with(fix)
		}
		next.elements[e.id] = e
		if i, ok := at[e.id]; ok {
			ed.changed[i] = e
			continue
		}
		at[e.id] = len(ed.changed)
		ed.changed = append(ed.changed, e)
	}
	for name, value := range c.settings {
		if !sameJSON(next.appState[name], value) {
			next.appState[name] = value
			ed.settings = true
		}
	}
	return ed, outdated
}

// changedSince returns the elements of a change that are not in the scene now what they were in the one it was made from.
func (c parsed) changedSince(from, now *scene) []string {
	var out []string
	for _, e := range c.elements {
		before, current := from.elements[e.id], now.elements[e.id]
		if before == current {
			continue
		}
		if before == nil || current == nil || before.version != current.version || before.nonce != current.nonce {
			out = append(out, e.id)
		}
	}
	return out
}

// near reports whether a time in milliseconds is within an hour of now.
func near(ms float64, now time.Time) bool {
	return ms > float64(millis(now.Add(-time.Hour))) && ms < float64(millis(now.Add(time.Hour)))
}

// write saves a change: first into the file, in one step, then the row, and then the windows are told. A change without
// new elements or settings (a picture) is no new revision. errFileChanged when another program wrote the file since it
// was read; then nothing has happened. What one writes in the last moment is in the former file (takeFormers). The caller holds e.mu, and e.scene is the content at d.
func (s *Service) write(ctx context.Context, e *entry, d store.Drawing, root *os.Root, by store.DrawingBy, ed edit) (store.Drawing, error) {
	now, before, next := s.now(), e.scene, d
	ed.scene.sweep(now)
	if live := ed.scene.live(); live > MaxElements {
		return d, apperr.TooLarge(fmt.Sprintf("A drawing can have at most %d elements.", MaxElements))
	}
	data, err := ed.scene.fit(MaxBytes, now)
	if errors.Is(err, errTooLarge) {
		return d, apperr.TooLarge(fmt.Sprintf("A drawing can be at most %d MiB with its pictures.", MaxBytes>>20))
	}
	if err != nil {
		return d, err
	}
	save := store.DrawingSave{}
	var old *scene
	content := len(ed.changed) > 0 || ed.settings
	if content {
		save.Version, old = s.versionBefore(ctx, e, d, by, ed.restored != nil)
		next.Revision, next.By, next.UpdatedAt, next.ElementCount = d.Revision+1, by, now, ed.scene.live()
		next.Worker = worker(by, d.Worker)
		if ed.restored != nil {
			next.Restored = next.Revision
		}
		save.Changed = ids(ed.changed)
	}
	for id := range before.elements {
		if ed.scene.elements[id] == nil {
			save.Purged = append(save.Purged, id)
		}
	}
	seen := stamp{d.FileSize, d.FileTime}
	at, replaced, err := replaceFile(root, d.File, data, seen)
	if err != nil {
		return d, err
	}
	e.keepFormer(replaced, before, seen, now)
	next.FileSize, next.FileTime, next.Ahead = at.size, at.time, false
	save.Drawing = next
	if err := s.saveWithVersion(ctx, e, save, old); err != nil {
		e.scene = nil // the next look finds the file changed and takes it over
		return d, err
	}
	for id := range ed.scene.pictures {
		if before.pictures[id] == nil {
			e.newPictures = true
		}
	}
	e.scene, e.row, e.changedAt, e.used = ed.scene, &next, now, now
	if content {
		var settings AppState
		if ed.settings {
			settings = ed.scene.appState
		}
		e.was.note(before, ed.changed, settings, now)
		s.tellContent(e, next, ed)
		s.broughtBack(next, before, ed.changed)
		s.draws(e, actorOf(by))
	}
	return next, nil
}

// versionBefore is oldVersion for a change that must not fail because of it.
func (s *Service) versionBefore(ctx context.Context, e *entry, d store.Drawing, by store.DrawingBy, always bool) (*store.DrawingVersion, *scene) {
	v, old, err := s.oldVersion(ctx, e, d, by, always)
	if err != nil {
		s.warn("could not look up the old versions of a drawing", d.ID, err)
		return nil, nil
	}
	return v, old
}

// saveWithVersion saves a row, with the old version to keep and its content. A version that cannot be kept does not
// stop the change.
func (s *Service) saveWithVersion(ctx context.Context, e *entry, in store.DrawingSave, old *scene) error {
	if in.Version != nil {
		pictures, err := s.keepScene(in.Drawing.ID, versionFile(in.Version.ID), old)
		if err != nil {
			s.warn("could not keep an old version of a drawing", in.Drawing.ID, err)
			in.Version = nil
		} else {
			in.Version.Pictures = pictures
		}
	}
	if err := s.save(ctx, in); err != nil {
		return err
	}
	if len(in.Changed) > 0 {
		e.workedAt[who(in.Drawing.By)] = s.now()
	}
	if in.Version != nil {
		e.lastRead, e.lastVersion = true, in.Version
		if err := s.tidyVersions(ctx, in.Drawing); err != nil {
			s.warn("could not remove old versions of a drawing", in.Drawing.ID, err)
		}
	}
	return nil
}

// change makes a change of a drawing's content, again and again until no other program wrote the file in between.
func (s *Service) change(ctx context.Context, e *entry, by Actor, edited func(d store.Drawing) (edit, bool, error)) (store.Drawing, error) {
	for range attempts {
		d, root, err := s.writable(ctx, e)
		if err != nil {
			return d, err
		}
		ed, some, err := edited(d)
		if err != nil || !some {
			closeRoot(root)
			return d, err
		}
		next, err := s.write(ctx, e, d, root, byOf(by), ed)
		if n := len(e.formers); err == nil && n > 0 && e.formers[n-1].written() {
			_, _ = s.takeFormers(ctx, e, next, root) // it was written in the last moment; what fails is tried again at the next look
		}
		closeRoot(root)
		if !errors.Is(err, errFileChanged) {
			return next, err
		}
	}
	return store.Drawing{}, errFileChanged
}
