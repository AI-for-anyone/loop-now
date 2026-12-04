package browser_test

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"image/jpeg"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"syscall"
	"testing"
	"time"

	"github.com/google/uuid"

	"loop-now/internal/server/browser"
	"loop-now/internal/server/executor"
	"loop-now/internal/server/store"
	"loop-now/internal/testutil/sqlitetest"
)

// uploadPage has every kind of upload the tools meet: a plain file field, a hidden one opened by a styled button, one
// opened a second after the click, a field that takes several files, a drop area backed by a hidden field, the page's
// own picker (showOpenFilePicker), a disabled field and a button that opens nothing; and links that open a new tab, a
// tab by window.open and a popup window. Each field writes what it got into #got.
const uploadPage = `<!doctype html><html><head><title>Upload test</title>
<style>body{margin:0;background:rgb(255,0,0)} button,label,div{display:block;margin:4px}</style></head><body>
<label>Plain <input type=file id=plain></label>
<button id=styled onclick="document.getElementById('hidden').click()">Upload video</button><input type=file id=hidden style="display:none">
<button id=late onclick="setTimeout(() => document.getElementById('hidden2').click(), 1000)">Upload later</button><input type=file id=hidden2 style="display:none">
<label>Several <input type=file id=many multiple></label>
<div role=button tabindex=0 style="border:1px dashed;padding:6px" onclick="document.getElementById('dropfield').click()">Drop files here</div><input type=file id=dropfield multiple style="display:none">
<button onclick="showOpenFilePicker().then(() => {}, (e) => { document.getElementById('picker').textContent = 'picker ' + e.name })">Pick with the picker</button><p id=picker></p>
<button>Nothing here</button>
<label>Off <input type=file id=off disabled></label>
<a href="/second" target="_blank">Open in a new tab</a>
<button onclick="window.open('/third')">Open with window.open</button>
<button onclick="window.open('/fourth', 'p', 'popup,width=300,height=200')">Open a popup</button>
<label>Queue a file <input type=file id=queue></label>
<div id=host></div>
<pre id=got></pre>
<script>
for (const id of ['plain', 'hidden', 'hidden2', 'many', 'dropfield', 'queue']) document.getElementById(id).addEventListener('change', (e) => {
  document.getElementById('got').textContent += id + ': ' + [...e.target.files].map((f) => f.name + ' ' + f.size).join(', ') + '\n'
  // After adding the file to its queue, a page can clear the field so the same file can be picked again.
  if (id === 'queue') e.target.value = ''
})
// A field in a shadow root (its change event does not leave it) that empties itself too.
const shadow = document.getElementById('host').attachShadow({ mode: 'open' })
shadow.innerHTML = '<label>Shadow file <input type=file id=inside></label>'
shadow.getElementById('inside').addEventListener('change', (e) => {
  document.getElementById('got').textContent += 'shadow: ' + [...e.target.files].map((f) => f.name + ' ' + f.size).join(', ') + '\n'
  e.target.value = ''
})
</script></body></html>`

// extensionWorker returns a function that evaluates JavaScript (awaited) in the extension's service worker and returns
// its value as JSON: the test's view of Chrome's tabs and windows, which opens no tab of its own.
func extensionWorker(t *testing.T, c *chromePipe, extensionID string) func(js string) string {
	t.Helper()
	var session string
	attach := func() {
		var targets struct {
			TargetInfos []struct {
				TargetID string `json:"targetId"`
				Type     string `json:"type"`
				URL      string `json:"url"`
			} `json:"targetInfos"`
		}
		for deadline := time.Now().Add(10 * time.Second); ; time.Sleep(100 * time.Millisecond) {
			_ = json.Unmarshal(c.send(t, "Target.getTargets", map[string]any{}), &targets)
			for _, ti := range targets.TargetInfos {
				if ti.Type == "service_worker" && strings.HasPrefix(ti.URL, "chrome-extension://"+extensionID+"/") {
					var a struct {
						SessionID string `json:"sessionId"`
					}
					_ = json.Unmarshal(c.send(t, "Target.attachToTarget", map[string]any{"targetId": ti.TargetID, "flatten": true}), &a)
					session = a.SessionID
					return
				}
			}
			if time.Now().After(deadline) {
				t.Fatal("no service worker of the extension")
			}
		}
	}
	attach()
	return func(js string) string {
		t.Helper()
		var r struct {
			Result struct {
				Value string `json:"value"`
			} `json:"result"`
			ExceptionDetails json.RawMessage `json:"exceptionDetails"`
		}
		raw := c.sendTo(t, session, "Runtime.evaluate", map[string]any{"expression": "(async () => JSON.stringify(await (" + js + ")))()", "awaitPromise": true, "returnByValue": true})
		if json.Unmarshal(raw, &r) != nil || r.ExceptionDetails != nil {
			t.Fatalf("worker %s: %s", js, raw)
		}
		return r.Result.Value
	}
}

