// Package progress keeps one drawing per project in step with the project's tasks: a card for each, in the column of its
// state. It is an ordinary drawing (package drawings). People and Agents change it as any other, and what they do to it
// counts: the platform takes it over and changes only what it has something new to say about (draw.go).
package progress

import (
	"context"
	"encoding/json"
	"errors"
	"log/slog"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/google/uuid"

	"loop-now/internal/server/apperr"
	"loop-now/internal/server/drawings"
	"loop-now/internal/server/store"
)

// Drawings is where the drawing is (*drawings.Service).
type Drawings interface {
	Open(ctx context.Context, id uuid.UUID) (drawings.Content, error)
	Create(ctx context.Context, projectID uuid.UUID, by drawings.Actor, in drawings.Input) (drawings.Drawing, error)
	Apply(ctx context.Context, id uuid.UUID, by drawings.Actor, change drawings.Change) (drawings.Applied, error)
	LeaveAlone(ctx context.Context, id uuid.UUID) error
}

// Service keeps the progress drawings.
type Service struct {
	Store    *store.Store
	Drawings Drawings
	// Route bends these arrows anew, because what they are tied to went different ways: it returns the elements it
	// changed. all are the elements of the drawing. nil: they are only stretched.
	Route func(ctx context.Context, all []json.RawMessage, arrows []string) ([]json.RawMessage, error)
	Log   *slog.Logger
	Now   func() time.Time // time.Now when nil

	every time.Duration // instead of the constant, for tests

	mu       sync.Mutex
	projects map[uuid.UUID]*project
	ctx      context.Context
	cancel   context.CancelFunc
	looking  sync.WaitGroup
}

// lookEvery is how often the drawing of a project is brought up to date at most.
const lookEvery = time.Second

// project is what goes on with one project's drawing.
type project struct {
	drawing sync.Mutex // held by who reads and changes the state

	// With Service.mu.
	busy  bool // someone looks, or waits until looking is allowed again
	again bool // there is something new
	anew  bool // and more than the facts say: the drawing itself has to be looked at
}

func (s *Service) now() time.Time {
	if s.Now != nil {
		return s.Now()
	}
	return time.Now()
}

func (s *Service) log() *slog.Logger {
	if s.Log != nil {
		return s.Log
	}
	return slog.New(slog.DiscardHandler)
}

func (s *Service) project(id uuid.UUID) *project {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.projectLocked(id)
}

func (s *Service) projectLocked(id uuid.UUID) *project {
	if s.projects == nil {
		s.projects = map[uuid.UUID]*project{}
	}
	if s.projects[id] == nil {
		s.projects[id] = &project{}
	}
	return s.projects[id]
}

// Start looks at every project once, one after the other. Before it, and after Stop, Changed does nothing.
func (s *Service) Start() {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.ctx != nil {
		return
	}
	s.ctx, s.cancel = context.WithCancel(context.Background())
	s.looking.Go(func() {
		projects, err := s.Store.ProgressProjects(s.ctx)
		if err != nil {
			s.log().Warn("could not list the projects with a progress drawing", "err", err)
		}
		for _, id := range projects {
			s.look(id, false)
		}
	})
}

// Stop ends the looking and waits for what is under way.
func (s *Service) Stop() {
	s.mu.Lock()
	if s.ctx == nil {
		s.ctx, s.cancel = context.WithCancel(context.Background())
	}
	s.cancel()
	s.mu.Unlock()
	s.looking.Wait()
}

// Changed says that something the drawing of a project says may be different now. It returns at once.
func (s *Service) Changed(projectID uuid.UUID) { s.kick(projectID, false) }

// TaskChanged is Changed for the project of a task.
func (s *Service) TaskChanged(taskID uuid.UUID) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.ctx == nil || s.ctx.Err() != nil {
		return
	}
	s.looking.Go(func() {
		id, err := s.Store.TaskProject(s.ctx, taskID)
		if err == nil {
			s.Changed(id)
		}
	})
}

// CameBack hears of a drawing that is there again, or went back to an old version (drawings.Service.CameBack).
func (s *Service) CameBack(d drawings.Drawing) {
	if d.Progress {
		s.kick(d.ProjectID, true)
	}
}

func (s *Service) kick(id uuid.UUID, anew bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.ctx == nil || s.ctx.Err() != nil {
		return
	}
	p := s.projectLocked(id)
	p.again, p.anew = true, p.anew || anew
	if p.busy {
		return
	}
	p.busy = true
	every := s.every
	if every == 0 {
		every = lookEvery
	}
	s.looking.Go(func() {
		for {
			s.mu.Lock()
			if !p.again || s.ctx.Err() != nil {
				p.busy = false
				s.mu.Unlock()
				return
			}
			anew := p.anew
			p.again, p.anew = false, false
			s.mu.Unlock()
			s.look(id, anew)
			select {
			case <-s.ctx.Done():
			case <-time.After(every):
			}
		}
	})
}

