package browser_test

import (
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"

	"loop-now/internal/server/apperr"
	"loop-now/internal/server/browser"
	"loop-now/internal/server/browser/browsertest"
	"loop-now/internal/server/executor"
)

// uploadInput is upload_file's input.
func uploadInput(tab int, ref string, paths ...string) string {
	b, _ := json.Marshal(map[string]any{"tabId": tab, "ref": ref, "paths": paths})
	return string(b)
}

// file writes a file of size bytes into dir.
func file(t *testing.T, dir, name string, size int) string {
	t.Helper()
	p := filepath.Join(dir, name)
	if err := os.WriteFile(p, make([]byte, size), 0o600); err != nil {
		t.Fatal(err)
	}
	return p
}

func callsOf(x *browsertest.Extension, method string) []browsertest.Call {
	var out []browsertest.Call
	for _, c := range x.Calls() {
		if c.Method == method {
			out = append(out, c)
		}
	}
	return out
}

func TestUploadFileAsksWithTheFilesAndTheSite(t *testing.T) {
	e := newEnv(t)
	x := e.connect(browsertest.Options{Version: "0.3.3"})
	dir := t.TempDir()
	clip, cover := file(t, dir, "clip.mp4", 2_400_000), file(t, dir, "cover.jpg", 1500)
	tab := e.open(e.a, "https://creator.xiaohongshu.com/publish")
	x.Name("e5", "Upload video")

	e.ask.answer = func(executor.PermissionAsk) executor.PermissionAnswer { return executor.PermissionAnswer{} }
	res := e.run(e.a, "upload_file", uploadInput(tab, "e5", clip, cover))
	if !res.IsError || !strings.Contains(text(res), "did not allow") {
		t.Fatalf("refused upload: %+v", res)
	}
	q := e.ask.last()
	if q.Title != "Chrome: upload 2 files (2.4 MB) to creator.xiaohongshu.com" || q.Browser.Action != "upload" ||
		q.Browser.Site != "creator.xiaohongshu.com" || q.Browser.Target != "clip.mp4 (2.4 MB), cover.jpg (1.5 KB)" ||
		q.Browser.PageTitle != "Page https://creator.xiaohongshu.com/publish" || q.Kind != executor.PermissionTool {
		t.Fatalf("upload asked %+v %+v", q, q.Browser)
	}
	for _, want := range []string{`upload_file into button "Upload video" (ref=e5)`, clip + " (2.4 MB)", cover + " (1.5 KB)", "to creator.xiaohongshu.com", "on https://creator.xiaohongshu.com/publish"} {
		if !strings.Contains(q.Detail, want) {
			t.Fatalf("the detail does not say %q:\n%s", want, q.Detail)
		}
	}
	if len(callsOf(x, "upload_file")) != 0 {
		t.Fatal("a refused upload reached the browser")
	}

	e.ask.answer = nil
	if res := e.run(e.a, "upload_file", uploadInput(tab, "e5", clip)); res.IsError {
		t.Fatalf("upload: %+v", res)
	}
	if q := e.ask.last(); q.Title != "Chrome: upload clip.mp4 (2.4 MB) to creator.xiaohongshu.com" || q.Browser.Target != "clip.mp4 (2.4 MB)" {
		t.Fatalf("one file asked %+v %+v", q, q.Browser)
	}
	calls := callsOf(x, "upload_file")
	if len(calls) != 1 {
		t.Fatalf("upload calls: %+v", calls)
	}
	p := calls[0].Params
	if paths, _ := p["paths"].([]any); len(paths) != 1 || paths[0] != clip || p["ref"] != "e5" || p["owner"] != e.a.String() {
		t.Fatalf("the extension got %+v", p)
	}

	// x and y: the point that opens the chooser is named as clicking names it.
	b, _ := json.Marshal(map[string]any{"tabId": tab, "x": 40, "y": 50, "paths": []string{cover}})
	if res := e.run(e.a, "upload_file", string(b)); res.IsError {
		t.Fatalf("upload at x and y: %+v", res)
	}
	if q := e.ask.last(); !strings.Contains(q.Detail, "upload_file into button (x=40 y=50)") {
		t.Fatalf("x and y asked:\n%s", q.Detail)
	}
}

