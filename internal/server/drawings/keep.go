package drawings

import (
	"compress/gzip"
	"context"
	"encoding/json"
	"errors"
	"io/fs"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"time"

	"github.com/google/uuid"

	"loop-now/internal/server/store"
)

// What is kept of a drawing outside the project's folder, in <KeepDir>/<drawing id>:
//
//	last.json.gz           what it held last, for when its file is removed from outside
//	versions/<id>.json.gz  the old versions
//	pictures/<key>         the pictures of all of them, each once
//	deleted.excalidraw     its file, while it is deleted
const (
	lastFile    = "last"
	deletedFile = "deleted" + fileExt
)

const (
	maxVersions  = 50
	versionEvery = 5 * time.Minute
	// atOnce: who changed the drawing this short ago still works on it; somebody else's change in between is not one
	// going on after the other, and keeping a version for each stroke would push out all the others.
	atOnce = 2 * time.Second
	// keepRemoved is how long a deleted drawing can be brought back.
	keepRemoved = 30 * 24 * time.Hour
)

// keptScene is a scene in a file of the kept folder. Files are the pictures by id, each with its key.
type keptScene struct {
	Elements []json.RawMessage `json:"elements"`
	AppState AppState          `json:"appState"`
	Files    map[string]string `json:"files"`
}

func (s *Service) keptFolder(id uuid.UUID) string { return filepath.Join(s.KeepDir, id.String()) }

func versionFile(id uuid.UUID) string { return filepath.Join("versions", id.String()) }

// keepScene writes a scene into the kept folder and returns the keys of its pictures.
func (s *Service) keepScene(id uuid.UUID, name string, sc *scene) ([]string, error) {
	folder := s.keptFolder(id)
	if err := os.MkdirAll(filepath.Join(folder, "versions"), 0o700); err != nil {
		return nil, err
	}
	if err := os.MkdirAll(filepath.Join(folder, "pictures"), 0o700); err != nil {
		return nil, err
	}
	kept := keptScene{Elements: append(raws(sc.sorted(false)), raws(sc.sorted(true))...), AppState: sc.appState, Files: map[string]string{}}
	keys := []string{}
	for id, p := range sc.pictures {
		kept.Files[id] = p.key
		if slices.Contains(keys, p.key) {
			continue
		}
		keys = append(keys, p.key)
		path := filepath.Join(folder, "pictures", p.key)
		if _, err := os.Lstat(path); err == nil {
			continue
		}
		if err := writeKept(path, func(f *os.File) error { _, err := f.Write(p.raw); return err }); err != nil {
			return nil, err
		}
	}
	slices.Sort(keys)
	return keys, writeKept(filepath.Join(folder, name+".json.gz"), func(f *os.File) error {
		z, _ := gzip.NewWriterLevel(f, gzip.BestSpeed)
		return errors.Join(json.NewEncoder(z).Encode(kept), z.Close())
	})
}

// writeKept writes a file of the kept folder in one step.
func writeKept(path string, write func(*os.File) error) error {
	f, err := os.CreateTemp(filepath.Dir(path), tempPrefix)
	if err != nil {
		return err
	}
	if err = errors.Join(write(f), f.Close()); err == nil {
		err = os.Rename(f.Name(), path)
	}
	if err != nil {
		_ = os.Remove(f.Name())
	}
	return err
}

// keptSceneOf reads a scene of the kept folder.
func (s *Service) keptSceneOf(id uuid.UUID, name string) (*scene, error) {
	folder := s.keptFolder(id)
	f, err := os.Open(filepath.Join(folder, name+".json.gz"))
	if err != nil {
		return nil, err
	}
	defer f.Close()
	z, err := gzip.NewReader(f)
	if err != nil {
		return nil, err
	}
	var kept keptScene
	if err := json.NewDecoder(z).Decode(&kept); err != nil {
		return nil, err
	}
	sc := newScene()
	for _, raw := range kept.Elements {
		e, err := parseElement(raw)
		if err != nil {
			return nil, err
		}
		sc.elements[e.id] = e
	}
	if kept.AppState != nil {
		sc.appState = kept.AppState
	}
	for id, key := range kept.Files {
		raw, err := os.ReadFile(filepath.Join(folder, "pictures", key))
		if err != nil {
			return nil, err
		}
		if p := parsePicture(id, raw, s.now()); p != nil {
			sc.pictures[id] = p
		}
	}
	return sc, nil
}

// keepLast keeps what a drawing holds and notes that in its row d, which the caller saves.
func (s *Service) keepLast(sc *scene, d *store.Drawing) error {
	keys, err := s.keepScene(d.ID, lastFile, sc)
	if err != nil {
		return err
	}
	revision := d.Revision
	d.KeptRevision, d.KeptPictures = &revision, keys
	return nil
}

// unkept reports whether the copy of what is in memory is out of date. The caller holds e.mu.
func (e *entry) unkept() bool {
	return e.scene != nil && e.row != nil && e.row.DeletedAt == nil && (e.newPictures || e.row.KeptRevision == nil || *e.row.KeptRevision != e.row.Revision)
}