// frontApp is the app in front (the one with the keyboard), by name and process id.
func frontApp(t *testing.T) string {
	t.Helper()
	out, err := exec.Command("osascript", "-l", "JavaScript", "-e", `ObjC.import('AppKit'); const a = $.NSWorkspace.sharedWorkspace.frontmostApplication; a.localizedName.js + ' ' + a.processIdentifier`).Output()
	if err != nil {
		t.Fatalf("identifying the app with keyboard focus: %v", err)
	}
	return strings.TrimSpace(string(out))
}

// screenWindows lists the windows of a process on the screen (owner, layer, bounds), which needs no Screen Recording
// permission; a system file window would be one more.
func screenWindows(t *testing.T, pid int) []string {
	t.Helper()
	script := `ObjC.import('CoreGraphics'); function run(argv) { const list = ObjC.castRefToObject($.CGWindowListCopyWindowInfo($.kCGWindowListOptionOnScreenOnly, 0)); const out = [];
for (let i = 0; i < list.count; i++) { const w = list.objectAtIndex(i); const owner = ObjC.unwrap(w.objectForKey('kCGWindowOwnerName')); const pid = ObjC.unwrap(w.objectForKey('kCGWindowOwnerPID'));
if (String(pid) !== argv[0] && !/Open and Save|Save Panel/i.test(owner)) continue; const b = w.objectForKey('kCGWindowBounds');
out.push(owner + ' layer ' + ObjC.unwrap(w.objectForKey('kCGWindowLayer')) + ' ' + ['X', 'Y', 'Width', 'Height'].map((k) => ObjC.unwrap(b.objectForKey(k))).join(',')) } return out.sort().join('\n') }`
	out, err := exec.Command("osascript", "-l", "JavaScript", "-e", script, fmt.Sprint(pid)).Output()
	if err != nil {
		t.Fatalf("listing the windows on the screen: %v", err)
	}
	return strings.Fields(strings.ReplaceAll(strings.TrimSpace(string(out)), " ", "_"))
}