// look brings the drawing of a project up to date.
func (s *Service) look(id uuid.UUID, anew bool) {
	err := s.with(s.ctx, id, func(b *board) error { return b.follow(s.ctx, anew) })
	if err != nil && s.ctx.Err() == nil && !apperr.Is(err, apperr.CodeNotFound) && !apperr.Is(err, apperr.CodeDrawingUnreadable) {
		s.log().Warn("could not bring a progress drawing up to date", "projectId", id, "err", err)
	}
}

// board is a project's progress drawing while somebody works on it.
type board struct {
	s       *Service
	project uuid.UUID
	st      *state
	saved   []byte // the state as it is in the database
	f       facts
	d       *drawing // nil: there is none; a deleted one is none
	deleted bool     // there was one that was deleted, or became an ordinary drawing
}

type drawing struct {
	ID       uuid.UUID
	Name     string
	restored int64 // the revision with which it last went back to an old version
}

// with reads what is known of a project's drawing, for one at a time.
func (s *Service) with(ctx context.Context, id uuid.UUID, do func(b *board) error) error {
	p := s.project(id)
	p.drawing.Lock()
	defer p.drawing.Unlock()
	raw, err := s.Store.ProjectProgress(ctx, id)
	if err != nil {
		return err
	}
	st, err := parseState(raw)
	if err != nil {
		return err
	}
	b := &board{s: s, project: id, st: st, saved: raw}
	d, ok, err := s.Store.ProgressDrawing(ctx, id)
	if err != nil {
		return err
	}
	if ok {
		st.Made = true
	}
	if ok && d.DeletedAt == nil {
		b.d = &drawing{d.ID, strings.TrimSuffix(d.File, ".excalidraw"), d.Restored}
	}
	b.deleted = st.Made && b.d == nil
	if err := b.read(ctx); err != nil {
		return err
	}
	return do(b)
}

// read reads the facts, and hears what the Manager said when making tasks.
func (b *board) read(ctx context.Context) error {
	var kept []uuid.UUID
	for _, c := range b.st.Cards {
		if c.TaskID != nil && hasHeading(b.st.Columns, c.Column) {
			kept = append(kept, *c.TaskID)
		}
	}
	read, err := b.s.Store.ProgressFacts(ctx, b.project, b.s.now().Add(-keepDone), mostDone, kept)
	if err != nil {
		return err
	}
	b.f = factsOf(read)
	b.st.hear(b.f)
	return nil
}

func (b *board) save(ctx context.Context) error {
	raw := b.st.encode()
	if string(raw) == string(b.saved) {
		return nil
	}
	if err := b.s.Store.SaveProjectProgress(ctx, b.project, raw); err != nil {
		return err
	}
	b.saved = raw
	return nil
}

// follow brings the drawing up to date with what is known, and makes it with the first task.
func (b *board) follow(ctx context.Context, anew bool) error {
	switch {
	case b.d != nil:
		if !anew && b.st.Pending == nil && b.d.restored <= b.st.Revision && b.st.Said == b.st.said(b.f) {
			return nil
		}
		_, err := b.draw(ctx)
		if apperr.Is(err, apperr.CodeDrawingUnreadable) { // CameBack tells when it can be read again
			return errors.Join(b.save(ctx), err)
		}
		return err
	case !b.st.Made && slices.ContainsFunc(b.f.Tasks, func(t task) bool { return t.State != stateDone }):
		return b.make(ctx)
	}
	return b.save(ctx)
}

// make makes the drawing.
func (b *board) make(ctx context.Context) error {
	b.st.forgetDrawing()
	p, _ := readPage(drawings.Content{}, b.s.now())
	b.st.redraw(b.f, p)
	scene, err := json.Marshal(map[string]any{"type": "excalidraw", "version": 2, "source": "Loop Now", "elements": p.take(), "appState": map[string]any{}, "files": map[string]any{}})
	if err != nil {
		return err
	}
	// Whatever happens in between: all that is in it is the platform's (draw, meet).
	d, err := b.s.Drawings.Create(ctx, b.project, drawings.Platform(), drawings.Input{Name: tongues[b.st.Language].file, Scene: scene, Progress: true})
	if err != nil {
		return err
	}
	b.st.Made, b.st.Revision = true, 1
	b.d, b.deleted = &drawing{ID: d.ID, Name: d.Name}, false
	return b.save(ctx)
}

// attempts is how often a look begins again because someone changed the same elements meanwhile.
const attempts = 8

