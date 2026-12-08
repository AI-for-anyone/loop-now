package httpapi

import (
	"mime"
	"net/http"
	"strings"
)

// noTransformPages adds no-transform to the Cache-Control of every HTML response, and of every response whose type is
// not known yet when its header goes out (it may be sniffed as HTML). A computer's address https://<id>.loop-now.app
// reaches the remote door through Cloudflare, whose Web Analytics, when set to inject automatically, puts its script
// into every HTML page of the zone that does not say no-transform. The website uses the manual snippet instead
// (site/scripts/visit-counter.ts), so nothing is injected; this keeps the console and the pages it shows uncounted
// should that ever change. Other responses (scripts, styles, JSON, event streams) keep their headers, so a proxy may
// still compress them.
func noTransformPages(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		next.ServeHTTP(&noTransformWriter{ResponseWriter: w}, r)
	})
}

type noTransformWriter struct {
	http.ResponseWriter
	sent bool
}

// header adds no-transform before the header goes out.
func (w *noTransformWriter) header() {
	if w.sent {
		return
	}
	w.sent = true
	h := w.Header()
	if !mayBePage(h.Get("Content-Type")) {
		return
	}
	values := h.Values("Cache-Control")
	for _, v := range values {
		for _, d := range strings.Split(v, ",") {
			if strings.EqualFold(strings.TrimSpace(d), "no-transform") {
				return
			}
		}
	}
	h.Set("Cache-Control", strings.Join(append(values, "no-transform"), ", "))
}

// mayBePage reports whether a response of this Content-Type can be an HTML page; an empty type is not known yet.
func mayBePage(contentType string) bool {
	if contentType == "" {
		return true
	}
	t, _, err := mime.ParseMediaType(contentType)
	if err != nil {
		return true
	}
	return t == "text/html" || t == "application/xhtml+xml"
}

func (w *noTransformWriter) WriteHeader(code int) {
	// 1xx answers are not the final header; the final one comes later.
	if code >= 200 {
		w.header()
	}
	w.ResponseWriter.WriteHeader(code)
}

func (w *noTransformWriter) Write(b []byte) (int, error) {
	w.header()
	return w.ResponseWriter.Write(b)
}

func (w *noTransformWriter) Flush() {
	w.header()
	if f, ok := w.ResponseWriter.(http.Flusher); ok {
		f.Flush()
	}
}

func (w *noTransformWriter) Unwrap() http.ResponseWriter { return w.ResponseWriter }
