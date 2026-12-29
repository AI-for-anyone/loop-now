package drawings

import (
	"context"
	"encoding/json"
	"errors"
	"io/fs"
	"log/slog"
	"maps"
	"mime"
	"os"
	"regexp"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/google/uuid"

	"loop-now/internal/server/apperr"
	"loop-now/internal/server/coord"
	"loop-now/internal/server/store"
)

// Service keeps the drawings. Every function that is given the id of a drawing returns not_found for one that does not
// exist or is deleted (Undelete: one that cannot be brought back any more). Those that need its content return
// drawing_unreadable while its file cannot be read as a drawing.
//
// A drawing is its file. The row beside it gives it an id and says who changed it when, and of a drawing in use the
// content is in memory. Another program can change the file at any time: before each use the file's size and time are
// compared with those of the row, and a file that differs is merged first (takeFile).
type Service struct {
	Store      *store.Store
	Events     *coord.Coord // the streams; nil: nobody is told
	ContextDir string       // the folder of the context folders (folders.ContextFolder)
	KeepDir    string       // where old versions and deleted drawings are kept (keep.go)
	Log        *slog.Logger
	Now        func() time.Time // time.Now when nil
	// CameBack hears of a drawing that was deleted, or whose file was gone or could not be read, and is there again, and
	// of one that went back to an old version. Of a progress drawing it also hears when somebody brings back a deleted
	// element, as undo does. It is called in the middle of that, so it must not wait for the Service.
	CameBack func(Drawing)

	mu           sync.Mutex
	entries      map[uuid.UUID]*entry
	projects     map[uuid.UUID]*project
	listWatchers int
	running      bool          // the watching (watch.go)
	drawingFor   time.Duration // instead of the constant, for tests
	closed       bool
	stop         chan struct{}
	loops        sync.WaitGroup
}

func notFound() error { return apperr.NotFound("Drawing") }

// List returns the drawings of a project, or of all projects when projectID is nil, last changed first.
func (s *Service) List(ctx context.Context, projectID *uuid.UUID) ([]Drawing, error) {
	var projects []uuid.UUID
	if projectID != nil {
		if _, err := s.Store.GetProject(ctx, *projectID); err != nil {
			return nil, err
		}
		projects = []uuid.UUID{*projectID}
	} else {
		var err error
		if projects, err = s.Store.DrawingProjects(ctx); err != nil {
			return nil, err
		}
	}
	for _, id := range projects {
		s.lookThrough(ctx, id, false)
	}
	rows, err := s.Store.ListDrawings(ctx, projectID)
	if err != nil {
		return nil, err
	}
	out := make([]Drawing, len(rows))
	for i, d := range rows {
		out[i] = view(d)
	}
	return out, nil
}

// Get returns a drawing and the revision of its content, without the content.
func (s *Service) Get(ctx context.Context, id uuid.UUID) (Drawing, int64, error) {
	e := s.lock(id)
	defer s.unlock(e)
	d, root, err := s.look(ctx, e)
	if err != nil {
		return Drawing{}, 0, err
	}
	closeRoot(root)
	return view(d), d.Revision, nil
}

// Open returns a drawing with its content.
func (s *Service) Open(ctx context.Context, id uuid.UUID) (Content, error) {
	e := s.lock(id)
	defer s.unlock(e)
	d, root, err := s.content(ctx, e)
	if err != nil {
		return Content{}, err
	}
	closeRoot(root)
	changes, err := s.Store.DrawingElementChanges(ctx, id)
	if err != nil {
		return Content{}, err
	}
	c := Content{Drawing: view(d), Revision: d.Revision, Elements: raws(e.scene.sorted(false)), DeletedElements: raws(e.scene.sorted(true)),
		scene: e.scene, AppState: e.scene.appState, Restored: d.Restored, FileIDs: slices.AppendSeq([]string{}, maps.Keys(e.scene.pictures)), LastChanges: make(map[string]ElementChange, len(changes))}
	slices.Sort(c.FileIDs)
	for element, change := range changes {
		c.LastChanges[element] = ElementChange{By: actorOf(change.By), At: change.At, Revision: change.Revision}
	}
	return c, nil
}