// TestRealChromeUploadsAndWhatThePersonSees runs upload_file and the clicks that open file choosers against a local page
// in a real Chrome with the built extension (LOOP_NOW_TEST_CHROME and LOOP_NOW_TEST_EXTENSION_DIR, as TestRealChrome):
// every kind of upload field gets its files, the clicks that open a chooser say to use upload_file, and the person's tab
// stays in front all along: screenshots of the Agent's tab in the background show its current page, and tabs and popups
// its page opens go behind. With LOOP_NOW_TEST_CHROME_VISIBLE=1 (macOS; a Chrome window shows at the bottom left of the
// main screen for about a minute, muted) it also compares the windows on screen before and after uploads.
func TestRealChromeUploadsAndWhatThePersonSees(t *testing.T) {
	bin, ext := os.Getenv("LOOP_NOW_TEST_CHROME"), os.Getenv("LOOP_NOW_TEST_EXTENSION_DIR")
	if bin == "" || ext == "" {
		t.Skip("set LOOP_NOW_TEST_CHROME and LOOP_NOW_TEST_EXTENSION_DIR to run it")
	}
	visible := os.Getenv("LOOP_NOW_TEST_CHROME_VISIBLE") == "1" && runtime.GOOS == "darwin"
	ctx := context.Background()
	st := sqlitetest.NewStore(t)
	dc, err := st.EnsureDefaults(ctx, "Org", "Project")
	if err != nil {
		t.Fatal(err)
	}
	a, err := st.CreateAgentWithSettings(ctx, store.ProjectScope(dc.Project.ID), "leader", "claude-code", "m", "", nil, nil, store.AgentSettings{ChromeAccess: true})
	if err != nil {
		t.Fatal(err)
	}
	ask := &asker{}
	svc := &browser.Service{Store: st, Callers: callers{a.ID: {Mode: executor.ModeSupervised, Runtime: "claude-code", Chrome: true}}, Asker: ask, CallTimeout: 30 * time.Second}
	mux := http.NewServeMux()
	mux.HandleFunc("GET "+browser.ConnectPath, func(w http.ResponseWriter, r *http.Request) { svc.ServeExtension(w, r) })
	page := func(path, body string) {
		mux.HandleFunc("GET "+path, func(w http.ResponseWriter, _ *http.Request) {
			w.Header().Set("Content-Type", "text/html")
			_, _ = w.Write([]byte(body))
		})
	}
	page("/upload", uploadPage)
	page("/mine", `<title>My mail</title><body style="background:#00f"><h1>Inbox of the person</h1></body>`)
	for _, p := range []string{"/second", "/third", "/fourth", "/alone"} {
		page(p, `<title>Page `+p+`</title><p>`+p+`</p>`)
	}
	srv := httptest.NewServer(mux)
	defer srv.Close()
	dir := t.TempDir()
	folder, err := browser.PrepareFolder(ext, filepath.Join(dir, "ext"), srv.URL, testKey)
	if err != nil {
		t.Fatal(err)
	}
	svc.Key, svc.Folder, svc.Bundled = folder.Key, folder.Path, folder.Version
	files := filepath.Join(dir, "files")
	if err := os.MkdirAll(files, 0o700); err != nil {
		t.Fatal(err)
	}
	clip, cover := file(t, files, "clip.mp4", 2048), file(t, files, "cover.jpg", 512)

	var c *chromePipe
	if visible {
		c = startChrome(t, bin, filepath.Join(dir, "profile"), "--window-position=0,700", "--window-size=900,440")
	} else {
		c = startChrome(t, bin, filepath.Join(dir, "profile"))
	}
	var loaded struct {
		ID string `json:"id"`
	}
	if r := c.send(t, "Extensions.loadUnpacked", map[string]any{"path": folder.Path}); json.Unmarshal(r, &loaded) != nil || loaded.ID == "" {
		t.Fatalf("loadUnpacked: %s", r)
	}
	for deadline := time.Now().Add(20 * time.Second); ; time.Sleep(100 * time.Millisecond) {
		if s, _ := svc.State(ctx); s.Extension.Connected {
			break
		}
		if time.Now().After(deadline) {
			t.Fatal("the extension never connected")
		}
	}
	worker := extensionWorker(t, c, loaded.ID)
	// The person's tab, in front of the window: it must stay there whatever the Agent does.
	var mineTarget struct {
		TargetID string `json:"targetId"`
	}
	_ = json.Unmarshal(c.send(t, "Target.createTarget", map[string]any{"url": srv.URL + "/mine"}), &mineTarget)
	c.send(t, "Target.activateTarget", map[string]any{"targetId": mineTarget.TargetID})
	var mine int
	for deadline := time.Now().Add(10 * time.Second); mine == 0; time.Sleep(100 * time.Millisecond) {
		_ = json.Unmarshal([]byte(worker(`chrome.tabs.query({active: true}).then((t) => t.find((x) => (x.url || x.pendingUrl || '').endsWith('/mine') && x.status === 'complete')?.id ?? 0)`)), &mine)
		if mine == 0 && time.Now().After(deadline) {
			t.Fatal("the person's tab is not in front")
		}
	}
	worker(`(self.__shown = [], chrome.tabs.onActivated.addListener((i) => self.__shown.push([i.tabId, performance.now()])), 1)`)
	front := func() int {
		t.Helper()
		var id int
		_ = json.Unmarshal([]byte(worker(`chrome.tabs.query({active: true}).then((t) => t.find((x) => x.url.startsWith('`+srv.URL+`/mine'))?.id ?? -1)`)), &id)
		return id
	}
	// shown is the tabs that came to the front since the last look, with how long each stayed there (ms).
	shown := func() string {
		t.Helper()
		var s string
		_ = json.Unmarshal([]byte(worker(`(() => { const s = self.__shown; self.__shown = []; return s.map(([id, at], i) => id + (s[i + 1] ? ' for ' + Math.round(s[i + 1][1] - at) + ' ms' : '')).join('; ') })()`)), &s)
		return s
	}
	who := browser.Who{Instance: a.ID, Agent: a.ID}
	run := func(tool string, input any) (string, bool, []string) {
		t.Helper()
		b, _ := json.Marshal(input)
		res, err := svc.Run(ctx, who, tool, b)
		if err != nil {
			t.Fatalf("%s: %v", tool, err)
		}
		var texts, images []string
		for _, part := range res.Content {
			if part.Type == "image" {
				images = append(images, part.Data)
			} else {
				texts = append(texts, part.Text)
			}
		}
		return strings.Join(texts, "\n"), res.IsError, images
	}
	stillMine := func(after string) {
		t.Helper()
		if f := front(); f != mine {
			t.Fatalf("after %s the person's tab is not in front (front %d, theirs %d)", after, f, mine)
		}
	}
	var windows []string
	if visible {
		windows = screenWindows(t, c.cmd.Process.Pid)
	}
	noNewWindow := func(after string) {
		t.Helper()
		if !visible {
			return
		}
		if now := screenWindows(t, c.cmd.Process.Pid); strings.Join(now, " ") != strings.Join(windows, " ") {
			t.Fatalf("after %s the windows on the screen changed:\nbefore %v\nafter  %v", after, windows, now)
		}
	}

	out, isErr, _ := run("tabs_create", map[string]any{"url": srv.URL + "/upload"})
	var tab int
	if _, err := fmt.Sscanf(out, "Opened tab %d:", &tab); isErr || err != nil {
		t.Fatalf("tabs_create: %s", out)
	}
	stillMine("tabs_create")
	tree, _, _ := run("read_page", map[string]any{"tabId": tab})
	ref := func(prefix string) string {
		t.Helper()
		for _, line := range strings.Split(tree, "\n") {
			if strings.Contains(line, prefix) {
				if i := strings.Index(line, "[ref="); i >= 0 {
					return line[i+5 : i+5+strings.Index(line[i+5:], "]")]
				}
			}
		}
		t.Fatalf("no %q in\n%s", prefix, tree)
		return ""
	}
	if !strings.Contains(tree, `button "Plain" [ref=`) || !strings.Contains(tree, "file-field") || !strings.Contains(tree, "file-field(several files)") {
		t.Fatalf("read_page does not show the file fields:\n%s", tree)
	}
	got := func() string {
		t.Helper()
		text, _, _ := run("get_page_text", map[string]any{"tabId": tab})
		return text
	}

	// A click that opens a file chooser opens no window and says to use upload_file, with the field's ref.
	for _, b := range []string{`button "Upload video"`, `button "Upload later"`, `button "Drop files here"`} {
		out, isErr, _ := run("click", map[string]any{"tabId": tab, "ref": ref(b)})
		if isErr || !strings.Contains(out, "asked for a file") || !strings.Contains(out, "no system window opened") || !strings.Contains(out, "upload_file with tabId "+fmt.Sprint(tab)+", ref e") {
			t.Fatalf("click %s: %s", b, out)
		}
		noNewWindow("click " + b)
		stillMine("click " + b)
	}
	out, _, _ = run("click", map[string]any{"tabId": tab, "ref": ref(`button "Pick with the picker"`)})
	if !strings.Contains(out, "own picker") || !strings.Contains(got(), "picker AbortError") {
		t.Fatalf("the page's own picker: %s", out)
	}
	noNewWindow("showOpenFilePicker")

	// upload_file fills each kind of field; the page sees the names and sizes.
	before := ask.count()
	for _, c := range []struct {
		ref   string
		paths []string
		want  string
	}{
		{ref(`button "Plain"`), []string{clip}, "plain: clip.mp4 2048"},
		{ref(`button "Upload video"`), []string{cover}, "hidden: cover.jpg 512"},
		{ref(`button "Upload later"`), []string{clip}, "hidden2: clip.mp4 2048"},
		{ref(`button "Several"`), []string{clip, cover}, "many: clip.mp4 2048, cover.jpg 512"},
		{ref(`button "Drop files here"`), []string{cover, clip}, "dropfield: cover.jpg 512, clip.mp4 2048"},
	} {
		out, isErr, _ := run("upload_file", map[string]any{"tabId": tab, "ref": c.ref, "paths": c.paths})
		if isErr || !strings.Contains(out, "Put "+fmt.Sprint(len(c.paths))+" file(s)") {
			t.Fatalf("upload_file %s: %s", c.ref, out)
		}
		if g := got(); !strings.Contains(g, c.want) {
			t.Fatalf("upload_file %s: the page got\n%s", c.ref, g)
		}
		noNewWindow("upload_file " + c.ref)
		stillMine("upload_file " + c.ref)
	}
	if q := ask.last(); ask.count() != before+5 || q.Browser.Action != "upload" || q.Browser.Target != "cover.jpg (512 bytes), clip.mp4 (2.0 KB)" || q.Browser.Site != strings.TrimPrefix(srv.URL, "http://") {
		t.Fatalf("asked %d times, last %+v %+v", ask.count()-before, q, q.Browser)
	}
	for _, c := range []struct {
		ref   string
		paths []string
		want  string
	}{
		{ref(`button "Plain"`), []string{clip, cover}, "takes one file"},
		{ref(`button "Nothing here"`), []string{clip}, "takes no file"},
		{ref(`button "Pick with the picker"`), []string{clip}, "own file picker"},
		{ref(`button "Off"`), []string{clip}, "disabled"},
		{ref(`button "Plain"`), []string{filepath.Join(files, "gone.mp4")}, "There is no file"},
	} {
		if out, isErr, _ := run("upload_file", map[string]any{"tabId": tab, "ref": c.ref, "paths": c.paths}); !isErr || !strings.Contains(out, c.want) {
			t.Fatalf("upload_file %s %v: %s, want %q", c.ref, c.paths, out, c.want)
		}
	}
	noNewWindow("the uploads that fail")

	out, isErr, _ = run("upload_file", map[string]any{"tabId": tab, "ref": ref(`button "Queue a file"`), "paths": []string{clip}})
	if !strings.Contains(got(), "queue: clip.mp4 2048") {
		t.Fatal("the page did not queue clip.mp4 (2048 bytes)")
	}
	if isErr || !strings.Contains(out, "Put 1 file(s)") || !strings.Contains(out, "clip.mp4 (2048 bytes)") || !strings.Contains(out, "emptied the field") {
		t.Errorf("the page queued clip.mp4 (2048 bytes), but upload_file reported: %s", out)
	}

	out, isErr, _ = run("upload_file", map[string]any{"tabId": tab, "ref": ref(`button "Shadow file"`), "paths": []string{cover}})
	if g := got(); !strings.Contains(g, "shadow: cover.jpg 512") {
		t.Fatalf("the field in a shadow root got:\n%s", g)
	}
	if isErr || !strings.Contains(out, "Put 1 file(s)") || !strings.Contains(out, "cover.jpg (512 bytes)") || !strings.Contains(out, "emptied the field") {
		t.Errorf("the field in a shadow root got cover.jpg, but upload_file reported: %s", out)
	}

	// Five screenshots of the Agent's tab behind the person's: each its page as it is then, the person's tab in front.
	var agentTarget string
	var targets struct {
		TargetInfos []struct {
			TargetID string `json:"targetId"`
			URL      string `json:"url"`
		} `json:"targetInfos"`
	}
	_ = json.Unmarshal(c.send(t, "Target.getTargets", map[string]any{}), &targets)
	for _, ti := range targets.TargetInfos {
		if ti.URL == srv.URL+"/upload" {
			agentTarget = ti.TargetID
		}
	}
	var pageSession struct {
		SessionID string `json:"sessionId"`
	}
	_ = json.Unmarshal(c.send(t, "Target.attachToTarget", map[string]any{"targetId": agentTarget, "flatten": true}), &pageSession)
	shown()
	for i, color := range [][3]int{{255, 0, 0}, {0, 200, 0}, {0, 0, 0}, {255, 255, 0}, {255, 255, 255}} {
		c.sendTo(t, pageSession.SessionID, "Runtime.evaluate", map[string]any{"expression": fmt.Sprintf("document.body.style.background = 'rgb(%d,%d,%d)'", color[0], color[1], color[2])})
		out, isErr, images := run("screenshot", map[string]any{"tabId": tab})
		if isErr || len(images) != 1 {
			t.Fatalf("screenshot %d: %s", i, out)
		}
		b, _ := base64.StdEncoding.DecodeString(images[0])
		img, err := jpeg.Decode(bytes.NewReader(b))
		if err != nil {
			t.Fatal(err)
		}
		bounds := img.Bounds()
		// Away from the edges, where a visible window has scroll bars.
		r, g, bl, _ := img.At(bounds.Max.X-60, bounds.Max.Y-30).RGBA()
		px := [3]int{int(r >> 8), int(g >> 8), int(bl >> 8)}
		for k := range px {
			if d := px[k] - color[k]; d > 24 || d < -24 {
				t.Fatalf("screenshot %d shows %v near its corner, the page is %v (%dx%d)", i, px, color, bounds.Dx(), bounds.Dy())
			}
		}
		stillMine(fmt.Sprintf("screenshot %d", i))
	}
	if s := shown(); s != "" {
		t.Fatalf("the screenshots brought tabs to the front: %s", s)
	}
	noNewWindow("the screenshots")

	// Tabs its page opens are the Agent's and go behind the person's tab; a popup window is minimized.
	for _, c := range []struct{ link, path string }{
		{`link "Open in a new tab"`, "/second"},
		{`button "Open with window.open"`, "/third"},
		{`button "Open a popup"`, "/fourth"},
	} {
		if out, isErr, _ := run("click", map[string]any{"tabId": tab, "ref": ref(c.link)}); isErr {
			t.Fatalf("click %s: %s", c.link, out)
		}
		for deadline := time.Now().Add(10 * time.Second); ; time.Sleep(200 * time.Millisecond) {
			if list, _, _ := run("tabs_list", map[string]any{}); strings.Contains(list, c.path) {
				break
			}
			if time.Now().After(deadline) {
				list, _, _ := run("tabs_list", map[string]any{})
				t.Fatalf("the tab %s opened is not the Agent's:\n%s", c.path, list)
			}
		}
		time.Sleep(300 * time.Millisecond)
		stillMine("click " + c.link)
		t.Logf("%s: tabs that came to the front meanwhile: %s", c.path, shown())
	}
	// The popup's tab joined the group in the person's window (Chrome closed the popup), behind their tab.
	time.Sleep(2 * time.Second)
	popup := worker(`chrome.tabs.query({url: '` + srv.URL + `/fourth'}).then(([t]) => chrome.windows.get(t.windowId).then((w) => [w.type, w.state, t.active, t.groupId !== -1].join(' ')))`)
	if popup != `"normal normal false true"` {
		t.Fatalf("the popup's tab (window type, state, in front, grouped): %s", popup)
	}
	stillMine("the popup")

}

