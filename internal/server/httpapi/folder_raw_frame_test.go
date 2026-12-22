package httpapi_test

import (
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"loop-now/internal/server/apitypes"
)

// rawFiles is an Agent folder with files in it, for the raw view's tests: the base URL and a function that writes a file.
func rawFiles(t *testing.T, e *env) (base string, write func(rel, body string) string) {
	t.Helper()
	agent := decode[apitypes.Agent](t, e.expect(201, "POST", e.agents(), map[string]any{"name": "Frames", "model": map[string]string{"provider": "anthropic", "modelId": "claude-x"}}))
	folder := "/agents/" + agent.ID.String() + "/folder"
	loc := decode[apitypes.FolderLocation](t, e.expect(200, "GET", folder, nil))
	return folder + "/raw/", func(rel, body string) string {
		t.Helper()
		p := filepath.Join(loc.Path, rel)
		if err := os.MkdirAll(filepath.Dir(p), 0o755); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(p, []byte(body), 0o644); err != nil {
			t.Fatal(err)
		}
		return p
	}
}

// TestRawHTMLInFrame: an HTML file asked for by a frame has the script that reports links to other sites at its end;
// asked for in any other way it is the file, byte for byte.
func TestRawHTMLInFrame(t *testing.T) {
	e := newEnv(t)
	base, write := rawFiles(t, e)
	const page = "<!doctype html>\n<a href=\"https://example.com/\">out</a>\n"
	stat, err := os.Stat(write("page.html", page))
	if err != nil {
		t.Fatal(err)
	}
	write("old.htm", page)
	get := func(name string, hdr ...string) (int, string, http.Header) {
		t.Helper()
		code, body, h := e.do("GET", base+name, nil, hdr...)
		return code, string(body), h
	}

	for _, name := range []string{"page.html", "old.htm"} {
		code, framed, h := get(name, "Sec-Fetch-Dest", "iframe")
		script, ok := strings.CutPrefix(framed, page)
		if code != 200 || !ok || !strings.HasPrefix(script, "<script>") || !strings.HasSuffix(script, "</script>") || !strings.Contains(script, "loop-now:leave") {
			t.Fatalf("%s in a frame: want the file and then the script, got %d %q", name, code, framed)
		}
		if strings.Count(script, "</script") != 1 {
			t.Errorf("the script closes itself once: %q", script)
		}
		checkRawHeaders(t, name+" in a frame", h)
		if h.Get("Content-Type") != "text/html; charset=utf-8" || !strings.Contains(strings.Join(h.Values("Vary"), ","), "Sec-Fetch-Dest") {
			t.Errorf("%s in a frame: %v", name, h)
		}
	}
	for _, dest := range []string{"", "document", "empty", "frame"} {
		hdr := []string{"Sec-Fetch-Dest", dest}
		if dest == "" {
			hdr = nil
		}
		code, body, h := get("page.html", hdr...)
		if code != 200 || body != page {
			t.Errorf("Sec-Fetch-Dest %q: want the file as it is, got %d %q", dest, code, body)
		}
		// Without Vary a browser would show the frame's copy in a tab, or the tab's in a frame.
		if !strings.Contains(strings.Join(h.Values("Vary"), ","), "Sec-Fetch-Dest") {
			t.Errorf("Sec-Fetch-Dest %q: Vary missing: %v", dest, h.Values("Vary"))
		}
	}

	// A browser asks again with the ETag of whichever copy it holds, so the two copies have different ones.
	_, _, plain := get("page.html")
	_, _, framed := get("page.html", "Sec-Fetch-Dest", "iframe")
	if plain.Get("ETag") == "" || framed.Get("ETag") == "" || plain.Get("ETag") == framed.Get("ETag") {
		t.Fatalf("the file and the page in a frame need ETags of their own: %q %q", plain.Get("ETag"), framed.Get("ETag"))
	}
	if code, body, _ := get("page.html", "Sec-Fetch-Dest", "iframe", "If-None-Match", plain.Get("ETag")); code != 200 || !strings.Contains(body, "loop-now:leave") {
		t.Errorf("a frame that holds the plain file gets the page with the script: %d %q", code, body)
	}
	if code, body, _ := get("page.html", "If-None-Match", framed.Get("ETag")); code != 200 || body != page {
		t.Errorf("a tab that holds the frame's page gets the file: %d %q", code, body)
	}
	if code, _, h := get("page.html", "Sec-Fetch-Dest", "iframe", "If-None-Match", framed.Get("ETag")); code != 304 || h.Get("ETag") != framed.Get("ETag") {
		t.Errorf("an unchanged page in a frame: %d %v", code, h)
	}

	// Older versions served the plain file to frames, with a date only. A 304 to that date would keep the page without
	// the script for good, so a date never matches in a frame.
	date := stat.ModTime().UTC().Format(http.TimeFormat)
	code, body, h := get("page.html", "Sec-Fetch-Dest", "iframe", "If-Modified-Since", date)
	if code != 200 || !strings.Contains(body, "loop-now:leave") || h.Get("Last-Modified") != "" {
		t.Errorf("old cache entry in a frame: want the page again, without a date, got %d %q %v", code, body, h)
	}

	// Only UTF-8 pages: ASCII at the end of a UTF-16 file would show as stray characters.
	utf16 := "\xff\xfe<\x00p\x00>\x00"
	write("wide.html", utf16)
	if code, body, _ := get("wide.html", "Sec-Fetch-Dest", "iframe"); code != 200 || body != utf16 {
		t.Errorf("a UTF-16 page in a frame is left alone: %d %q", code, body)
	}

	// Other kinds of files are themselves in a frame too, errors stay errors, and the size limit counts the file alone.
	write("note.txt", "text")
	if code, body, _ := get("note.txt", "Sec-Fetch-Dest", "iframe"); code != 200 || body != "text" {
		t.Errorf("a text file in a frame: %d %q", code, body)
	}
	if code, body, h := get("missing.html", "Sec-Fetch-Dest", "iframe"); code != 404 || strings.Contains(body, "loop-now:leave") {
		t.Errorf("a missing page in a frame: %d %q", code, body)
	} else {
		checkRawHeaders(t, "missing page in a frame", h)
	}
	write("full.html", strings.Repeat("x", 1024)) // exactly the test limit (textEdit.maxBytes)
	if code, body, _ := get("full.html", "Sec-Fetch-Dest", "iframe"); code != 200 || !strings.Contains(body, "loop-now:leave") {
		t.Errorf("a page of the largest size in a frame: %d", code)
	}
}