// defaultName is what a new drawing is called that is given no name.
const defaultName = "Untitled"

// Create makes a drawing in a project. A name that is taken gets a number.
func (s *Service) Create(ctx context.Context, projectID uuid.UUID, by Actor, in Input) (Drawing, error) {
	if _, err := s.Store.GetProject(ctx, projectID); err != nil {
		return Drawing{}, err
	}
	name := defaultName
	if in.Name != "" {
		clean, err := cleanName(in.Name)
		if err != nil {
			return Drawing{}, apperr.Invalid("name", err.Error())
		}
		name = clean
	}
	sc := newScene()
	switch {
	case in.CopyOf != nil && len(in.Scene) > 0:
		return Drawing{}, apperr.Validation(apperr.Field("copyOf", "Give either copyOf or scene."), apperr.Field("scene", "Give either copyOf or scene."))
	case in.CopyOf != nil:
		original, err := s.copyOf(ctx, projectID, *in.CopyOf)
		if err != nil {
			return Drawing{}, err
		}
		sc = original.scene
		if in.Name == "" {
			name = original.name
		}
	case len(in.Scene) > 0:
		parsed, err := parseScene(in.Scene, s.now())
		if errors.Is(err, errTooLarge) {
			return Drawing{}, tooLarge()
		}
		if err != nil {
			return Drawing{}, apperr.Invalid("scene", "Must be the content of an .excalidraw file.")
		}
		sc = parsed
	}
	now := s.now()
	sc.sweep(now)
	data, err := sc.fit(MaxBytes, now)
	if err != nil {
		return Drawing{}, tooLarge()
	}

	p := s.project(projectID)
	p.mu.Lock()
	defer p.mu.Unlock()
	s.scanned(p, s.scan(ctx, p))
	d := store.Drawing{ID: uuid.Must(uuid.NewV7()), ProjectID: projectID, CreatedAt: now, UpdatedAt: now, By: byOf(by), Worker: worker(byOf(by), ""), Revision: 1, ElementCount: sc.live(), Progress: in.Progress}
	e := s.lock(d.ID)
	defer s.unlock(e)
	root, err := s.makeFolder(projectID)
	if err != nil {
		return Drawing{}, err
	}
	defer root.Close()
	at, err := s.withFreeName(root, name, func(file string) (stamp, error) {
		d.File = file
		return createFile(root, file, data)
	})
	if err != nil {
		return Drawing{}, err
	}
	d.FileSize, d.FileTime = at.size, at.time
	if err := s.keepLast(sc, &d); err != nil {
		s.warn("could not keep a copy of a drawing", d.ID, err)
	}
	if err := s.save(ctx, store.DrawingSave{Drawing: d, New: true, Changed: ids(append(sc.sorted(false), sc.sorted(true)...))}); err != nil {
		_ = root.Remove(d.File)
		return Drawing{}, err
	}
	e.scene, e.row, e.used, e.keptAt = sc, &d, now, now
	e.workedAt[who(d.By)] = now
	s.tellList(e, EventCreated, Changed{Drawing: view(d)})
	s.draws(e, by)
	return view(d), nil
}

func tooLarge() error {
	return apperr.TooLarge("A drawing can be at most 20 MiB with its pictures and have at most 10000 elements.")
}

type original struct {
	name  string
	scene *scene
}