// TestRealChromeWithNoWindow checks, in a real Chrome with no window at all (started with --no-startup-window), that
// tabs_create opens nothing and answers browser_no_window, asking for a window; that nothing comes on the screen and the
// app in front stays; and that once the person opens a window, tabs_create works in it without changing its front tab
// (LOOP_NOW_TEST_CHROME and LOOP_NOW_TEST_EXTENSION_DIR as TestRealChrome; with LOOP_NOW_TEST_CHROME_VISIBLE=1 on macOS
// a Chrome with a screen, whose windows the test lists all along: only the window the test opens as the person shows).
func TestRealChromeWithNoWindow(t *testing.T) { noWindow(t, false) }

// TestRealChromeAfterItsLastWindowCloses is TestRealChromeWithNoWindow for a Chrome started as usual, with a window
// (visible: a small one at the bottom left of the main screen, for a few seconds), whose windows all close first.
func TestRealChromeAfterItsLastWindowCloses(t *testing.T) { noWindow(t, true) }

func noWindow(t *testing.T, startWithWindow bool) {
	bin, ext := os.Getenv("LOOP_NOW_TEST_CHROME"), os.Getenv("LOOP_NOW_TEST_EXTENSION_DIR")
	if bin == "" || ext == "" {
		t.Skip("set LOOP_NOW_TEST_CHROME and LOOP_NOW_TEST_EXTENSION_DIR to run it")
	}
	visible := os.Getenv("LOOP_NOW_TEST_CHROME_VISIBLE") == "1" && runtime.GOOS == "darwin"
	ctx := context.Background()
	st := sqlitetest.NewStore(t)
	dc, err := st.EnsureDefaults(ctx, "Org", "Project")
	if err != nil {
		t.Fatal(err)
	}
	a, err := st.CreateAgentWithSettings(ctx, store.ProjectScope(dc.Project.ID), "leader", "claude-code", "m", "", nil, nil, store.AgentSettings{ChromeAccess: true})
	if err != nil {
		t.Fatal(err)
	}
	svc := &browser.Service{Store: st, Callers: callers{a.ID: {Mode: executor.ModeFull, Runtime: "claude-code", Chrome: true}}, Asker: &asker{}, CallTimeout: 30 * time.Second}
	mux := http.NewServeMux()
	mux.HandleFunc("GET "+browser.ConnectPath, func(w http.ResponseWriter, r *http.Request) { svc.ServeExtension(w, r) })
	for _, p := range []string{"/alone", "/mine"} {
		mux.HandleFunc("GET "+p, func(w http.ResponseWriter, _ *http.Request) {
			w.Header().Set("Content-Type", "text/html")
			_, _ = w.Write([]byte(`<title>Page ` + p + `</title><p>` + p + `</p>`))
		})
	}
	srv := httptest.NewServer(mux)
	defer srv.Close()
	dir := t.TempDir()
	folder, err := browser.PrepareFolder(ext, filepath.Join(dir, "ext"), srv.URL, testKey)
	if err != nil {
		t.Fatal(err)
	}
	svc.Key, svc.Folder, svc.Bundled = folder.Key, folder.Path, folder.Version
	extra := []string{"--no-startup-window"}
	if startWithWindow {
		extra = []string{"--window-position=0,860", "--window-size=420,260"}
	}
	if !visible {
		extra = append(extra, "--headless=new")
	}
	c := startChrome(t, bin, filepath.Join(dir, "profile"), extra...)
	var loaded struct {
		ID string `json:"id"`
	}
	if r := c.send(t, "Extensions.loadUnpacked", map[string]any{"path": folder.Path}); json.Unmarshal(r, &loaded) != nil || loaded.ID == "" {
		t.Fatalf("loadUnpacked: %s", r)
	}
	connected := func() bool { s, _ := svc.State(ctx); return s.Extension.Connected }
	for deadline := time.Now().Add(20 * time.Second); !connected(); time.Sleep(100 * time.Millisecond) {
		if time.Now().After(deadline) {
			t.Fatal("the extension never connected")
		}
	}
	worker := extensionWorker(t, c, loaded.ID)
	if startWithWindow {
		worker(`chrome.windows.getAll().then((ws) => Promise.all(ws.map((w) => chrome.windows.remove(w.id))))`)
		for i := 0; i < 3; i++ {
			time.Sleep(time.Second)
			alive := c.cmd.ProcessState == nil && c.cmd.Process.Signal(syscall.Signal(0)) == nil
			t.Logf("%d s after its windows closed: Chrome running %v, extension connected %v", i+1, alive, connected())
		}
		worker = extensionWorker(t, c, loaded.ID)
	}
	if n := worker(`chrome.windows.getAll().then((ws) => ws.length)`); n != "0" {
		t.Fatalf("Chrome has %s windows, want none", n)
	}
	run := func(tool string, input any) (string, bool, []string) { return runAs(t, svc, a.ID, tool, input) }

	// No window: tabs_create opens none, says so with its code, and nothing comes on the screen or takes the keyboard.
	worker(`(self.__createdWindows = [], chrome.windows.onCreated.addListener((w) => self.__createdWindows.push(w.id)), true)`)
	front := ""
	if visible {
		front = frontApp(t)
	}
	b, _ := json.Marshal(map[string]any{"url": srv.URL + "/alone"})
	res, err := svc.Run(ctx, browser.Who{Instance: a.ID, Agent: a.ID}, "tabs_create", b)
	if err != nil || !res.IsError || res.Code != "browser_no_window" || !strings.Contains(res.Content[0].Text, "open a Chrome window") {
		t.Fatalf("tabs_create with no window: %+v %v", res, err)
	}
	time.Sleep(time.Second)
	if created := worker(`self.__createdWindows`); created != "[]" {
		t.Fatalf("tabs_create created windows while Chrome had none: %s", created)
	}
	if n := worker(`chrome.windows.getAll().then((ws) => ws.length)`); n != "0" {
		t.Fatalf("Chrome has %s windows after tabs_create, want none", n)
	}
	if visible {
		if now := screenWindows(t, c.cmd.Process.Pid); len(now) != 0 {
			t.Fatalf("Chrome shows on the screen: %v", now)
		}
		if f := frontApp(t); f != front {
			t.Fatalf("the app in front changed from %s to %s", front, f)
		}
		t.Logf("nothing came on the screen; the app in front stayed %s", front)
	}

	// The person opens a window: tabs_create works in it, behind the tab they see.
	c.send(t, "Target.createTarget", map[string]any{"url": srv.URL + "/mine", "newWindow": true})
	var mine int
	for deadline := time.Now().Add(10 * time.Second); mine == 0; time.Sleep(100 * time.Millisecond) {
		_ = json.Unmarshal([]byte(worker(`chrome.tabs.query({active: true}).then((t) => t.find((x) => (x.url || x.pendingUrl || '').endsWith('/mine') && x.status === 'complete')?.id ?? 0)`)), &mine)
		if mine == 0 && time.Now().After(deadline) {
			t.Fatal("the person's window did not open")
		}
	}
	if out, isErr, _ := run("tabs_create", map[string]any{"url": srv.URL + "/alone"}); isErr {
		t.Fatalf("tabs_create in the person's window: %s", out)
	}
	var shown int
	_ = json.Unmarshal([]byte(worker(`chrome.tabs.query({url: '`+srv.URL+`/mine'}).then(([t]) => chrome.tabs.query({active: true, windowId: t.windowId})).then(([a]) => a.id)`)), &shown)
	if shown != mine {
		t.Fatalf("the person's window shows tab %d, theirs is %d", shown, mine)
	}
	if out, _, images := run("screenshot", map[string]any{"tabId": tabOf(t, run, "/alone")}); len(images) != 1 {
		t.Fatalf("a screenshot of the Agent's tab: %s", out)
	}
}

// runAs runs a browser tool for an Agent and returns its text, whether it is an error, and its images.
func runAs(t *testing.T, svc *browser.Service, agent uuid.UUID, tool string, input any) (string, bool, []string) {
	t.Helper()
	b, _ := json.Marshal(input)
	res, err := svc.Run(context.Background(), browser.Who{Instance: agent, Agent: agent}, tool, b)
	if err != nil {
		t.Fatalf("%s: %v", tool, err)
	}
	var texts, images []string
	for _, part := range res.Content {
		if part.Type == "image" {
			images = append(images, part.Data)
		} else {
			texts = append(texts, part.Text)
		}
	}
	return strings.Join(texts, "\n"), res.IsError, images
}

// tabOf is the id of the Agent's tab on path.
func tabOf(t *testing.T, run func(string, any) (string, bool, []string), path string) int {
	t.Helper()
	list, _, _ := run("tabs_list", map[string]any{})
	for _, line := range strings.Split(list, "\n") {
		var id int
		if strings.Contains(line, path) {
			if _, err := fmt.Sscanf(strings.TrimSpace(line), "- tabId %d:", &id); err == nil {
				return id
			}
		}
	}
	t.Fatalf("no tab on %s:\n%s", path, list)
	return 0
}