// TestRawFileETag: every raw file has a strong ETag from its modification time in nanoseconds and its size, so two
// versions of the same size written within one second are told apart; HEAD gives it too.
func TestRawFileETag(t *testing.T) {
	e := newEnv(t)
	base, write := rawFiles(t, e)
	second := time.Date(2026, 12, 1, 10, 0, 0, 0, time.UTC)
	version := func(name, body string, at time.Time) (string, string) {
		t.Helper()
		if err := os.Chtimes(write(name, body), at, at); err != nil {
			t.Fatal(err)
		}
		code, got, h := e.do("GET", base+name, nil)
		if code != 200 || string(got) != body {
			t.Fatalf("%s: %d %q", name, code, got)
		}
		return h.Get("ETag"), h.Get("Last-Modified")
	}
	for _, name := range []string{"plan.md", "data.csv", "page.html", "app.js", "doc.pdf", "dot.png", "blob.bin", "clip.mp4"} {
		one, dateOne := version(name, "version 1", second.Add(100*time.Millisecond))
		two, dateTwo := version(name, "version 2", second.Add(900*time.Millisecond))
		if !strings.HasPrefix(one, `"`) || !strings.HasPrefix(two, `"`) || one == two || dateOne != dateTwo {
			t.Errorf("%s: two writes in one second need two strong ETags: %q %q (dates %q %q)", name, one, two, dateOne, dateTwo)
		}
		req, err := http.NewRequest("HEAD", e.srv.URL+"/api/v1"+base+name, nil)
		if err != nil {
			t.Fatal(err)
		}
		resp, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		resp.Body.Close()
		if resp.StatusCode != 200 || resp.Header.Get("ETag") != two {
			t.Errorf("%s: HEAD %d %q, want the ETag %q", name, resp.StatusCode, resp.Header.Get("ETag"), two)
		}
		// The browser holds the first version: the date still matches, the ETag does not.
		code, body, _ := e.do("GET", base+name, nil, "If-None-Match", one, "If-Modified-Since", second.Format(http.TimeFormat))
		if code != 200 || string(body) != "version 2" {
			t.Errorf("%s: a changed file with the old ETag: %d %q", name, code, body)
		}
		if code, _, _ = e.do("GET", base+name, nil, "If-None-Match", two); code != 304 {
			t.Errorf("%s: an unchanged file: %d", name, code)
		}
	}
}