// copyOf returns what a copy of a drawing begins with: what it shows, without what was deleted.
func (s *Service) copyOf(ctx context.Context, projectID, id uuid.UUID) (original, error) {
	e := s.lock(id)
	defer s.unlock(e)
	d, root, err := s.content(ctx, e)
	closeRoot(root)
	if apperr.Is(err, apperr.CodeNotFound) || (err == nil && d.ProjectID != projectID) {
		return original{}, apperr.Invalid("copyOf", "Must be a drawing of this project.")
	}
	if err != nil {
		return original{}, err
	}
	return original{nameOf(d.File), e.scene.visible()}, nil
}

// withFreeName calls place with the first file name for name that is free, and with the next one when another program
// took that in the meantime.
func (s *Service) withFreeName(root *os.Root, name string, place func(file string) (stamp, error)) (stamp, error) {
	for range attempts {
		taken, err := names(root)
		if err != nil {
			return stamp{}, err
		}
		at, err := place(freeName(name, taken) + fileExt)
		if !errors.Is(err, fs.ErrExist) {
			return at, err
		}
	}
	return stamp{}, fs.ErrExist
}

// Apply merges a change into a drawing, element by element: the higher version wins, with the same version the lower
// versionNonce. When it returns without an error the change is saved, and is still there when the server is killed. It
// notes who changed each element (Content.LastChanges) and tells the windows that have the drawing open.
func (s *Service) Apply(ctx context.Context, id uuid.UUID, by Actor, change Change) (Applied, error) {
	in, err := change.parse()
	if err != nil {
		return Applied{}, err
	}
	e := s.lock(id)
	defer s.unlock(e)
	var outdated []string
	d, err := s.change(ctx, e, by, func(store.Drawing) (edit, bool, error) {
		if change.From != nil {
			if outdated = in.changedSince(change.From.scene, e.scene); len(outdated) > 0 {
				return edit{}, false, nil
			}
		}
		var ed edit
		ed, outdated = in.mergeInto(e.scene, s.now())
		return ed, len(ed.changed) > 0 || ed.settings, nil
	})
	if err != nil {
		return Applied{}, err
	}
	return Applied{Revision: d.Revision, Outdated: outdated}, nil
}

// Rename gives a drawing, and its file, another name; name_conflict when another drawing of the project has it.
func (s *Service) Rename(ctx context.Context, id uuid.UUID, name string) (Drawing, error) {
	name, err := cleanName(name)
	if err != nil {
		return Drawing{}, apperr.Invalid("name", err.Error())
	}
	return s.moving(ctx, id, func(e *entry, d store.Drawing, root *os.Root) (store.Drawing, error) {
		file := name + fileExt
		if d.File == file {
			return d, nil
		}
		conflict := apperr.Conflict(apperr.CodeNameConflict, "Another drawing of this project has this name.")
		here, err := root.Lstat(d.File)
		if err != nil {
			return d, err
		}
		if there, err := root.Lstat(file); err == nil && os.SameFile(here, there) {
			err = root.Rename(d.File, file) // only upper and lower case differ
			if err != nil {
				return d, err
			}
		} else {
			taken, err := names(root)
			if err != nil {
				return d, err
			}
			if taken(name) && !strings.EqualFold(d.File, file) {
				return d, conflict
			}
			if err := moveFile(root, d.File, root, file); errors.Is(err, fs.ErrExist) {
				return d, conflict
			} else if err != nil {
				return d, err
			}
		}
		next := d
		next.File = file
		if err := s.save(ctx, store.DrawingSave{Drawing: next}); err != nil {
			_ = root.Rename(file, d.File)
			return d, err
		}
		e.row = &next
		s.tellChanged(e, next)
		return next, nil
	})
}

