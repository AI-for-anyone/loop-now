package httpapi

import (
	"net/http"
	"strconv"

	"loop-now/internal/server/apitypes"
	"loop-now/internal/server/apperr"
	"loop-now/internal/server/auth"
	"loop-now/internal/server/browser"
)

// errNoBrowser: this server has no browser bridge (tests that do not set it).
var errNoBrowser = apperr.NotFound("Browser")

// getBrowser is GET /browser.
func (s *Server) getBrowser(w http.ResponseWriter, r *http.Request) {
	if s.Browser == nil {
		s.fail(w, r, errNoBrowser)
		return
	}
	out, err := s.Browser.State(r.Context())
	if err != nil {
		s.fail(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, out)
}

// stopBrowser is POST /browser/stop ("Stop all").
func (s *Server) stopBrowser(w http.ResponseWriter, r *http.Request) {
	if s.Browser == nil {
		s.fail(w, r, errNoBrowser)
		return
	}
	if err := s.Browser.Stop(r.Context()); err != nil {
		s.fail(w, r, err)
		return
	}
	s.getBrowser(w, r)
}

// closeBrowserTab is DELETE /browser/tabs/{tabId}.
func (s *Server) closeBrowserTab(w http.ResponseWriter, r *http.Request) {
	if s.Browser == nil {
		s.fail(w, r, errNoBrowser)
		return
	}
	id, err := strconv.Atoi(r.PathValue("tabId"))
	if err != nil || id < 0 {
		s.fail(w, r, apperr.NotFound("Tab"))
		return
	}
	if err := s.Browser.CloseTab(r.Context(), id); err != nil {
		s.fail(w, r, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

// takeBackBrowserTab is POST /browser/tabs/{tabId}/take-back.
func (s *Server) takeBackBrowserTab(w http.ResponseWriter, r *http.Request) {
	if s.Browser == nil {
		s.fail(w, r, errNoBrowser)
		return
	}
	id, err := strconv.Atoi(r.PathValue("tabId"))
	if err != nil || id < 0 {
		s.fail(w, r, apperr.NotFound("Handed-over tab"))
		return
	}
	if err := s.Browser.TakeBack(r.Context(), id); err != nil {
		s.fail(w, r, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

// revokeBrowserSiteGrant is DELETE /browser/site-grants/{grantId}.
func (s *Server) revokeBrowserSiteGrant(w http.ResponseWriter, r *http.Request) {
	if s.Browser == nil {
		s.fail(w, r, errNoBrowser)
		return
	}
	id, err := pathUUID(r, "grantId")
	if err != nil {
		s.fail(w, r, err)
		return
	}
	if err := s.Browser.RevokeGrant(r.Context(), id); err != nil {
		s.fail(w, r, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

// revealBrowserExtensionFolder is POST /browser/extension-folder/reveal.
func (s *Server) revealBrowserExtensionFolder(w http.ResponseWriter, r *http.Request) {
	if s.Browser == nil {
		s.fail(w, r, errNoBrowser)
		return
	}
	if err := s.Browser.RevealFolder(); err != nil {
		s.fail(w, r, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

// createBrowserPairingCode is POST /browser/pairing-codes: a one-time code the extension trades for its key.
func (s *Server) createBrowserPairingCode(w http.ResponseWriter, r *http.Request) {
	if s.Browser == nil {
		s.fail(w, r, errNoBrowser)
		return
	}
	out, err := s.Browser.NewPairingCode()
	if err != nil {
		s.fail(w, r, err)
		return
	}
	writeJSON(w, http.StatusCreated, out)
}

// runBrowserAction is the Agent API's POST /browser/actions: one browser tool for the calling instance.
func (s *Server) runBrowserAction(w http.ResponseWriter, r *http.Request) {
	if s.Browser == nil {
		s.fail(w, r, apperr.Forbidden("This server has no browser bridge."))
		return
	}
	p, ok := auth.From(r.Context())
	if !ok || p.Kind != auth.KindAgent {
		s.fail(w, r, apperr.Forbidden("Only an Agent uses the browser tools."))
		return
	}
	var in apitypes.BrowserActionRequest
	if err := readJSON(w, r, 1<<20, &in); err != nil {
		s.fail(w, r, err)
		return
	}
	who := browser.Who{Instance: p.ID, Agent: p.ID, ToolCallID: in.ToolCallID}
	if p.RuntimeID != [16]byte{} {
		who.Instance = p.RuntimeID
	}
	out, err := s.Browser.Run(r.Context(), who, in.Tool, in.Input)
	if err != nil {
		s.fail(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, out)
}

// getToolImage is GET /tool-images/{imageId}: an image Loop Now kept of a tool call (a browser screenshot).
func (s *Server) getToolImage(w http.ResponseWriter, r *http.Request) {
	id, err := pathUUID(r, "imageId")
	if err != nil {
		s.fail(w, r, err)
		return
	}
	img, data, err := s.Store.ToolImageData(r.Context(), id)
	if err != nil {
		s.fail(w, r, err)
		return
	}
	w.Header().Set("Content-Type", img.MimeType)
	w.Header().Set("Cache-Control", "private, max-age=86400, immutable")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.WriteHeader(http.StatusOK)
	_, _ = w.Write(data)
}
