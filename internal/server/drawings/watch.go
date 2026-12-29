package drawings

import (
	"context"
	"errors"
	"io/fs"
	"sync"
	"time"

	"github.com/google/uuid"

	"loop-now/internal/server/apperr"
	"loop-now/internal/server/coord"
)

const (
	// lookEvery is how often the file of an open drawing is looked at; the folders, for those who have the list, every
	// second time.
	lookEvery = time.Second
	// A copy of what a drawing holds is made when nobody has changed it for quietFor, and at the latest keepEvery after
	// the last one.
	quietFor  = 2 * time.Second
	keepEvery = 30 * time.Second
	// idleFor is how long a drawing stays in memory that nobody has open.
	idleFor = time.Minute
)

// Watch looks at the file of a drawing someone has open until release is called, so that a change of it from outside is
// told to its stream by itself.
func (s *Service) Watch(id uuid.UUID) (release func()) {
	s.mu.Lock()
	defer s.mu.Unlock()
	e := s.entry(id)
	e.watchers++
	s.keepRunning()
	return sync.OnceFunc(func() {
		s.mu.Lock()
		defer s.mu.Unlock()
		e.watchers--
		e.users++
		s.drop(e)
	})
}

// WatchList looks at the folders of all projects until release is called, for the list's stream.
func (s *Service) WatchList() (release func()) {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.init()
	s.listWatchers++
	s.keepRunning()
	return sync.OnceFunc(func() {
		s.mu.Lock()
		defer s.mu.Unlock()
		s.listWatchers--
	})
}

// keepRunning starts the watching when there is something to watch; it ends by itself. The caller holds s.mu.
func (s *Service) keepRunning() {
	if s.running || s.closed || (len(s.entries) == 0 && s.listWatchers == 0) {
		return
	}
	s.running = true
	s.loops.Add(1)
	go func() {
		defer s.loops.Done()
		ticker := time.NewTicker(lookEvery)
		defer ticker.Stop()
		for n := 0; s.anythingToWatch(); n++ {
			select {
			case <-s.stop:
				return
			case <-ticker.C:
			}
			s.watchOnce(context.Background(), n%2 == 1)
		}
	}()
}

func (s *Service) anythingToWatch() bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.running = len(s.entries) > 0 || s.listWatchers > 0
	return s.running
}

// watchOnce looks at the open drawings, and at the folders when folders is set.
func (s *Service) watchOnce(ctx context.Context, folders bool) {
	s.mu.Lock()
	ids := make([]uuid.UUID, 0, len(s.entries))
	for id := range s.entries {
		ids = append(ids, id)
	}
	folders = folders && s.listWatchers > 0
	s.mu.Unlock()
	for _, id := range ids {
		if project, back := s.tend(ctx, id); back {
			s.lookThrough(ctx, project, false)
		}
	}
	if !folders {
		return
	}
	projects, err := s.Store.DrawingProjects(ctx)
	if err != nil {
		s.warn("could not list the projects", uuid.Nil, err)
		return
	}
	for _, id := range projects {
		s.lookThrough(ctx, id, true)
	}
}

// lookThrough scans the folder of a project; with changedOnly only when its time says that something changed.
func (s *Service) lookThrough(ctx context.Context, id uuid.UUID, changedOnly bool) {
	p := s.project(id)
	p.mu.Lock()
	defer p.mu.Unlock()
	if changedOnly && p.looked && !p.unsettled {
		if at, err := s.folderTime(id); err == nil && at == p.folderTime {
			return
		}
	}
	s.scanned(p, s.scan(ctx, p))
}

// scanned logs what kept a folder from being looked through, once for the same reason.
func (s *Service) scanned(p *project, err error) {
	problem := ""
	if err != nil {
		problem = err.Error()
	}
	if problem != "" && problem != p.problem && !errors.Is(err, context.Canceled) && s.Log != nil {
		s.Log.Warn("could not look through the drawings of a project", "projectId", p.id, "err", err)
	}
	p.problem = problem
}