// moving runs what changes the name or the place of a drawing's file, with the locks for that.
func (s *Service) moving(ctx context.Context, id uuid.UUID, move func(e *entry, d store.Drawing, root *os.Root) (store.Drawing, error)) (Drawing, error) {
	d, err := s.Store.GetDrawing(ctx, id)
	if err != nil {
		return Drawing{}, err
	}
	p := s.project(d.ProjectID)
	p.mu.Lock()
	defer p.mu.Unlock()
	s.scanned(p, s.scan(ctx, p)) // names are free again when their files are gone
	e := s.lock(id)
	defer s.unlock(e)
	d, root, err := s.look(ctx, e)
	if err != nil {
		return Drawing{}, err
	}
	defer root.Close()
	d, err = move(e, d, root)
	if errors.Is(err, fs.ErrNotExist) { // removed since the look a moment ago
		return Drawing{}, notFound()
	}
	if err != nil {
		return Drawing{}, err
	}
	return view(d), nil
}

// Remove deletes a drawing; Undelete brings it back for 30 days.
func (s *Service) Remove(ctx context.Context, id uuid.UUID) error {
	_, err := s.moving(ctx, id, func(e *entry, d store.Drawing, root *os.Root) (store.Drawing, error) {
		if err := s.refreshCopy(ctx, e); err != nil {
			return d, err
		}
		d = *e.row
		kept, err := s.openKept(id)
		if err != nil {
			return d, err
		}
		defer kept.Close()
		if err := kept.Remove(deletedFile); err != nil && !errors.Is(err, fs.ErrNotExist) {
			return d, err
		}
		if err := moveFile(root, d.File, kept, deletedFile); err != nil {
			return d, err
		}
		now := s.now()
		d.DeletedAt = &now
		if err := s.save(ctx, store.DrawingSave{Drawing: d}); err != nil {
			_ = moveFile(kept, deletedFile, root, d.File)
			return d, err
		}
		e.empty()
		e.row = &d
		s.tellRemoved(e, d)
		return d, nil
	})
	return err
}

func (s *Service) openKept(id uuid.UUID) (*os.Root, error) {
	if err := os.MkdirAll(s.keptFolder(id), 0o700); err != nil {
		return nil, err
	}
	return os.OpenRoot(s.keptFolder(id))
}

// Undelete brings a deleted drawing back, and returns one that is not deleted as it is.
func (s *Service) Undelete(ctx context.Context, id uuid.UUID) (Drawing, error) {
	if d, _, err := s.Get(ctx, id); err == nil || !apperr.Is(err, apperr.CodeNotFound) {
		return d, err
	}
	d, err := s.Store.GetDrawing(ctx, id)
	if err != nil {
		return Drawing{}, err
	}
	p := s.project(d.ProjectID)
	p.mu.Lock()
	defer p.mu.Unlock()
	s.scanned(p, s.scan(ctx, p))
	e := s.lock(id)
	defer s.unlock(e)
	if d, err = s.Store.GetDrawing(ctx, id); err != nil {
		return Drawing{}, err
	}
	if d.DeletedAt == nil { // its file came back, or someone else was faster
		return view(d), nil
	}
	now := s.now()
	if now.Sub(*d.DeletedAt) > keepRemoved {
		return Drawing{}, notFound()
	}
	root, err := s.makeFolder(d.ProjectID)
	if err != nil {
		return Drawing{}, err
	}
	defer root.Close()
	next := d
	next.DeletedAt, next.Gone = nil, false
	at, err := s.bringBack(root, &next)
	if err != nil {
		return Drawing{}, err
	}
	next.FileSize, next.FileTime = at.size, at.time
	if err := s.save(ctx, store.DrawingSave{Drawing: next}); err != nil {
		return Drawing{}, err // the file is a new drawing then
	}
	e.empty()
	e.row = &next
	s.tellBack(e, next)
	return view(next), nil
}

