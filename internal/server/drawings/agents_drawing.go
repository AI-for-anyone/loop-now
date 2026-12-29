package drawings

import (
	"slices"
	"time"

	"github.com/google/uuid"
)

// drawingFor is how long an Agent counts as drawing after its last change.
const drawingFor = 10 * time.Second

// agentAtWork is an Agent that draws in a drawing now.
type agentAtWork struct {
	actor Actor
	until time.Time
}

// draws notes that somebody changed the drawing just now; when it is an Agent that was not drawing in it before, the
// windows are told. The caller holds e.mu.
func (s *Service) draws(e *entry, by Actor) {
	if by.Kind != ActorAgent || by.AgentID == nil {
		return
	}
	until := time.Now().Add(s.agentsRest())
	if i := slices.IndexFunc(e.atWork, func(a agentAtWork) bool { return *a.actor.AgentID == *by.AgentID }); i >= 0 {
		e.atWork[i].until = until
		return
	}
	e.atWork = append(e.atWork, agentAtWork{by, until})
	s.tell(e, EventAgentsDrawing, AgentsDrawing{Agents: e.agents()})
	if len(e.atWork) == 1 {
		s.mu.Lock()
		e.users++ // until nobody draws any more
		s.mu.Unlock()
		time.AfterFunc(s.agentsRest(), func() { s.rest(e) })
	}
}

func (s *Service) agentsRest() time.Duration {
	if s.drawingFor > 0 {
		return s.drawingFor
	}
	return drawingFor
}

// rest takes the Agents off the list that have not drawn for a while, and comes again for the others.
func (s *Service) rest(e *entry) {
	e.mu.Lock()
	now, n := time.Now(), len(e.atWork)
	e.atWork = slices.DeleteFunc(e.atWork, func(a agentAtWork) bool { return !a.until.After(now) })
	if len(e.atWork) < n {
		s.tell(e, EventAgentsDrawing, AgentsDrawing{Agents: e.agents()})
	}
	if len(e.atWork) == 0 {
		s.unlock(e)
		return
	}
	next := e.atWork[0].until
	for _, a := range e.atWork {
		if a.until.Before(next) {
			next = a.until
		}
	}
	e.mu.Unlock()
	time.AfterFunc(next.Sub(now), func() { s.rest(e) })
}

// agents are the Agents at work, the one that began first at the front. The caller holds e.mu.
func (e *entry) agents() []Actor {
	out := make([]Actor, len(e.atWork))
	for i, a := range e.atWork {
		out[i] = a.actor
	}
	return out
}

// AgentsDrawing returns the Agents that draw in a drawing now, the one that began first at the front.
func (s *Service) AgentsDrawing(id uuid.UUID) []Actor {
	e := s.lock(id)
	defer s.unlock(e)
	return e.agents()
}
