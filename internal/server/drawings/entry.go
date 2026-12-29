package drawings

import (
	"context"
	"errors"
	"io/fs"
	"os"
	"path/filepath"
	"sync"
	"time"

	"github.com/google/uuid"

	"loop-now/internal/server/apperr"
	"loop-now/internal/server/folders"
	"loop-now/internal/server/store"
)

// entry is what is in memory of a drawing that is in use. Its lock orders everything that happens to the drawing: a
// change is merged, written to the file and to the database and told to the windows before the next one begins.
type entry struct {
	id uuid.UUID

	// These are guarded by Service.mu: who has the entry (holds its lock or waits for it, or has yet to announce it), how
	// many windows have the drawing open, and whether there is something in it to keep it for.
	users, watchers int
	filled          bool

	mu    sync.Mutex
	row   *store.Drawing // as it was last read or saved, for the watching; requests read it from the database
	scene *scene         // the content at row.Revision; nil when it is not in memory
	was   recent
	told  bool      // there are events on the drawing's stream
	used  time.Time // when the content or the stream was last used

	workedAt    map[string]time.Time // who changed it when
	lastRead    bool
	lastVersion *store.DrawingVersion
	changedAt   time.Time
	keptAt      time.Time
	newPictures bool // that are not in the copy

	formers []*former     // its files that were replaced a moment ago
	atWork  []agentAtWork // the Agents that draw in it now (agents_drawing.go)

	announced time.Time   // when the list's stream last had it
	waiting   *time.Timer // it will have it again
}

// project is the folder of a project's drawings. Its lock is for what changes which files there are; it is taken before
// the locks of the entries.
type project struct {
	id uuid.UUID
	mu sync.Mutex

	looked     bool
	folderTime int64 // of the folder "drawings" when it was last looked through; 0: it was not there
	unsettled  bool  // files had just been written then: look again
	problem    string
}

// now is the time in the precision of the database.
func (s *Service) now() time.Time {
	now := time.Now
	if s.Now != nil {
		now = s.Now
	}
	return now().UTC().Truncate(time.Microsecond)
}

// init makes the maps. The caller holds s.mu.
func (s *Service) init() {
	if s.entries == nil {
		s.entries, s.projects, s.stop = map[uuid.UUID]*entry{}, map[uuid.UUID]*project{}, make(chan struct{})
	}
}

func (s *Service) project(id uuid.UUID) *project {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.init()
	p := s.projects[id]
	if p == nil {
		p = &project{id: id}
		s.projects[id] = p
	}
	return p
}

func (s *Service) entry(id uuid.UUID) *entry {
	s.init()
	e := s.entries[id]
	if e == nil {
		e = &entry{id: id, workedAt: map[string]time.Time{}}
		s.entries[id] = e
	}
	return e
}

// lock returns the entry of a drawing, locked.
func (s *Service) lock(id uuid.UUID) *entry {
	s.mu.Lock()
	e := s.entry(id)
	e.users++
	s.mu.Unlock()
	e.mu.Lock()
	return e
}

func (s *Service) unlock(e *entry) {
	filled := e.scene != nil || e.told || len(e.formers) > 0
	e.mu.Unlock()
	s.mu.Lock()
	defer s.mu.Unlock()
	e.filled = filled
	s.drop(e)
}

// drop gives an entry back; it goes when nothing needs it. The caller holds s.mu.
func (s *Service) drop(e *entry) {
	e.users--
	if e.users == 0 && e.watchers == 0 && !e.filled && s.entries[e.id] == e {
		delete(s.entries, e.id)
	}
	s.keepRunning()
}

// empty takes the drawing out of memory; the caller holds e.mu.
func (e *entry) empty() {
	e.scene, e.row, e.was, e.lastRead, e.lastVersion, e.newPictures = nil, nil, recent{}, false, nil, false
	clear(e.workedAt)
}

// ---------- The files ----------

// drawingsDir is the folder of a project's drawings, in its context folder.
const drawingsDir = "drawings"

func (s *Service) folderPath(project uuid.UUID) string {
	return filepath.Join(folders.ContextFolder(s.ContextDir, &project), drawingsDir)
}

// openFolder opens the folder of a project's drawings; fs.ErrNotExist when there is none. A symbolic link is none: the
// drawings are in the project's folder and nowhere else.
func (s *Service) openFolder(project uuid.UUID) (*os.Root, error) {
	parent, err := os.OpenRoot(folders.ContextFolder(s.ContextDir, &project))
	if err != nil {
		return nil, err
	}
	defer parent.Close()
	info, err := parent.Lstat(drawingsDir)
	if err != nil {
		return nil, err
	}
	if !info.IsDir() {
		return nil, fs.ErrNotExist
	}
	return parent.OpenRoot(drawingsDir)
}

// makeFolder is openFolder that makes the folder when there is none.
func (s *Service) makeFolder(project uuid.UUID) (*os.Root, error) {
	dir := folders.ContextFolder(s.ContextDir, &project)
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return nil, err
	}
	if err := os.Mkdir(filepath.Join(dir, drawingsDir), 0o755); err != nil && !errors.Is(err, fs.ErrExist) {
		return nil, err
	}
	root, err := s.openFolder(project)
	if errors.Is(err, fs.ErrNotExist) {
		return nil, apperr.Conflict(apperr.CodePathConflict, `"drawings" in the project's folder is not a folder of its own, so no drawing can be saved there.`)
	}
	return root, err
}

// ---------- The rows ----------

func (s *Service) save(ctx context.Context, in store.DrawingSave) error {
	// The file is written already: the row must follow also when the one who asked has gone.
	ctx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 10*time.Second)
	defer cancel()
	return s.Store.SaveDrawing(ctx, in)
}

func byOf(a Actor) store.DrawingBy {
	return store.DrawingBy{Kind: a.Kind, AgentID: a.AgentID, AgentName: a.AgentName}
}

func actorOf(by store.DrawingBy) Actor {
	return Actor{Kind: by.Kind, AgentID: by.AgentID, AgentName: by.AgentName}
}

var byFile = store.DrawingBy{Kind: ActorFile}

func nameOf(file string) string { return file[:len(file)-len(fileExt)] }

func view(d store.Drawing) Drawing {
	return Drawing{ID: d.ID, ProjectID: d.ProjectID, Name: nameOf(d.File), Path: drawingsDir + "/" + d.File, CreatedAt: d.CreatedAt, UpdatedAt: d.UpdatedAt,
		UpdatedBy: actorOf(d.By), ElementCount: d.ElementCount, Readable: d.Problem == "", Progress: d.Progress}
}
