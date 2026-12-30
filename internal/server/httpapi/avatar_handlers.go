package httpapi

import (
	"encoding/json"
	"mime"
	"net/http"

	"github.com/google/uuid"

	"loop-now/internal/server/apitypes"
	"loop-now/internal/server/apperr"
	"loop-now/internal/server/messageimage"
)

// What a picture may be to become an avatar. The console sends squares of 256.
const (
	avatarPictureBytes = 512 << 10
	avatarPictureMin   = 64
	avatarPictureMax   = 1024
)

// avatar handles a request about the avatar of the Agent in the path.
func (s *Server) avatar(handle func(w http.ResponseWriter, r *http.Request, agent uuid.UUID) error) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		id, err := pathUUID(r, "agentId")
		if err == nil {
			err = handle(w, r, id)
		}
		if err != nil {
			s.fail(w, r, err)
		}
	}
}

// listAgentAvatars is GET /agent-avatars.
func (s *Server) listAgentAvatars(w http.ResponseWriter, r *http.Request) {
	list, err := s.Store.AgentAvatars(r.Context())
	if err != nil {
		s.fail(w, r, err)
		return
	}
	out := apitypes.AgentAvatarList{Avatars: make([]apitypes.AgentAvatar, len(list))}
	for i, a := range list {
		out.Avatars[i] = apitypes.NewAgentAvatar(a)
	}
	writeJSON(w, http.StatusOK, out)
}

// putAgentAvatar is PUT /agents/{agentId}/avatar.
func (s *Server) putAgentAvatar(w http.ResponseWriter, r *http.Request, agent uuid.UUID) error {
	var in struct {
		Face json.RawMessage `json:"face"`
	}
	if err := readJSON(w, r, jsonLimit, &in); err != nil {
		return err
	}
	// Without face it is a mistake, not a wish for the Agent's own monster: that is null.
	var face *apitypes.AgentFace
	if in.Face == nil || json.Unmarshal(in.Face, &face) != nil || face != nil && !face.Known() {
		return apperr.Invalid("face", "Must be null, or a kind and a color of AgentFace.")
	}
	var chosen apitypes.AgentFace
	if face != nil {
		chosen = *face
	}
	a, err := s.Store.SetAgentFace(r.Context(), agent, chosen.Kind, chosen.Color)
	if err != nil {
		return err
	}
	writeJSON(w, http.StatusOK, apitypes.NewAgentAvatar(a))
	return nil
}

// putAgentAvatarPicture is PUT /agents/{agentId}/avatar/picture.
func (s *Server) putAgentAvatarPicture(w http.ResponseWriter, r *http.Request, agent uuid.UUID) error {
	mimeType, _, err := mime.ParseMediaType(r.Header.Get("Content-Type"))
	if err != nil {
		return apperr.Invalid("Content-Type", "Must be image/png, image/jpeg or image/webp.")
	}
	data, err := readBody(w, r, avatarPictureBytes)
	if err != nil {
		return err
	}
	ref, err := messageimage.Inspect(data, mimeType, avatarPictureBytes, avatarPictureMax*avatarPictureMax)
	if err != nil {
		return apperr.Invalid("picture", err.Error())
	}
	if ref.Width != ref.Height || ref.Width < avatarPictureMin || ref.Width > avatarPictureMax {
		return apperr.Invalid("picture", "Must be a square of 64 to 1024 pixels a side.")
	}
	a, err := s.Store.SetAgentPicture(r.Context(), agent, mimeType, data)
	if err != nil {
		return err
	}
	writeJSON(w, http.StatusOK, apitypes.NewAgentAvatar(a))
	return nil
}

// getAgentAvatarPicture is GET /agents/{agentId}/avatar/picture.
func (s *Server) getAgentAvatarPicture(w http.ResponseWriter, r *http.Request, agent uuid.UUID) error {
	a, data, err := s.Store.AgentAvatarPicture(r.Context(), agent)
	if err != nil {
		return err
	}
	h := w.Header()
	h.Set("Content-Type", a.Mime)
	h.Set("X-Content-Type-Options", "nosniff")
	if r.URL.Query().Get("v") == apitypes.AvatarPictureVersion(a.BlobSHA) {
		h.Set("Cache-Control", "private, max-age=31536000, immutable")
	} else {
		h.Set("Cache-Control", "no-cache")
	}
	w.WriteHeader(http.StatusOK)
	_, _ = w.Write(data)
	return nil
}

// fetchAvatarPicture is POST /agent-avatars/fetch.
func (s *Server) fetchAvatarPicture(w http.ResponseWriter, r *http.Request) {
	var in struct {
		URL string `json:"url"`
	}
	if err := readJSON(w, r, jsonLimit, &in); err != nil {
		s.fail(w, r, err)
		return
	}
	mimeType, data, err := s.WebPictures.Get(r.Context(), in.URL)
	if err != nil {
		s.fail(w, r, err)
		return
	}
	h := w.Header()
	h.Set("Content-Type", mimeType)
	h.Set("Content-Security-Policy", DrawingFilePolicy)
	h.Set("X-Content-Type-Options", "nosniff")
	h.Set("Cache-Control", "private, no-store")
	w.WriteHeader(http.StatusOK)
	_, _ = w.Write(data)
}