// bringBack puts the file of a deleted drawing back into the folder, or makes it anew of the copy when it was removed
// from outside.
func (s *Service) bringBack(root *os.Root, d *store.Drawing) (stamp, error) {
	name := nameOf(d.File)
	if kept, err := s.openKept(d.ID); err != nil {
		return stamp{}, err
	} else if _, err := lookAt(kept, deletedFile); err == nil {
		defer kept.Close()
		return s.withFreeName(root, name, func(file string) (stamp, error) {
			if err := moveFile(kept, deletedFile, root, file); err != nil {
				return stamp{}, err
			}
			d.File = file
			info, err := lookAt(root, file)
			if err != nil {
				return stamp{}, err
			}
			return stampOf(info), nil
		})
	} else {
		_ = kept.Close()
	}
	sc, err := s.keptSceneOf(d.ID, lastFile)
	if err != nil {
		s.warn("could not read the copy of a drawing", d.ID, err)
		return stamp{}, notFound()
	}
	if d.KeptRevision == nil || *d.KeptRevision != d.Revision {
		d.Revision++ // the windows had something newer
		revision := d.Revision
		d.KeptRevision = &revision
	}
	d.Problem, d.ElementCount, d.Ahead = "", sc.live(), false
	return s.withFreeName(root, name, func(file string) (stamp, error) {
		d.File = file
		return createFile(root, file, sc.encode())
	})
}

// File returns a picture of a drawing.
func (s *Service) File(ctx context.Context, id uuid.UUID, fileID string) (File, error) {
	e := s.lock(id)
	defer s.unlock(e)
	_, root, err := s.writable(ctx, e)
	if err != nil {
		return File{}, err
	}
	closeRoot(root)
	p := e.scene.pictures[fileID]
	if p == nil {
		return File{}, apperr.NotFound("Picture")
	}
	kind, data, err := p.decode()
	if err != nil {
		return File{}, apperr.NotFound("Picture")
	}
	return File{ID: fileID, MimeType: kind, Data: data}, nil
}

var pictureID = regexp.MustCompile(`^[A-Za-z0-9._-]{1,128}$`)

// PutFile saves a picture with a drawing, before the change with the element that shows it. It is no change of the
// content: no new revision, no event.
func (s *Service) PutFile(ctx context.Context, id uuid.UUID, file File) error {
	kind, _, err := mime.ParseMediaType(file.MimeType)
	switch {
	case !pictureID.MatchString(file.ID):
		return apperr.Invalid("fileId", "Must be 1 to 128 letters, digits, dots, hyphens and underscores.")
	case err != nil || !slices.Contains(FileTypes, kind):
		return apperr.Invalid("Content-Type", "Must be the type of a picture: "+strings.Join(FileTypes, ", ")+".")
	case len(file.Data) == 0:
		return apperr.Invalid("body", "Must not be empty.")
	case int64(len(file.Data)) > MaxFileBytes:
		return apperr.TooLarge("A picture in a drawing can be at most 4 MiB.")
	}
	file.MimeType = kind
	e := s.lock(id)
	defer s.unlock(e)
	_, err = s.change(ctx, e, Person(), func(store.Drawing) (edit, bool, error) {
		now := s.now()
		p, sc := newPicture(file, now), e.scene.clone()
		if old := sc.pictures[file.ID]; old != nil && old.key == p.key {
			// It is there. When no element shows it yet, its day begins again.
			if _, shown := sc.shown()[file.ID]; shown || old.created > millis(now.Add(-time.Hour)) {
				return edit{}, false, nil
			}
		}
		sc.pictures[file.ID] = p
		return edit{scene: sc}, true, nil
	})
	return err
}

// Versions returns the old versions of a drawing, newest first.
func (s *Service) Versions(ctx context.Context, id uuid.UUID) ([]Version, error) {
	if err := s.exists(ctx, id); err != nil {
		return nil, err
	}
	rows, err := s.Store.DrawingVersions(ctx, id)
	if err != nil {
		return nil, err
	}
	out := make([]Version, len(rows))
	for i, v := range rows {
		out[i] = Version{ID: v.ID.String(), UpdatedAt: v.UpdatedAt, UpdatedBy: actorOf(v.By), ElementCount: v.ElementCount}
	}
	return out, nil
}