func TestUploadFileIsAllowedOnAnAllowedSiteAndInFullMode(t *testing.T) {
	e := newEnv(t)
	x := e.connect(browsertest.Options{Version: "0.3.3"})
	clip := file(t, t.TempDir(), "clip.mp4", 10)
	tab := e.open(e.a, "https://creator.example/publish")
	x.Name("e5", "Upload")
	if _, err := e.st.GrantBrowserSite(context.Background(), e.a, "creator.example"); err != nil {
		t.Fatal(err)
	}
	before := e.ask.count()
	if res := e.run(e.a, "upload_file", uploadInput(tab, "e5", clip)); res.IsError {
		t.Fatalf("upload: %+v", res)
	}
	e.callers[e.b] = browser.Caller{Mode: executor.ModeFull, Runtime: "codex", Chrome: true}
	other := e.open(e.b, "https://mail.example/")
	if res := e.run(e.b, "upload_file", uploadInput(other, "e5", clip)); res.IsError {
		t.Fatalf("upload in full mode: %+v", res)
	}
	if e.ask.count() != before {
		t.Fatalf("asked %d times", e.ask.count()-before)
	}
	if n := len(callsOf(x, "upload_file")); n != 2 {
		t.Fatalf("%d uploads reached the browser", n)
	}
}

func TestUploadFileChecksTheFilesBeforeAsking(t *testing.T) {
	e := newEnv(t)
	x := e.connect(browsertest.Options{Version: "0.4.0"})
	dir := t.TempDir()
	clip := file(t, dir, "clip.mp4", 10)
	tab := e.open(e.a, "https://creator.example/publish")
	x.Name("e5", "Upload")
	before := e.ask.count()
	cases := map[string][]string{
		"There is no file " + filepath.Join(dir, "gone.mp4"): {clip, filepath.Join(dir, "gone.mp4")},
		"is a folder, not a file":                            {dir},
	}
	if runtime.GOOS != "windows" && os.Geteuid() != 0 {
		locked := file(t, dir, "locked.mp4", 10)
		if err := os.Chmod(locked, 0); err != nil {
			t.Fatal(err)
		}
		cases["cannot be read"] = []string{locked}
	}
	for want, paths := range cases {
		res := e.run(e.a, "upload_file", uploadInput(tab, "e5", paths...))
		if !res.IsError || !strings.Contains(text(res), want) {
			t.Fatalf("%v: %+v, want %q", paths, res, want)
		}
	}
	// A path that is not absolute is not upload_file's input at all.
	_, err := e.svc.Run(context.Background(), browser.Who{Instance: e.a, Agent: e.a}, "upload_file", json.RawMessage(uploadInput(tab, "e5", "clip.mp4")))
	if !apperr.Is(err, apperr.CodeValidationFailed) || !strings.Contains(err.Error(), "not an absolute path") {
		t.Fatalf("a relative path: %v", err)
	}
	if e.ask.count() != before || len(callsOf(x, "upload_file")) != 0 {
		t.Fatalf("asked %d times, %d uploads reached the browser", e.ask.count()-before, len(callsOf(x, "upload_file")))
	}
}

func TestUploadFileWithAnOlderExtensionSaysToUpdateIt(t *testing.T) {
	e := newEnv(t)
	x := e.connect(browsertest.Options{Version: "0.3.2"})
	clip := file(t, t.TempDir(), "clip.mp4", 10)
	tab := e.open(e.a, "https://creator.example/publish")
	x.Name("e5", "Upload")
	before := e.ask.count()
	res := e.run(e.a, "upload_file", uploadInput(tab, "e5", clip))
	got := text(res)
	for _, want := range []string{"version 0.3.2", "0.3.3", "chrome://extensions", "reload", "/tmp/ext", "do not click"} {
		if !res.IsError || !strings.Contains(got, want) {
			t.Fatalf("an older extension: %q does not say %q", got, want)
		}
	}
	if e.ask.count() != before || len(callsOf(x, "upload_file")) != 0 {
		t.Fatal("an upload the extension cannot do was asked about or sent")
	}
}

func TestWithNoChromeWindowTabsCreateAsksThePersonToOpenOne(t *testing.T) {
	e := newEnv(t)
	x := e.connect(browsertest.Options{Version: "0.3.3"})
	x.NoWindow(true)
	res := e.run(e.a, "tabs_create", `{"url":"https://example.com/"}`)
	if !res.IsError || res.Code != "browser_no_window" || !strings.Contains(text(res), "open a Chrome window") || !strings.Contains(text(res), "never opens one itself") {
		t.Fatalf("tabs_create with no window: %+v", res)
	}
	if st, _ := e.svc.State(context.Background()); len(st.Tabs) != 0 {
		t.Fatalf("tabs: %+v", st.Tabs)
	}
	// The person opens a window: it works again, and other errors have no code.
	x.NoWindow(false)
	if res := e.run(e.a, "tabs_create", `{"url":"https://example.com/"}`); res.IsError || res.Code != "" {
		t.Fatalf("tabs_create with a window: %+v", res)
	}
	if res := e.run(e.a, "read_page", `{"tabId":12345}`); !res.IsError || res.Code != "" {
		t.Fatalf("another error: %+v", res)
	}
	// The list of tabs the extension sent after the second tabs_create may still be read (and its new tab looked up in
	// the database): the test ends only once the server let go of the extension, not while the database closes.
	x.Close()
	e.waitConnected(false)
}