// draw looks at the drawing, takes over what others did to it, and brings it up to date. It returns the drawing as it is
// then, nil when there is none any more.
func (b *board) draw(ctx context.Context) (*page, error) {
	for range attempts {
		c, err := b.s.Drawings.Open(ctx, b.d.ID)
		if apperr.Is(err, apperr.CodeNotFound) {
			b.d, b.deleted = nil, true
			return nil, b.save(ctx)
		}
		if err != nil {
			return nil, err
		}
		p, err := readPage(c, b.s.now())
		if err != nil {
			return nil, err
		}
		b.st.settle(p)
		was := b.st.clone()
		r := b.st.draw(b.f, p, c.Restored > b.st.Revision)
		if r.left {
			return nil, b.leave(ctx)
		}
		if len(p.changes) == 0 {
			b.st.Revision = c.Revision
			return p, b.save(ctx)
		}
		b.route(ctx, p, r)
		b.st.begin(was, p)
		if err := b.save(ctx); err != nil {
			return nil, err
		}
		done, err := b.s.Drawings.Apply(ctx, b.d.ID, drawings.Platform(), drawings.Change{Elements: p.take(), From: &c})
		if err != nil {
			return nil, err // settle finds out the next time
		}
		if len(done.Outdated) == 0 {
			b.st.Pending, b.st.Revision = nil, done.Revision
			return p, b.save(ctx)
		}
		b.st.undo()
	}
	return nil, errors.New("it is being changed all the time")
}

// leave makes an ordinary drawing of it: nothing of the platform's is in it any more.
func (b *board) leave(ctx context.Context) error {
	if err := b.s.Drawings.LeaveAlone(ctx, b.d.ID); err != nil {
		return err
	}
	b.st.forgetDrawing()
	b.d, b.deleted = nil, true
	return b.save(ctx)
}

// route bends the arrows anew of which only the ends were moved.
func (b *board) route(ctx context.Context, p *page, r result) {
	if len(r.bent) == 0 || b.s.Route == nil {
		return
	}
	changed, err := b.s.Route(ctx, p.all(), r.bent)
	if err != nil {
		b.s.log().Warn("could not bend the arrows of a progress drawing", "drawingId", b.d.ID, "err", err)
		return
	}
	for _, raw := range changed {
		var f values
		if json.Unmarshal(raw, &f) != nil {
			continue
		}
		id, _ := f["id"].(string)
		arrow, _ := f["containerId"].(string)
		switch {
		case slices.Contains(r.bent, id):
			p.set(id, values{"x": f["x"], "y": f["y"], "width": f["width"], "height": f["height"], "points": f["points"]})
		case slices.Contains(r.bent, arrow): // the words on it
			p.set(id, values{"x": f["x"], "y": f["y"]})
		}
	}
}

// Make makes the project's progress drawing when there is none, with the rows and words from before, and returns it.
func (s *Service) Make(ctx context.Context, projectID uuid.UUID) (uuid.UUID, error) {
	var id uuid.UUID
	ctx = context.WithoutCancel(ctx)
	err := s.with(ctx, projectID, func(b *board) error {
		if b.d == nil {
			if err := b.make(ctx); err != nil {
				return err
			}
		}
		id = b.d.ID
		return nil
	})
	return id, err
}

// factsOf is what of the tasks is in the drawing.
func factsOf(in store.ProgressFacts) facts {
	f := facts{Project: in.Project, Chinese: hasChinese(in.Project) || slices.ContainsFunc(in.Agents, hasChinese)}
	for _, t := range in.Tasks {
		f.Tasks = append(f.Tasks, taskOf(t))
	}
	return f
}

func taskOf(in store.ProgressTask) task {
	t := task{ID: in.ID, Number: in.Number, Title: in.Title, State: stateDone, Created: in.Created}
	if in.Ended != nil {
		t.Ended = *in.Ended
	}
	if a := in.Progress; a != nil {
		t.Asked = &asked{Row: value(a.Row), Text: value(a.Text), Card: value(a.Card)}
	}
	if in.Record == nil {
		return t
	}
	now := in.Record.View.Task
	t.Preparing, t.Steps = now.Status == "preparing", len(now.Steps)
	for _, step := range now.Steps {
		if step.State == "done" {
			t.Done++
		}
	}
	for _, node := range now.CurrentNodes {
		t.At = append(t.At, firstLine(node.StepTitle))
	}
	switch {
	case now.Status == "blocked":
		t.State = stateBlocked
		if now.ReasonCode == nil {
			t.Reason = firstLine(value(now.Reason))
		}
	case in.Approval:
		t.State, t.Approval = stateWaiting, true
	case in.Question != nil:
		t.State, t.Asks = stateWaiting, firstLine(*in.Question)
	default:
		t.State = stateDoing
	}
	return t
}

func value(s *string) string {
	if s == nil {
		return ""
	}
	return *s
}