func (s *Service) exists(ctx context.Context, id uuid.UUID) error {
	d, err := s.Store.GetDrawing(ctx, id)
	if err == nil && d.DeletedAt != nil {
		return notFound()
	}
	return err
}

// Version returns an old version as an .excalidraw file with its pictures (the DrawingFile schema).
func (s *Service) Version(ctx context.Context, id uuid.UUID, versionID string) (json.RawMessage, error) {
	if err := s.exists(ctx, id); err != nil {
		return nil, err
	}
	sc, err := s.version(ctx, id, versionID)
	if err != nil {
		return nil, err
	}
	return sc.encode(), nil
}

// version reads an old version of a drawing.
func (s *Service) version(ctx context.Context, id uuid.UUID, versionID string) (*scene, error) {
	wanted, err := uuid.Parse(versionID)
	if err != nil {
		return nil, apperr.NotFound("Old version")
	}
	rows, err := s.Store.DrawingVersions(ctx, id)
	if err != nil {
		return nil, err
	}
	if !slices.ContainsFunc(rows, func(v store.DrawingVersion) bool { return v.ID == wanted }) {
		return nil, apperr.NotFound("Old version")
	}
	sc, err := s.keptSceneOf(id, versionFile(wanted))
	if errors.Is(err, fs.ErrNotExist) {
		return nil, apperr.NotFound("Old version")
	}
	return sc, err
}

// Restore goes back to an old version, as a change like any other; what the drawing holds now is kept as an old version
// first.
func (s *Service) Restore(ctx context.Context, id uuid.UUID, versionID string, by Actor) (Applied, error) {
	e := s.lock(id)
	defer s.unlock(e)
	d, err := s.change(ctx, e, by, func(d store.Drawing) (edit, bool, error) {
		old, err := s.version(ctx, id, versionID)
		if err != nil {
			return edit{}, false, err
		}
		ed := backTo(old, e.scene, s.now())
		ed.restored = &versionID
		return ed, len(ed.changed) > 0 || ed.settings, nil
	})
	if err == nil {
		s.cameBack(d)
	}
	return Applied{Revision: d.Revision}, err
}

// LeaveAlone makes a progress drawing an ordinary one.
func (s *Service) LeaveAlone(ctx context.Context, id uuid.UUID) error {
	e := s.lock(id)
	defer s.unlock(e)
	d, err := s.Store.GetDrawing(ctx, id)
	if err != nil || !d.Progress {
		return err
	}
	if err := s.Store.EndProgressDrawing(ctx, id); err != nil {
		return err
	}
	if d.Progress = false; e.row != nil {
		e.row = &d
	}
	if d.DeletedAt == nil {
		s.tellChanged(e, d)
	}
	return nil
}

// backTo is the change that makes of the scene now what it was in an old version: the elements become newer than what
// anyone has.
func backTo(old, now *scene, at time.Time) edit {
	ed := edit{scene: now.clone()}
	take := func(e *element) {
		ed.scene.elements[e.id] = e
		ed.changed = append(ed.changed, e)
	}
	for _, e := range old.sorted(false) {
		current := now.elements[e.id]
		if current == nil {
			take(e.madeAfter(e.version, map[string]any{"updated": millis(at)}))
		} else if !sameContent(e, current) {
			take(e.madeAfter(max(e.version, current.version), map[string]any{"updated": millis(at)}))
		}
	}
	for _, e := range now.sorted(false) {
		if old.elements[e.id] == nil {
			take(e.madeAfter(e.version, map[string]any{"isDeleted": true, "updated": millis(at)}))
		}
	}
	settings := maps.Clone(old.appState)
	for name := range now.appState {
		if _, ok := settings[name]; !ok {
			settings[name] = settingDefaults[name]
		}
	}
	for name, value := range settings {
		if !sameJSON(now.appState[name], value) {
			ed.settings = true
		}
	}
	ed.scene.appState = settings
	maps.Copy(ed.scene.pictures, old.pictures)
	return ed
}
