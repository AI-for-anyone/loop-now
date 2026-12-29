package drawings

import (
	"context"
	"encoding/json"
	"time"

	"loop-now/internal/server/coord"
	"loop-now/internal/server/store"
)

const (
	// maxStreamBytes is how much of a drawing's stream is kept for windows that lost the connection for a moment. One that
	// was away for longer gets a snapshot.
	maxStreamBytes = 4 << 20
	// announceEvery is how often the list's stream has a drawing that is being changed.
	announceEvery = time.Second
)

// tell sends an event to the windows that have the drawing open. The caller holds e.mu.
func (s *Service) tell(e *entry, event string, v any) {
	if s.Events == nil {
		return
	}
	data, err := json.Marshal(v)
	if err == nil {
		_, err = s.Events.AppendEventWithin(context.Background(), coord.DrawingStream(e.id.String()), event, data, maxStreamBytes)
	}
	if err != nil {
		s.warn("could not tell the windows of a drawing", e.id, err)
		return
	}
	e.told, e.used = true, s.now()
}

// tellList sends an event to those who look at the list. The caller holds e.mu.
func (s *Service) tellList(e *entry, event string, v any) {
	if e.waiting != nil && e.waiting.Stop() {
		s.mu.Lock()
		s.drop(e)
		s.mu.Unlock()
	}
	e.waiting, e.announced = nil, time.Now()
	if s.Events == nil {
		return
	}
	data, err := json.Marshal(v)
	if err == nil {
		_, err = s.Events.AppendEvent(context.Background(), coord.DrawingListStream, event, data)
	}
	if err != nil {
		s.warn("could not tell the list of a drawing", e.id, err)
	}
}

// tellListSoon says that the drawing changed, at most once a second and always after the last change. The caller holds
// e.mu.
func (s *Service) tellListSoon(e *entry) {
	if e.waiting != nil {
		return
	}
	left := announceEvery - time.Since(e.announced)
	if left <= 0 {
		s.tellList(e, EventChanged, Changed{Drawing: view(*e.row)})
		return
	}
	s.mu.Lock()
	e.users++
	s.mu.Unlock()
	e.waiting = time.AfterFunc(left, func() {
		e.mu.Lock()
		if e.waiting != nil { // nil: it has been said by now
			e.waiting = nil
			if e.row != nil && e.row.DeletedAt == nil {
				s.tellList(e, EventChanged, Changed{Drawing: view(*e.row)})
			}
		}
		s.unlock(e)
	})
}

// tellChanged says at once that the drawing itself changed: its name, or whether it can be read.
func (s *Service) tellChanged(e *entry, d store.Drawing) {
	s.tell(e, EventChanged, Changed{Drawing: view(d)})
	s.tellList(e, EventChanged, Changed{Drawing: view(d)})
}

func (s *Service) tellRemoved(e *entry, d store.Drawing) {
	v := Removed{DrawingID: d.ID, ProjectID: d.ProjectID}
	s.tell(e, EventRemoved, v)
	s.tellList(e, EventRemoved, v)
}

// tellBack says that a drawing that was gone is there again. The caller holds e.mu.
func (s *Service) tellBack(e *entry, d store.Drawing) {
	s.tell(e, EventSnapshot, Snapshot{Drawing: view(d), Revision: d.Revision, AgentsDrawing: e.agents()})
	s.tellList(e, EventCreated, Changed{Drawing: view(d)})
	s.cameBack(d)
}

func (s *Service) cameBack(d store.Drawing) {
	if s.CameBack != nil {
		s.CameBack(view(d))
	}
}

// broughtBack tells CameBack when a change of somebody else than the platform brought deleted elements of a progress drawing
// back: they are as they were when they were deleted.
func (s *Service) broughtBack(d store.Drawing, before *scene, changed []*element) {
	if !d.Progress || d.By.Kind == ActorPlatform || before == nil {
		return
	}
	for _, e := range changed {
		if old := before.elements[e.id]; old != nil && old.deleted && !e.deleted {
			s.cameBack(d)
			return
		}
	}
}

// tellContent sends a change of the content.
func (s *Service) tellContent(e *entry, d store.Drawing, change edit) {
	v := ContentChanged{Revision: d.Revision, ClientID: change.client, By: actorOf(d.By), RestoredVersionID: change.restored, Elements: raws(change.changed)}
	size := 0
	for _, raw := range v.Elements {
		size += len(raw)
	}
	if size > MaxEventBytes {
		v.Elements = nil
	}
	if change.settings {
		v.AppState = change.scene.appState
	}
	s.tell(e, EventContentChanged, v)
	s.tellListSoon(e)
}
