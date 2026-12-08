package httpapi

import (
	"net/http"
	"net/http/httptest"
	"testing"
)

// A proxy in front of a computer's address (Cloudflare, for https://<id>.loop-now.app) must not change a page: every
// HTML response, and every response whose type is not known when its header goes out, says no-transform. Other
// responses keep their headers as the handler wrote them, so such a proxy may still compress scripts and JSON.
func TestNoTransformPages(t *testing.T) {
	for _, c := range []struct {
		name    string
		handler http.HandlerFunc
		want    []string // the Cache-Control values sent
	}{
		{"console page", func(w http.ResponseWriter, r *http.Request) {
			w.Header().Set("Content-Type", "text/html; charset=utf-8")
			w.Header().Set("Cache-Control", "no-cache")
			w.WriteHeader(http.StatusOK)
			_, _ = w.Write([]byte("<!doctype html>"))
		}, []string{"no-cache, no-transform"}},
		{"page written without WriteHeader", func(w http.ResponseWriter, r *http.Request) {
			w.Header().Set("Content-Type", "text/html")
			_, _ = w.Write([]byte("<!doctype html>"))
		}, []string{"no-transform"}},
		{"XHTML page", func(w http.ResponseWriter, r *http.Request) {
			w.Header().Set("Content-Type", "application/xhtml+xml")
			w.Header().Set("Cache-Control", "private, no-store")
			w.WriteHeader(http.StatusOK)
		}, []string{"private, no-store, no-transform"}},
		{"type not known yet", func(w http.ResponseWriter, r *http.Request) {
			_, _ = w.Write([]byte("<!doctype html><title>sniffed</title>"))
		}, []string{"no-transform"}},
		{"several Cache-Control lines", func(w http.ResponseWriter, r *http.Request) {
			w.Header().Set("Content-Type", "text/html")
			w.Header().Add("Cache-Control", "no-cache")
			w.Header().Add("Cache-Control", "private")
			w.WriteHeader(http.StatusOK)
		}, []string{"no-cache, private, no-transform"}},
		{"already said", func(w http.ResponseWriter, r *http.Request) {
			w.Header().Set("Content-Type", "text/html")
			w.Header().Set("Cache-Control", "No-Transform, no-cache")
			w.WriteHeader(http.StatusOK)
		}, []string{"No-Transform, no-cache"}},
		{"JSON", func(w http.ResponseWriter, r *http.Request) {
			writeJSON(w, http.StatusOK, map[string]int{"a": 1})
		}, nil},
		{"hashed script", func(w http.ResponseWriter, r *http.Request) {
			w.Header().Set("Content-Type", "text/javascript; charset=utf-8")
			w.Header().Set("Cache-Control", "public, max-age=31536000, immutable")
			_, _ = w.Write([]byte("console.log(1)"))
		}, []string{"public, max-age=31536000, immutable"}},
		{"plain text error", func(w http.ResponseWriter, r *http.Request) {
			http.Error(w, "nope", http.StatusNotFound)
		}, nil},
	} {
		t.Run(c.name, func(t *testing.T) {
			rec := httptest.NewRecorder()
			noTransformPages(c.handler).ServeHTTP(rec, httptest.NewRequest("GET", "/", nil))
			got := rec.Result().Header.Values("Cache-Control")
			if len(got) != len(c.want) {
				t.Fatalf("Cache-Control %q, want %q", got, c.want)
			}
			for i := range got {
				if got[i] != c.want[i] {
					t.Fatalf("Cache-Control %q, want %q", got, c.want)
				}
			}
		})
	}
}

// The wrapper keeps what streams and upgrades need from the writer beneath it.
func TestNoTransformPagesKeepsTheWriter(t *testing.T) {
	rec := httptest.NewRecorder()
	noTransformPages(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "text/event-stream")
		if err := http.NewResponseController(w).Flush(); err != nil {
			t.Errorf("flush: %v", err)
		}
		if _, ok := w.(http.Flusher); !ok {
			t.Error("not a Flusher")
		}
	})).ServeHTTP(rec, httptest.NewRequest("GET", "/", nil))
	if !rec.Flushed {
		t.Error("the flush did not reach the writer beneath")
	}
	if got := rec.Result().Header.Values("Cache-Control"); len(got) != 0 {
		t.Errorf("an event stream keeps its headers: %q", got)
	}
}
