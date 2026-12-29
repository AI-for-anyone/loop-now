package drawings

import (
	"context"
	"encoding/json"
	"net/http"

	"github.com/google/uuid"

	"loop-now/internal/server/apperr"
	"loop-now/internal/server/store"
)

// Service keeps the drawings. Every function that is given the id of a drawing returns not_found for one that does not
// exist or is deleted (Undelete: one that cannot be brought back any more). Those that need its content return
// drawing_unreadable while its file cannot be read as a drawing.
type Service struct {
	Store *store.Store
}

func notFound() error { return apperr.NotFound("Drawing") }

// List returns the drawings of a project, or of all projects when projectID is nil, last changed first.
func (s *Service) List(ctx context.Context, projectID *uuid.UUID) ([]Drawing, error) {
	if projectID != nil {
		if _, err := s.Store.GetProject(ctx, *projectID); err != nil {
			return nil, err
		}
	}
	return []Drawing{}, nil
}

// Get returns a drawing and the revision of its content, without the content.
func (s *Service) Get(ctx context.Context, id uuid.UUID) (Drawing, int64, error) {
	return Drawing{}, 0, notFound()
}

// Open returns a drawing with its content.
func (s *Service) Open(ctx context.Context, id uuid.UUID) (Content, error) {
	return Content{}, notFound()
}

// Create makes a drawing in a project. A name that is taken gets a number.
func (s *Service) Create(ctx context.Context, projectID uuid.UUID, by Actor, in Input) (Drawing, error) {
	if _, err := s.Store.GetProject(ctx, projectID); err != nil {
		return Drawing{}, err
	}
	return Drawing{}, &apperr.Error{Status: http.StatusInternalServerError, Code: apperr.CodeInternal, Message: "Drawings cannot be kept yet."}
}

// Apply merges a change into a drawing, element by element: the higher version wins, with the same version the lower
// versionNonce. When it returns without an error the change is saved, and is still there when the server is killed. It
// notes who changed each element (Content.LastChanges) and tells the windows that have the drawing open.
func (s *Service) Apply(ctx context.Context, id uuid.UUID, by Actor, change Change) (Applied, error) {
	return Applied{}, notFound()
}

// Rename gives a drawing, and its file, another name; name_conflict when another drawing of the project has it.
func (s *Service) Rename(ctx context.Context, id uuid.UUID, name string) (Drawing, error) {
	return Drawing{}, notFound()
}

// Remove deletes a drawing; Undelete brings it back for 30 days.
func (s *Service) Remove(ctx context.Context, id uuid.UUID) error { return notFound() }

// Undelete brings a deleted drawing back, and returns one that is not deleted as it is.
func (s *Service) Undelete(ctx context.Context, id uuid.UUID) (Drawing, error) {
	return Drawing{}, notFound()
}

// File returns a picture of a drawing.
func (s *Service) File(ctx context.Context, id uuid.UUID, fileID string) (File, error) {
	return File{}, notFound()
}

// PutFile saves a picture with a drawing, before the change with the element that shows it. It is no change of the
// content: no new revision, no event.
func (s *Service) PutFile(ctx context.Context, id uuid.UUID, file File) error { return notFound() }

// Versions returns the old versions of a drawing, newest first.
func (s *Service) Versions(ctx context.Context, id uuid.UUID) ([]Version, error) {
	return nil, notFound()
}

// Version returns an old version as an .excalidraw file with its pictures (the DrawingFile schema).
func (s *Service) Version(ctx context.Context, id uuid.UUID, versionID string) (json.RawMessage, error) {
	return nil, notFound()
}

// Restore goes back to an old version, as a change like any other; what the drawing holds now is kept as an old version
// first.
func (s *Service) Restore(ctx context.Context, id uuid.UUID, versionID string, by Actor) (Applied, error) {
	return Applied{}, notFound()
}
