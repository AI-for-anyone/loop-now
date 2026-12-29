package httpapi

import (
	"net/http"

	"github.com/google/uuid"

	"loop-now/internal/server/apperr"
	"loop-now/internal/server/auth"
)

// makeProgressDrawing is POST /projects/{projectId}/progress-drawing.
func (s *Server) makeProgressDrawing(w http.ResponseWriter, r *http.Request) {
	if s.Progress == nil {
		s.fail(w, r, errNoDrawings)
		return
	}
	project, err := pathUUID(r, "projectId")
	if err != nil {
		s.fail(w, r, err)
		return
	}
	id, err := s.Progress.Make(r.Context(), project)
	if err != nil {
		s.fail(w, r, err)
		return
	}
	d, _, err := s.Drawings.Get(r.Context(), id)
	if err != nil {
		s.fail(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, d)
}

// progress handles a request of a project's current Manager, in its chat or in a task, about the project's progress
// drawing.
func (s *Server) progress(handle func(w http.ResponseWriter, r *http.Request, project uuid.UUID) error) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		project, err := s.managersProject(r)
		if err == nil && s.Progress == nil {
			err = errNoDrawings
		}
		if err == nil {
			err = handle(w, r, project)
		}
		if err != nil {
			s.fail(w, r, err)
		}
	}
}

// managersProject is the project whose current Manager sends the request.
func (s *Server) managersProject(r *http.Request) (uuid.UUID, error) {
	refused := apperr.Forbidden("Only the project's current Manager can use its progress drawing this way. Every Agent of the project can read it and draw in it with its drawing tools.")
	p := principal(r)
	if p.Kind != auth.KindAgent {
		return uuid.Nil, refused
	}
	a, err := s.Store.GetAgent(r.Context(), p.ID)
	if err != nil {
		return uuid.Nil, unauthenticatedIfNotFound(err)
	}
	if a.ProjectID == nil || !a.IsManager {
		return uuid.Nil, refused
	}
	return *a.ProjectID, nil
}

// getProgress is GET /progress of the Agent API.
func (s *Server) getProgress(w http.ResponseWriter, r *http.Request, project uuid.UUID) error {
	board, err := s.Progress.Board(r.Context(), project)
	if err != nil {
		return err
	}
	writeJSON(w, http.StatusOK, board)
	return nil
}

// changeProgress is PATCH /progress of the Agent API.
func (s *Server) changeProgress(w http.ResponseWriter, r *http.Request, project uuid.UUID) error {
	raw, err := readBody(w, r, jsonLimit)
	if err != nil {
		return err
	}
	drawing, err := s.Progress.Set(r.Context(), project, raw)
	if err != nil {
		return err
	}
	writeJSON(w, http.StatusOK, map[string]any{"drawing": drawing})
	return nil
}
