package httpapi

import (
	"fmt"
	"net/http"
	"strings"
	"unicode/utf8"

	"github.com/google/uuid"

	"loop-now/internal/buildinfo"
	"loop-now/internal/server/apitypes"
	"loop-now/internal/server/apperr"
	"loop-now/internal/server/auth"
	"loop-now/internal/server/drawingactions"
	"loop-now/internal/server/drawings"
)

// errNoDrawings: this server keeps no drawings (tests that do not set them).
var errNoDrawings = apperr.NotFound("Drawings")

// DrawingFilePolicy is the Content-Security-Policy of a drawing's picture. An SVG can hold scripts and links to other
// sites, and it is served on the console's own host and port: nothing in it runs or loads, also when it is opened in a
// tab of its own.
const DrawingFilePolicy = "default-src 'none'; img-src data:; font-src data:; style-src 'unsafe-inline'; sandbox"

// drawingBody is the limit for a request body with elements: a whole drawing, and room for the JSON around it.
const drawingBody = drawings.MaxBytes + jsonLimit

// drawing handles a request about the drawing in the path.
func (s *Server) drawing(handle func(w http.ResponseWriter, r *http.Request, id uuid.UUID) error) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		id, err := pathUUID(r, "drawingId")
		if err == nil && s.Drawings == nil {
			err = errNoDrawings
		}
		if err == nil {
			err = handle(w, r, id)
		}
		if err != nil {
			s.fail(w, r, err)
		}
	}
}

