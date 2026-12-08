package httpapi_test

import (
	"io"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"loop-now/internal/server/apitypes"
)

const rawSandbox = "sandbox allow-scripts allow-forms allow-popups allow-modals allow-downloads"

// checkRawHeaders checks the headers that keep a file of an Agent folder from acting as the console; every response of
// the raw endpoints carries them, errors included.
func checkRawHeaders(t *testing.T, what string, h http.Header) {
	t.Helper()
	if h.Get("Content-Security-Policy") != rawSandbox || h.Get("X-Content-Type-Options") != "nosniff" || h.Get("Referrer-Policy") != "no-referrer" {
		t.Errorf("%s: sandbox headers missing: %v", what, h)
	}
	if strings.Contains(h.Get("Content-Security-Policy"), "allow-same-origin") {
		t.Errorf("%s: the page must not keep the console's origin", what)
	}
}

// checkMediaHeaders checks the headers of a video or audio file: no sandbox, so the browser's own player keeps the
// server's origin and its requests for the file stay same-origin; the type is still never guessed from the bytes.
func checkMediaHeaders(t *testing.T, what string, h http.Header) {
	t.Helper()
	if h.Values("Content-Security-Policy") != nil {
		t.Errorf("%s: a video or audio file plays without the sandbox: %v", what, h)
	}
	if h.Get("X-Content-Type-Options") != "nosniff" || h.Get("Referrer-Policy") != "no-referrer" {
		t.Errorf("%s: nosniff and no-referrer missing: %v", what, h)
	}
}