// refreshCopy brings the copy up to date. The caller holds e.mu.
func (s *Service) refreshCopy(ctx context.Context, e *entry) error {
	if !e.unkept() {
		return nil
	}
	d := *e.row
	if err := s.keepLast(e.scene, &d); err != nil {
		return err
	}
	if err := s.save(ctx, store.DrawingSave{Drawing: d}); err != nil {
		return err
	}
	dropped := slices.ContainsFunc(e.row.KeptPictures, func(key string) bool { return !slices.Contains(d.KeptPictures, key) })
	e.row, e.keptAt, e.newPictures = &d, s.now(), false
	if dropped {
		return s.tidyKept(ctx, d)
	}
	return nil
}

// oldVersion returns the version to keep before by changes the drawing d, and its content; nil when none is due.
func (s *Service) oldVersion(ctx context.Context, e *entry, d store.Drawing, by store.DrawingBy, always bool) (*store.DrawingVersion, *scene, error) {
	if e.scene == nil || e.scene.live() == 0 || (by.Kind == ActorPlatform && !always) {
		return nil, nil, nil
	}
	if !e.lastRead {
		list, err := s.Store.DrawingVersions(ctx, d.ID)
		if err != nil {
			return nil, nil, err
		}
		if len(list) > 0 {
			e.lastVersion = &list[0]
		}
		e.lastRead = true
	}
	now, since := s.now(), d.CreatedAt
	if v := e.lastVersion; v != nil {
		if v.Revision == d.Revision {
			return nil, nil, nil
		}
		since = v.KeptAt
	}
	somebodyElse := d.Worker != "" && who(by) != d.Worker && now.Sub(e.workedAt[who(by)]) > atOnce
	if !always && !somebodyElse && now.Sub(since) < versionEvery {
		return nil, nil, nil
	}
	old := e.scene.visible()
	return &store.DrawingVersion{ID: uuid.Must(uuid.NewV7()), KeptAt: now, UpdatedAt: d.UpdatedAt, By: d.By, Revision: d.Revision, ElementCount: old.live()}, old, nil
}

// who names who changed something, for comparing.
func who(by store.DrawingBy) string {
	if by.AgentID != nil {
		return by.Kind + " " + by.AgentID.String()
	}
	return by.Kind
}

// worker is who counts as the last one to work on a drawing after a change: the platform is nobody.
func worker(by store.DrawingBy, before string) string {
	if by.Kind == ActorPlatform {
		return before
	}
	return who(by)
}

// tidyVersions forgets all but the newest versions. The caller holds the entry's lock.
func (s *Service) tidyVersions(ctx context.Context, d store.Drawing) error {
	list, err := s.Store.DrawingVersions(ctx, d.ID)
	if err != nil || len(list) <= maxVersions {
		return err
	}
	var old []uuid.UUID
	for _, v := range list[maxVersions:] {
		old = append(old, v.ID)
	}
	if err := s.Store.DeleteDrawingVersions(ctx, old); err != nil {
		return err
	}
	return s.tidyKept(ctx, d)
}

// tidyKept removes the files of forgotten versions, and the pictures nothing that is kept needs.
func (s *Service) tidyKept(ctx context.Context, d store.Drawing) error {
	list, err := s.Store.DrawingVersions(ctx, d.ID)
	if err != nil {
		return err
	}
	needed := map[string]bool{}
	for _, key := range d.KeptPictures {
		needed[key] = true
	}
	for _, v := range list {
		needed[v.ID.String()+".json.gz"] = true
		for _, key := range v.Pictures {
			needed[key] = true
		}
	}
	for _, folder := range []string{"versions", "pictures"} {
		dir := filepath.Join(s.keptFolder(d.ID), folder)
		files, err := os.ReadDir(dir)
		if err != nil && !errors.Is(err, fs.ErrNotExist) {
			return err
		}
		for _, f := range files {
			if !needed[f.Name()] && !strings.HasPrefix(f.Name(), tempPrefix) {
				_ = os.Remove(filepath.Join(dir, f.Name()))
			}
		}
	}
	return nil
}

// forgetOld removes what is kept of the drawings that were deleted, or whose project was, more than 30 days ago. Of one
// whose file was removed from outside the id stays: the file can still come back.
func (s *Service) forgetOld(ctx context.Context) error {
	list, err := s.Store.OldDrawings(ctx, s.now().Add(-keepRemoved))
	if err != nil {
		return err
	}
	var errs []error
	for _, old := range list {
		errs = append(errs, s.forgetOne(ctx, old))
	}
	return errors.Join(errs...)
}

func (s *Service) forgetOne(ctx context.Context, old store.Drawing) error {
	e := s.lock(old.ID)
	defer s.unlock(e)
	d, err := s.Store.GetDrawing(ctx, old.ID)
	inProject := err == nil
	if inProject && (d.DeletedAt == nil || !d.DeletedAt.Equal(*old.DeletedAt)) {
		return nil // it came back in the meantime
	}
	if err := os.RemoveAll(s.keptFolder(old.ID)); err != nil {
		return err
	}
	return s.Store.ForgetDrawing(ctx, old.ID, inProject && old.Gone)
}