// listDrawings is GET /drawings.
func (s *Server) listDrawings(w http.ResponseWriter, r *http.Request) {
	if s.Drawings == nil {
		s.fail(w, r, errNoDrawings)
		return
	}
	var project *uuid.UUID
	if raw := r.URL.Query().Get("projectId"); raw != "" {
		id, err := uuid.Parse(raw)
		if err != nil {
			s.fail(w, r, apperr.Invalid("projectId", "Must be a UUID."))
			return
		}
		project = &id
	}
	list, err := s.Drawings.List(r.Context(), project)
	if err != nil {
		s.fail(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, drawings.ListSnapshot{Drawings: list})
}

// createDrawing is POST /projects/{projectId}/drawings.
func (s *Server) createDrawing(w http.ResponseWriter, r *http.Request) {
	if s.Drawings == nil {
		s.fail(w, r, errNoDrawings)
		return
	}
	project, err := pathUUID(r, "projectId")
	if err != nil {
		s.fail(w, r, err)
		return
	}
	var in drawings.Input
	if err := readJSON(w, r, drawingBody, &in); err != nil {
		s.fail(w, r, err)
		return
	}
	d, err := s.Drawings.Create(r.Context(), project, drawings.Person(), in)
	if err != nil {
		s.fail(w, r, err)
		return
	}
	writeJSON(w, http.StatusCreated, d)
}

// getDrawing is GET /drawings/{drawingId}.
func (s *Server) getDrawing(w http.ResponseWriter, r *http.Request, id uuid.UUID) error {
	c, err := s.Drawings.Open(r.Context(), id)
	if err != nil {
		return err
	}
	writeJSON(w, http.StatusOK, c)
	return nil
}

// renameDrawing is PATCH /drawings/{drawingId}.
func (s *Server) renameDrawing(w http.ResponseWriter, r *http.Request, id uuid.UUID) error {
	var in struct {
		Name string `json:"name"`
	}
	if err := readJSON(w, r, jsonLimit, &in); err != nil {
		return err
	}
	d, err := s.Drawings.Rename(r.Context(), id, in.Name)
	if err != nil {
		return err
	}
	writeJSON(w, http.StatusOK, d)
	return nil
}

// deleteDrawing is DELETE /drawings/{drawingId}.
func (s *Server) deleteDrawing(w http.ResponseWriter, r *http.Request, id uuid.UUID) error {
	if err := s.Drawings.Remove(r.Context(), id); err != nil {
		return err
	}
	w.WriteHeader(http.StatusNoContent)
	return nil
}

// undeleteDrawing is POST /drawings/{drawingId}/undelete.
func (s *Server) undeleteDrawing(w http.ResponseWriter, r *http.Request, id uuid.UUID) error {
	d, err := s.Drawings.Undelete(r.Context(), id)
	if err != nil {
		return err
	}
	writeJSON(w, http.StatusOK, d)
	return nil
}

// changeDrawing is POST /drawings/{drawingId}/changes.
func (s *Server) changeDrawing(w http.ResponseWriter, r *http.Request, id uuid.UUID) error {
	var change drawings.Change
	if err := readJSON(w, r, drawingBody, &change); err != nil {
		return err
	}
	if n := utf8.RuneCountInString(change.ClientID); n == 0 || n > 64 {
		return apperr.Invalid("clientId", "Must be 1 to 64 characters.")
	}
	out, err := s.Drawings.Apply(r.Context(), id, drawings.Person(), change)
	if err != nil {
		return err
	}
	writeJSON(w, http.StatusOK, out)
	return nil
}

// getDrawingPicture is GET /drawings/{drawingId}/picture.svg. It is made anew for each request that has none yet: a browser
// keeps it by its ETag, the drawing's revision, and also the version of Loop Now, which may draw differently.
func (s *Server) getDrawingPicture(w http.ResponseWriter, r *http.Request, id uuid.UUID) error {
	theme := r.URL.Query().Get("theme")
	switch theme {
	case "":
		theme = "light"
	case "light", "dark":
	default:
		return apperr.Invalid("theme", "Must be light or dark.")
	}
	if s.DrawingActions == nil {
		return errNoDrawings
	}
	d, revision, err := s.Drawings.Get(r.Context(), id)
	if err != nil {
		return err
	}
	tag := func(revision int64) string { return fmt.Sprintf(`"%d-%s-%s"`, revision, theme, buildinfo.Version()) }
	h := w.Header()
	head := func(tag string) {
		h.Set("Content-Type", "image/svg+xml")
		h.Set("ETag", tag)
		h.Set("Cache-Control", "private, no-cache")
		h.Set("Content-Security-Policy", DrawingFilePolicy)
		h.Set("X-Content-Type-Options", "nosniff")
	}
	if now := tag(revision); d.Readable && hasTag(r.Header.Get("If-None-Match"), now) {
		head(now)
		w.WriteHeader(http.StatusNotModified)
		return nil
	}
	svg, revision, err := s.DrawingActions.SVG(r.Context(), id, theme == "dark")
	if err != nil {
		return err
	}
	head(tag(revision))
	w.WriteHeader(http.StatusOK)
	_, _ = w.Write(svg)
	return nil
}

// hasTag reports whether an If-None-Match header names an ETag.
func hasTag(header, tag string) bool {
	for one := range strings.SplitSeq(header, ",") {
		if one = strings.TrimSpace(one); one == "*" || strings.TrimPrefix(one, "W/") == tag {
			return true
		}
	}
	return false
}

// getDrawingFile is GET /drawings/{drawingId}/files/{fileId}.
func (s *Server) getDrawingFile(w http.ResponseWriter, r *http.Request, id uuid.UUID) error {
	f, err := s.Drawings.File(r.Context(), id, r.PathValue("fileId"))
	if err != nil {
		return err
	}
	h := w.Header()
	h.Set("Content-Type", f.MimeType)
	h.Set("Content-Security-Policy", DrawingFilePolicy)
	h.Set("X-Content-Type-Options", "nosniff")
	h.Set("Cache-Control", "private, no-store")
	w.WriteHeader(http.StatusOK)
	_, _ = w.Write(f.Data)
	return nil
}

// putDrawingFile is PUT /drawings/{drawingId}/files/{fileId}.
func (s *Server) putDrawingFile(w http.ResponseWriter, r *http.Request, id uuid.UUID) error {
	data, err := readBody(w, r, drawings.MaxFileBytes)
	if err != nil {
		return err
	}
	if err := s.Drawings.PutFile(r.Context(), id, drawings.File{ID: r.PathValue("fileId"), MimeType: r.Header.Get("Content-Type"), Data: data}); err != nil {
		return err
	}
	w.WriteHeader(http.StatusNoContent)
	return nil
}

// listDrawingVersions is GET /drawings/{drawingId}/versions.
func (s *Server) listDrawingVersions(w http.ResponseWriter, r *http.Request, id uuid.UUID) error {
	list, err := s.Drawings.Versions(r.Context(), id)
	if err != nil {
		return err
	}
	writeJSON(w, http.StatusOK, map[string]any{"versions": list})
	return nil
}

// getDrawingVersion is GET /drawings/{drawingId}/versions/{versionId}.
func (s *Server) getDrawingVersion(w http.ResponseWriter, r *http.Request, id uuid.UUID) error {
	file, err := s.Drawings.Version(r.Context(), id, r.PathValue("versionId"))
	if err != nil {
		return err
	}
	writeJSON(w, http.StatusOK, file)
	return nil
}

// restoreDrawingVersion is POST /drawings/{drawingId}/versions/{versionId}/restore.
func (s *Server) restoreDrawingVersion(w http.ResponseWriter, r *http.Request, id uuid.UUID) error {
	out, err := s.Drawings.Restore(r.Context(), id, r.PathValue("versionId"), drawings.Person())
	if err != nil {
		return err
	}
	writeJSON(w, http.StatusOK, out)
	return nil
}

// drawingActionBody is the limit for the request of one drawing tool: thousands of elements.
const drawingActionBody = 4 << 20

// runDrawingAction is the Agent API's POST /drawings/actions: one drawing tool for the calling instance.
func (s *Server) runDrawingAction(w http.ResponseWriter, r *http.Request) {
	if s.DrawingActions == nil {
		s.fail(w, r, apperr.Forbidden("This server keeps no drawings."))
		return
	}
	p, ok := auth.From(r.Context())
	if !ok || p.Kind != auth.KindAgent {
		s.fail(w, r, apperr.Forbidden("Only an Agent uses the drawing tools."))
		return
	}
	var in apitypes.DrawingActionRequest
	if err := readJSON(w, r, drawingActionBody, &in); err != nil {
		s.fail(w, r, err)
		return
	}
	who := drawingactions.Who{Instance: p.ID, Agent: p.ID, ToolCallID: in.ToolCallID}
	if p.RuntimeID != uuid.Nil {
		who.Instance = p.RuntimeID
	}
	out, err := s.DrawingActions.Run(r.Context(), who, in.Tool, in.Input)
	if err != nil {
		s.fail(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, out)
}

// streamDrawingList is GET /drawings/events: which drawings there are, in all projects.
func (s *Server) streamDrawingList(w http.ResponseWriter, r *http.Request) {
	ls, err := s.openDrawingListStream(r.Context(), r.Header.Get("Last-Event-ID"))
	if err != nil {
		s.fail(w, r, err)
		return
	}
	s.serveStream(w, r, ls, "stream", "drawings")
}

// streamDrawing is GET /drawings/{drawingId}/events: what happens to one drawing.
func (s *Server) streamDrawing(w http.ResponseWriter, r *http.Request, id uuid.UUID) error {
	ls, err := s.openDrawingStream(r.Context(), id, r.Header.Get("Last-Event-ID"))
	if err != nil {
		return err
	}
	s.serveStream(w, r, ls, "drawingId", id.String())
	return nil
}