// TestFolderRawFile serves files of an Agent folder as themselves, sandboxed, under a URL path that mirrors the folder,
// so a page's relative URLs reach the files beside it.
func TestFolderRawFile(t *testing.T) {
	e := newEnv(t)
	agent := decode[apitypes.Agent](t, e.expect(201, "POST", e.agents(), map[string]any{"name": "Pages", "model": map[string]string{"provider": "anthropic", "modelId": "claude-x"}}))
	base := "/agents/" + agent.ID.String() + "/folder"
	loc := decode[apitypes.FolderLocation](t, e.expect(200, "GET", base, nil))
	write := func(rel, body string) {
		t.Helper()
		p := filepath.Join(loc.Path, rel)
		if err := os.MkdirAll(filepath.Dir(p), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(p, []byte(body), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	write("site/index.html", `<link rel="stylesheet" href="style.css"><img src="img/dot.png"><a href="../notes.md">notes</a>`)
	write("site/style.css", "body{color:red}")
	write("site/app.js", "console.log(1)")
	write("site/img/dot.png", "\x89PNG\r\n\x1a\n")
	write("site/image.svg", `<svg xmlns="http://www.w3.org/2000/svg"></svg>`)
	write("site/data.json", `{"a":1}`)
	write("notes.md", "# Notes 中文") // check-english: zh (UTF-8 text must be served as UTF-8)
	write("Makefile", "all:\n\techo hi\n")
	write("blob.bin", "\x00\x01\x02\xff")
	write("big.html", strings.Repeat("x", 2048)) // the test limit (textEdit.maxBytes) is 1024
	write("doc.pdf", "%PDF-1.4\n")
	write("page.xml", `<?xml version="1.0"?><a/>`)
	write("media/clip.mp4", "\x00\x00\x00\x18ftypmp42video-bytes")
	write("media/clip.webm", "\x1a\x45\xdf\xa3webm")
	write("media/clip.m4v", "\x00\x00\x00\x18ftypM4V ")
	write("media/clip.mov", "\x00\x00\x00\x14ftypqt  ")
	write("media/clip.ogv", "OggS\x00video")
	write("media/song.mp3", "ID3\x03\x00audio")
	write("media/song.m4a", "\x00\x00\x00\x18ftypM4A ")
	write("media/song.wav", "RIFF\x00\x00\x00\x00WAVE")
	write("media/song.ogg", "OggS\x00audio")
	write("media/song.oga", "OggS\x00audio")
	write("media/song.opus", "OggS\x00opus")
	write("media/song.flac", "fLaC\x00")
	write("media/song.aac", "\xff\xf1aac")
	bigClip := "\x00\x00\x00\x18ftypmp42" + strings.Repeat("v", 4096) // larger than the test limit
	write("media/big.mp4", bigClip)
	write("media/big.flac", "fLaC\x00"+strings.Repeat("a", 2048))
	write("big.txt", strings.Repeat("t", 2048))
	outside := t.TempDir()
	if err := os.WriteFile(filepath.Join(outside, "secret.txt"), []byte("secret"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(filepath.Join(outside, "secret.txt"), filepath.Join(loc.Path, "escape.txt")); err != nil {
		t.Fatal(err)
	}

	// The contract router matches the path parameter as one URL segment, so contract-checked requests encode the
	// slashes; a browser sends them as they are (checked below without the contract client).
	types := map[string]string{
		"site%2Findex.html":    "text/html; charset=utf-8",
		"site%2Fstyle.css":     "text/css; charset=utf-8",
		"site%2Fapp.js":        "text/javascript; charset=utf-8",
		"site%2Fimg%2Fdot.png": "image/png",
		"site%2Fimage.svg":     "image/svg+xml",
		"site%2Fdata.json":     "application/json",
		"notes.md":             "text/plain; charset=utf-8",
		"Makefile":             "text/plain; charset=utf-8",
		"blob.bin":             "application/octet-stream",
		"doc.pdf":              "application/pdf",
		"page.xml":             "text/xml; charset=utf-8",
	}
	for p, want := range types {
		code, _, h := e.do("GET", base+"/raw/"+p, nil)
		if code != 200 || h.Get("Content-Type") != want {
			t.Errorf("%s: %d %q, want %q", p, code, h.Get("Content-Type"), want)
		}
		checkRawHeaders(t, p, h)
		if h.Get("Content-Disposition") != "" {
			t.Errorf("%s: shown in the tab, not downloaded: %v", p, h)
		}
		// A page is left as it is by a proxy on the way (Cloudflare in front of the remote door); other files not.
		wantCache := "no-cache"
		if strings.HasPrefix(want, "text/html") {
			wantCache = "no-cache, no-transform"
		}
		if got := h.Get("Cache-Control"); got != wantCache {
			t.Errorf("%s: Cache-Control %q, want %q", p, got, wantCache)
		}
	}
	// Video and audio play in the browser's own player, which cannot run anything from the file. Sandboxed, that
	// player is an opaque origin and asks for the file again with "Origin: null", which the API refuses, so it stays
	// at 0:00. They are served without the sandbox; their types come from the fixed table, not this computer's.
	media := map[string]string{
		"media%2Fclip.mp4":  "video/mp4",
		"media%2Fclip.webm": "video/webm",
		"media%2Fclip.m4v":  "video/mp4",
		"media%2Fclip.mov":  "video/quicktime",
		"media%2Fclip.ogv":  "video/ogg",
		"media%2Fsong.mp3":  "audio/mpeg",
		"media%2Fsong.m4a":  "audio/mp4",
		"media%2Fsong.wav":  "audio/wav",
		"media%2Fsong.ogg":  "audio/ogg",
		"media%2Fsong.oga":  "audio/ogg",
		"media%2Fsong.opus": "audio/ogg",
		"media%2Fsong.flac": "audio/flac",
		"media%2Fsong.aac":  "audio/aac",
	}
	for p, want := range media {
		code, _, h := e.do("GET", base+"/raw/"+p, nil)
		if code != 200 || h.Get("Content-Type") != want {
			t.Errorf("%s: %d %q, want %q", p, code, h.Get("Content-Type"), want)
		}
		checkMediaHeaders(t, p, h)
	}
	code, part, h := e.do("GET", base+"/raw/media%2Fclip.mp4", nil, "Range", "bytes=0-")
	if code != 206 || string(part) != "\x00\x00\x00\x18ftypmp42video-bytes" || h.Get("Content-Range") != "bytes 0-22/23" {
		t.Fatalf("media Range 0-: %d %q %v", code, part, h)
	}
	checkMediaHeaders(t, "media range 0-", h)
	code, part, h = e.do("GET", base+"/raw/media%2Fclip.mp4", nil, "Range", "bytes=8-11")
	if code != 206 || string(part) != "mp42" || h.Get("Content-Range") != "bytes 8-11/23" {
		t.Fatalf("media Range 8-11: %d %q %v", code, part, h)
	}
	checkMediaHeaders(t, "media range 8-11", h)

	// A browser that opened a video under an older version cached it with the sandbox and a Last-Modified date. A 304,
	// or a 206 to its If-Range, would keep those cached headers, so the video would stay sandboxed and never play.
	// Video and audio are validated by ETag only: a date never matches, and the browser gets the whole file again with
	// the current headers.
	clip, err := os.Stat(filepath.Join(loc.Path, "media", "clip.mp4"))
	if err != nil {
		t.Fatal(err)
	}
	cachedDate := clip.ModTime().UTC().Format(http.TimeFormat)
	code, part, h = e.do("GET", base+"/raw/media%2Fclip.mp4", nil, "If-Modified-Since", cachedDate)
	if code != 200 || len(part) != 23 || h.Get("Content-Type") != "video/mp4" {
		t.Fatalf("old cache entry, If-Modified-Since: want the whole file again, got %d %q %v", code, part, h)
	}
	checkMediaHeaders(t, "media If-Modified-Since", h)
	code, part, h = e.do("GET", base+"/raw/media%2Fclip.mp4", nil, "Range", "bytes=2-2", "If-Range", cachedDate)
	if code != 200 || len(part) != 23 || h.Get("Content-Range") != "" {
		t.Fatalf("old cache entry, Range with a date If-Range: want the whole file again, got %d %q %v", code, part, h)
	}
	checkMediaHeaders(t, "media date If-Range", h)
	etag := h.Get("ETag")
	if !strings.HasPrefix(etag, `"`) || h.Get("Last-Modified") != "" {
		t.Fatalf("media is validated by a strong ETag, without Last-Modified: %v", h)
	}
	code, _, h = e.do("GET", base+"/raw/media%2Fclip.mp4", nil, "If-None-Match", etag)
	if code != 304 || h.Get("ETag") != etag {
		t.Fatalf("If-None-Match with the current ETag: %d %v", code, h)
	}
	checkMediaHeaders(t, "media 304", h)
	code, part, h = e.do("GET", base+"/raw/media%2Fclip.mp4", nil, "Range", "bytes=8-11", "If-Range", etag)
	if code != 206 || string(part) != "mp42" {
		t.Fatalf("Range with the current ETag as If-Range: %d %q %v", code, part, h)
	}
	checkMediaHeaders(t, "media ETag If-Range", h)
	write("media/clip.mp4", "\x00\x00\x00\x18ftypmp42changed-bytes!")
	if err := os.Chtimes(filepath.Join(loc.Path, "media", "clip.mp4"), clip.ModTime(), clip.ModTime().Add(time.Second)); err != nil {
		t.Fatal(err)
	}
	if code, part, h = e.do("GET", base+"/raw/media%2Fclip.mp4", nil, "If-None-Match", etag); code != 200 || len(part) != 26 || h.Get("ETag") == etag {
		t.Fatalf("a changed file gets a new ETag: %d %q %v", code, part, h)
	}
	write("media/clip.mp4", "\x00\x00\x00\x18ftypmp42video-bytes")
	// Other files keep Last-Modified dates; they were sandboxed before and still are, so a cached copy stays right.
	style, err := os.Stat(filepath.Join(loc.Path, "site", "style.css"))
	if err != nil {
		t.Fatal(err)
	}
	code, _, h = e.do("GET", base+"/raw/site%2Fstyle.css", nil, "If-Modified-Since", style.ModTime().UTC().Format(http.TimeFormat))
	if code != 304 {
		t.Fatalf("a page keeps date validation: %d %v", code, h)
	}
	checkRawHeaders(t, "page 304", h)

	// Video and audio have no size limit: the player asks for byte ranges as it plays, so a long video streams. Every
	// other file keeps the limit (big.html and big.txt answer 413 below).
	code, part, h = e.do("GET", base+"/raw/media%2Fbig.mp4", nil)
	if code != 200 || string(part) != bigClip || h.Get("Content-Type") != "video/mp4" {
		t.Fatalf("a video over the limit, whole: %d len=%d %v", code, len(part), h)
	}
	checkMediaHeaders(t, "big media", h)
	code, part, h = e.do("GET", base+"/raw/media%2Fbig.mp4", nil, "Range", "bytes=4000-4011")
	if code != 206 || string(part) != strings.Repeat("v", 12) || h.Get("Content-Range") != "bytes 4000-4011/4108" {
		t.Fatalf("a video over the limit, far range: %d %q %v", code, part, h)
	}
	checkMediaHeaders(t, "big media range", h)
	code, part, h = e.do("GET", base+"/raw/media%2Fbig.flac", nil, "Range", "bytes=0-4")
	if code != 206 || string(part) != "fLaC\x00" || h.Get("Content-Type") != "audio/flac" {
		t.Fatalf("audio over the limit, range: %d %q %v", code, part, h)
	}
	checkMediaHeaders(t, "big audio range", h)

	// Errors stay sandboxed whatever the extension: only a video or audio file actually served drops the sandbox.
	code, _, h = e.do("GET", base+"/raw/media%2Fmissing.mp4", nil)
	if code != 404 {
		t.Errorf("missing media: %d", code)
	}
	checkRawHeaders(t, "missing media", h)

	code, body, _ := e.do("GET", base+"/raw/notes.md", nil)
	if code != 200 || string(body) != "# Notes 中文" { // check-english: zh (UTF-8 text must be served as UTF-8)
		t.Fatalf("bytes as they are: %d %q", code, body)
	}
	code, part, h = e.do("GET", base+"/raw/site%2Fstyle.css", nil, "Range", "bytes=0-3")
	if code != 206 || string(part) != "body" {
		t.Fatalf("Range: %d %q", code, part)
	}
	checkRawHeaders(t, "range", h)

	// HEAD probes on raw files return Content-Length without a body so file cards can display sizes.
	headReq, err := http.NewRequest("HEAD", e.srv.URL+"/api/v1"+base+"/raw/site/style.css", nil)
	if err != nil {
		t.Fatal(err)
	}
	headResp, err := (&http.Client{}).Do(headReq)
	if err != nil {
		t.Fatal(err)
	}
	headBody, _ := io.ReadAll(headResp.Body)
	headResp.Body.Close()
	if headResp.StatusCode != 200 || len(headBody) != 0 || headResp.Header.Get("Content-Length") != "15" {
		t.Fatalf("HEAD raw: %d len=%d content-length=%q", headResp.StatusCode, len(headBody), headResp.Header.Get("Content-Length"))
	}
	checkRawHeaders(t, "head", headResp.Header)
	headReq, err = http.NewRequest("HEAD", e.srv.URL+"/api/v1"+base+"/raw/media/clip.mp4", nil)
	if err != nil {
		t.Fatal(err)
	}
	headResp, err = (&http.Client{}).Do(headReq)
	if err != nil {
		t.Fatal(err)
	}
	headResp.Body.Close()
	if headResp.StatusCode != 200 || headResp.Header.Get("Content-Length") != "23" || headResp.Header.Get("Content-Type") != "video/mp4" {
		t.Fatalf("HEAD media: %d %v", headResp.StatusCode, headResp.Header)
	}
	checkMediaHeaders(t, "head media", headResp.Header)
	headReq, err = http.NewRequest("HEAD", e.srv.URL+"/api/v1"+base+"/raw/media/big.mp4", nil)
	if err != nil {
		t.Fatal(err)
	}
	headResp, err = (&http.Client{}).Do(headReq)
	if err != nil {
		t.Fatal(err)
	}
	headResp.Body.Close()
	if headResp.StatusCode != 200 || headResp.Header.Get("Content-Length") != "4108" {
		t.Fatalf("HEAD of a video over the limit gives its size for the player card: %d %v", headResp.StatusCode, headResp.Header)
	}
	checkMediaHeaders(t, "head big media", headResp.Header)

	// Path rules, each answer sandboxed too.
	for _, c := range []struct {
		path string
		code int
		hdr  []string
	}{
		{"missing.html", 404, nil},
		{"site", 422, nil},
		{"escape.txt", 422, nil},
		{"big.html", 413, nil},
		{"big.txt", 413, nil},
		{"site%2F..%2F..%2Fsecret.txt", 422, invalid},
		{"%2Fetc%2Fpasswd", 422, invalid},
	} {
		code, out, h := e.do("GET", base+"/raw/"+c.path, nil, c.hdr...)
		if code != c.code {
			t.Errorf("%s: want %d, got %d: %s", c.path, c.code, code, out)
		}
		checkRawHeaders(t, c.path, h)
		if strings.Contains(string(out), "secret") {
			t.Errorf("%s: a file outside the folder was served", c.path)
		}
	}

	// As a browser asks: one URL segment per folder level, and the relative URLs of index.html resolve beside it.
	plain := &http.Client{CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}
	get := func(p string) (int, string, http.Header) {
		t.Helper()
		resp, err := plain.Get(e.srv.URL + "/api/v1" + base + "/raw/" + p)
		if err != nil {
			t.Fatal(err)
		}
		defer resp.Body.Close()
		b, _ := io.ReadAll(resp.Body)
		return resp.StatusCode, string(b), resp.Header
	}
	for p, want := range map[string]string{"site/style.css": "body{color:red}", "site/img/dot.png": "\x89PNG\r\n\x1a\n", "notes.md": "# Notes 中文"} { // check-english: zh (UTF-8 text must be served as UTF-8)
		if code, body, h := get(p); code != 200 || body != want {
			t.Errorf("sibling %s: %d %q", p, code, body)
		} else {
			checkRawHeaders(t, p, h)
		}
	}
	if code, body, h := get("media/song.mp3"); code != 200 || body != "ID3\x03\x00audio" {
		t.Errorf("nested media: %d %q", code, body)
	} else {
		checkMediaHeaders(t, "nested media", h)
	}
	// A ".." in the URL never reaches outside the raw view: the router cleans the path first, and an encoded one is
	// refused by the folder's path rules.
	if code, body, _ := get("site/%2E%2E/%2E%2E/%2E%2E/secret.txt"); code == 200 || strings.Contains(body, "secret") {
		t.Errorf("encoded ..: %d %q", code, body)
	}

	// The folder of a task node has the same endpoint; an unknown node is 404, still sandboxed.
	code, _, h = e.do("GET", "/tasks/0192f1a2-0000-7000-8000-000000000001/nodes/0192f1a2-0000-7000-8000-000000000002/folder/raw/index.html", nil)
	if code != 404 {
		t.Errorf("unknown task node: %d", code)
	}
	checkRawHeaders(t, "task node", h)
}

// TestAPIRefusesOtherOrigins: a page of an Agent folder runs sandboxed as an opaque origin, so its requests to the API
// carry "Origin: null". Every route refuses them, reads included, as it refuses any origin other than the console's;
// a video served without the sandbox does not loosen this.
func TestAPIRefusesOtherOrigins(t *testing.T) {
	e := newEnv(t)
	agent := decode[apitypes.Agent](t, e.expect(201, "POST", e.agents(), map[string]any{"name": "Origins", "model": map[string]string{"provider": "anthropic", "modelId": "claude-x"}}))
	base := "/agents/" + agent.ID.String()
	e.expect(200, "PUT", base+"/folder/content?path=page.html", []byte("<p>hi</p>"))
	e.expect(200, "PUT", base+"/folder/content?path=clip.mp4", []byte("\x00\x00\x00\x18ftypmp42"))
	plain := &http.Client{}
	send := func(method, path string, hdr ...string) (int, string) {
		t.Helper()
		req, _ := http.NewRequest(method, e.srv.URL+"/api/v1"+path, nil)
		for i := 0; i+1 < len(hdr); i += 2 {
			req.Header.Set(hdr[i], hdr[i+1])
		}
		resp, err := plain.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		defer resp.Body.Close()
		b, _ := io.ReadAll(resp.Body)
		return resp.StatusCode, string(b)
	}
	for _, origin := range []string{"null", "http://evil.example", "http://127.0.0.1:1"} {
		for _, c := range []struct{ method, path string }{
			{"GET", "/context"},
			{"GET", base},
			{"GET", base + "/folder/entries"},
			{"GET", base + "/folder/content?path=page.html"},
			{"GET", base + "/folder/raw/page.html"},
			{"GET", base + "/folder/raw/clip.mp4"}, // played without the sandbox, but still never for another origin
			{"POST", base + "/messages"},
			{"PUT", base + "/folder/content?path=x.txt"},
			{"OPTIONS", base + "/folder/content?path=x.txt"},
		} {
			code, out := send(c.method, c.path, "Origin", origin, "Access-Control-Request-Method", "PUT")
			if code != http.StatusForbidden || !strings.Contains(out, "forbidden_origin") {
				t.Errorf("Origin %s, %s %s: want 403 forbidden_origin, got %d %s", origin, c.method, c.path, code, out)
			}
		}
	}
	// The console itself (same origin, or the dev server on the allowlist) still works.
	for _, origin := range []string{"http://localhost:5173", e.srv.URL, ""} {
		if code, out := send("GET", base+"/folder/raw/page.html", "Origin", origin); code != 200 || out != "<p>hi</p>" {
			t.Errorf("Origin %q: %d %s", origin, code, out)
		}
	}
}