// tend looks after a drawing in memory: whether its file changed (back: it was gone and is there again) or a former one
// did, whether a copy is due, and whether it is still needed.
func (s *Service) tend(ctx context.Context, id uuid.UUID) (project uuid.UUID, back bool) {
	s.mu.Lock()
	e := s.entries[id]
	if e == nil {
		s.mu.Unlock()
		return uuid.Nil, false
	}
	open := e.watchers > 0
	e.users++
	s.mu.Unlock()
	e.mu.Lock()
	defer s.unlock(e)
	if open {
		project, back = s.glance(ctx, e)
	}
	s.lookAtFormers(ctx, e, false)
	now := s.now()
	if e.unkept() && (!open || now.Sub(e.changedAt) >= quietFor || now.Sub(e.keptAt) >= keepEvery) {
		if err := s.refreshCopy(ctx, e); err != nil {
			s.warn("could not keep a copy of a drawing", id, err)
		}
	}
	if !open && now.Sub(e.used) >= idleFor {
		if s.Events != nil && e.told {
			s.Events.ClearEvents(ctx, coord.DrawingStream(id.String()))
		}
		e.told = false
		e.empty()
	}
	return project, back
}

// glance looks at the time of an open drawing's file, and at the file when it is another one. The caller holds e.mu.
func (s *Service) glance(ctx context.Context, e *entry) (project uuid.UUID, back bool) {
	if e.row == nil {
		d, err := s.Store.GetDrawing(ctx, e.id)
		if err != nil {
			return uuid.Nil, false
		}
		e.row = &d
	}
	d := *e.row
	if d.DeletedAt != nil && !d.Gone {
		return uuid.Nil, false
	}
	root, err := s.openFolder(d.ProjectID)
	if err == nil {
		defer root.Close()
		info, lookErr := lookAt(root, d.File)
		if err = lookErr; err == nil {
			if d.Gone {
				return d.ProjectID, true
			}
			if stampOf(info) == (stamp{d.FileSize, d.FileTime}) {
				return uuid.Nil, false
			}
		}
	}
	if d.Gone || (err != nil && !errors.Is(err, fs.ErrNotExist)) {
		return uuid.Nil, false
	}
	_, looked, err := s.look(ctx, e)
	closeRoot(looked)
	if ignoreNotFound(err) != nil && !errors.Is(err, errFileChanged) && !errors.Is(err, errDoubt) {
		s.warn("could not look at a drawing", e.id, err)
	}
	return uuid.Nil, false
}

func ignoreNotFound(err error) error {
	if apperr.Is(err, apperr.CodeNotFound) {
		return nil
	}
	return err
}

// Start forgets, once a day, what is kept of drawings deleted more than 30 days ago.
func (s *Service) Start() {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.init()
	if s.closed {
		return
	}
	s.loops.Add(1)
	go func() {
		defer s.loops.Done()
		for wait := time.Minute; ; wait = 24 * time.Hour {
			select {
			case <-s.stop:
				return
			case <-time.After(wait):
			}
			if err := s.forgetOld(context.Background()); err != nil {
				s.warn("could not remove what is kept of deleted drawings", uuid.Nil, err)
			}
		}
	}()
}

// Close ends the watching and brings the copies of the drawings in memory up to date. Changes were saved when they were
// answered.
func (s *Service) Close(ctx context.Context) {
	s.mu.Lock()
	s.init()
	if !s.closed {
		s.closed = true
		close(s.stop)
	}
	s.mu.Unlock()
	s.loops.Wait()
	s.keepAll(ctx)
}

func (s *Service) keepAll(ctx context.Context) {
	s.mu.Lock()
	ids := make([]uuid.UUID, 0, len(s.entries))
	for id := range s.entries {
		ids = append(ids, id)
	}
	s.mu.Unlock()
	for _, id := range ids {
		e := s.lock(id)
		s.lookAtFormers(ctx, e, true)
		if err := s.refreshCopy(ctx, e); err != nil {
			s.warn("could not keep a copy of a drawing", id, err)
		}
		s.unlock(e)
	}
}

func (s *Service) warn(message string, id uuid.UUID, err error) {
	if s.Log != nil {
		s.Log.Warn(message, "drawingId", id, "err", err)
	}
}

// ProjectDeleted says that the drawings of a project went with it.
func (s *Service) ProjectDeleted(id uuid.UUID) {
	ctx := context.Background()
	list, err := s.Store.DrawingsOfDeletedProject(ctx, id)
	if err != nil {
		s.warn("could not list the drawings of a deleted project", uuid.Nil, err)
		return
	}
	for _, d := range list {
		e := s.lock(d.ID)
		e.empty()
		s.tellRemoved(e, d)
		s.unlock(e)
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	delete(s.projects, id)
}
