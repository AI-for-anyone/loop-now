package browser_test

import (
	"bufio"
	"context"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/google/uuid"

	"loop-now/internal/server/apitypes"
	"loop-now/internal/server/apperr"
	"loop-now/internal/server/browser"
	"loop-now/internal/server/executor"
	"loop-now/internal/server/store"
	"loop-now/internal/testutil/sqlitetest"
)

// The page the end-to-end test acts on: a form whose button writes what was typed, a key handler, a link that opens a
// new tab, and enough height to scroll.
const testPage = `<!doctype html><html><head><title>Test form</title></head><body>
<h1>Hello browser</h1>
<label for="name">Your name</label> <input id="name" placeholder="Name">
<button id="go" onclick="document.getElementById('out').textContent = 'Clicked: ' + document.getElementById('name').value">Say hello</button>
<p id="out">Nothing yet</p>
<p id="keys">No key</p>
<a href="/second" target="_blank">Open second</a>
<div style="height: 3000px"></div>
<p>Bottom of the page</p>
<script>document.addEventListener('keydown', e => { if (e.key === 'Enter') document.getElementById('keys').textContent = 'Enter pressed' })</script>
</body></html>`

// chromePipe is Chrome on its own profile, driven over --remote-debugging-pipe (to load the unpacked extension).
type chromePipe struct {
	cmd     *exec.Cmd
	in      *os.File
	mu      sync.Mutex
	next    int
	waiting map[int]chan json.RawMessage
}

func startChrome(t *testing.T, bin, profile string, extra ...string) *chromePipe {
	t.Helper()
	inR, inW, err := os.Pipe()
	if err != nil {
		t.Fatal(err)
	}
	outR, outW, err := os.Pipe()
	if err != nil {
		t.Fatal(err)
	}
	// --use-mock-keychain and --password-store=basic: a test's Chrome never reaches the macOS keychain (it would ask
	// the person about a keychain it cannot find); --mute-audio: it makes no sound.
	args := []string{"--remote-debugging-pipe", "--enable-unsafe-extension-debugging", "--user-data-dir=" + profile,
		"--no-first-run", "--no-default-browser-check", "--mute-audio", "--use-mock-keychain", "--password-store=basic", "--window-size=1200,900"}
	if len(extra) == 0 {
		extra = []string{"--headless=new"}
	}
	args = append(args, extra...)
	if !slices.Contains(extra, "--no-startup-window") {
		args = append(args, "about:blank")
	}
	cmd := exec.Command(bin, args...)
	cmd.ExtraFiles = []*os.File{inR, outW}
	if err := cmd.Start(); err != nil {
		t.Fatal(err)
	}
	inR.Close()
	outW.Close()
	c := &chromePipe{cmd: cmd, in: inW, waiting: map[int]chan json.RawMessage{}}
	go func() {
		r := bufio.NewReader(outR)
		for {
			b, err := r.ReadBytes(0)
			if err != nil {
				return
			}
			var m struct {
				ID     int             `json:"id"`
				Result json.RawMessage `json:"result"`
				Error  json.RawMessage `json:"error"`
			}
			if json.Unmarshal(b[:len(b)-1], &m) != nil || m.ID == 0 {
				continue
			}
			c.mu.Lock()
			ch := c.waiting[m.ID]
			c.mu.Unlock()
			if ch != nil {
				if m.Error != nil {
					ch <- m.Error
				} else {
					ch <- m.Result
				}
			}
		}
	}()
	t.Cleanup(func() {
		_ = cmd.Process.Kill()
		_ = cmd.Wait()
	})
	return c
}

func (c *chromePipe) send(t *testing.T, method string, params any) json.RawMessage {
	t.Helper()
	return c.sendTo(t, "", method, params)
}

// sendTo sends a command to an attached target's session (flat mode), or to the browser when session is empty.
func (c *chromePipe) sendTo(t *testing.T, session, method string, params any) json.RawMessage {
	t.Helper()
	c.mu.Lock()
	c.next++
	id := c.next
	ch := make(chan json.RawMessage, 1)
	c.waiting[id] = ch
	c.mu.Unlock()
	m := map[string]any{"id": id, "method": method, "params": params}
	if session != "" {
		m["sessionId"] = session
	}
	b, _ := json.Marshal(m)
	if _, err := c.in.Write(append(b, 0)); err != nil {
		t.Fatal(err)
	}
	select {
	case r := <-ch:
		return r
	case <-time.After(30 * time.Second):
		t.Fatalf("Chrome did not answer %s", method)
		return nil
	}
}

// openPopup opens the extension's popup page in a tab of its own and returns a function that evaluates a JavaScript
// expression there (awaited) and returns its value as JSON, as the popup drives the extension.
func openPopup(t *testing.T, c *chromePipe, extensionID string) func(js string) string {
	t.Helper()
	var popupTarget struct {
		TargetID string `json:"targetId"`
	}
	_ = json.Unmarshal(c.send(t, "Target.createTarget", map[string]any{"url": "chrome-extension://" + extensionID + "/popup.html"}), &popupTarget)
	var attached struct {
		SessionID string `json:"sessionId"`
	}
	_ = json.Unmarshal(c.send(t, "Target.attachToTarget", map[string]any{"targetId": popupTarget.TargetID, "flatten": true}), &attached)
	popup := func(js string) string {
		t.Helper()
		var r struct {
			Result struct {
				Value string `json:"value"`
			} `json:"result"`
			ExceptionDetails json.RawMessage `json:"exceptionDetails"`
		}
		raw := c.sendTo(t, attached.SessionID, "Runtime.evaluate", map[string]any{"expression": "(async () => JSON.stringify(await (" + js + ")))()", "awaitPromise": true, "returnByValue": true})
		if json.Unmarshal(raw, &r) != nil || r.ExceptionDetails != nil {
			t.Fatalf("popup %s: %s", js, raw)
		}
		return r.Result.Value
	}
	for deadline := time.Now().Add(10 * time.Second); popup(`Promise.resolve(location.protocol + typeof globalThis.chrome?.tabs)`) != `"chrome-extension:object"`; time.Sleep(100 * time.Millisecond) {
		if time.Now().After(deadline) {
			t.Fatal("the popup page never loaded")
		}
	}
	return popup
}

// TestRealChrome loads the built extension (LOOP_NOW_TEST_EXTENSION_DIR, extension/dist) into a headless Chrome
// (LOOP_NOW_TEST_CHROME) on a profile of its own and runs every browser tool against a local page. It is skipped
// unless both are set.
func TestRealChrome(t *testing.T) {
	bin, ext := os.Getenv("LOOP_NOW_TEST_CHROME"), os.Getenv("LOOP_NOW_TEST_EXTENSION_DIR")
	if bin == "" || ext == "" {
		t.Skip("set LOOP_NOW_TEST_CHROME and LOOP_NOW_TEST_EXTENSION_DIR to run it")
	}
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
	other := uuid.New()
	ask := &asker{}
	svc := &browser.Service{Store: st, Callers: callers{a.ID: {Mode: executor.ModeSupervised, Runtime: "claude-code", Chrome: true}, other: {Mode: executor.ModeFull, Chrome: true}},
		Asker: ask, CallTimeout: 30 * time.Second}
	mux := http.NewServeMux()
	mux.HandleFunc("GET "+browser.ConnectPath, func(w http.ResponseWriter, r *http.Request) { svc.ServeExtension(w, r) })
	mux.HandleFunc("GET /page", func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "text/html")
		_, _ = w.Write([]byte(testPage))
	})
	mux.HandleFunc("GET /second", func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "text/html")
		_, _ = w.Write([]byte(`<title>Second</title><p>The second page</p>`))
	})
	mux.HandleFunc("GET /mine", func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "text/html")
		_, _ = w.Write([]byte(`<title>My mail</title><h1>Inbox of the person</h1>`))
	})
	srv := httptest.NewServer(mux)
	defer srv.Close()
	dir := t.TempDir()
	folder, err := browser.PrepareFolder(ext, filepath.Join(dir, "ext"), srv.URL, testKey)
	if err != nil || folder.Path == "" {
		t.Fatalf("folder: %+v %v", folder, err)
	}
	svc.Key, svc.Folder, svc.Bundled = folder.Key, folder.Path, folder.Version

	c := startChrome(t, bin, filepath.Join(dir, "profile"))
	var loaded struct {
		ID string `json:"id"`
	}
	if r := c.send(t, "Extensions.loadUnpacked", map[string]any{"path": folder.Path}); json.Unmarshal(r, &loaded) != nil || loaded.ID == "" {
		t.Fatalf("loadUnpacked: %s", r)
	}
	deadline := time.Now().Add(20 * time.Second)
	for {
		s, _ := svc.State(ctx)
		if s.Extension.Connected {
			if *s.Extension.Version != folder.Version || s.Extension.Chrome == nil {
				t.Fatalf("extension: %+v", s.Extension)
			}
			break
		}
		if time.Now().After(deadline) {
			t.Fatal("the extension never connected")
		}
		time.Sleep(100 * time.Millisecond)
	}
	// A tab of the person's and the popup page in a tab of its own (driven below as the popup drives the extension),
	// opened before any Agent tab so that neither has an Agent tab as its opener.
	c.send(t, "Target.createTarget", map[string]any{"url": srv.URL + "/mine"})
	popup := openPopup(t, c, loaded.ID)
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
	out, isErr, _ := run("tabs_create", map[string]any{"url": srv.URL + "/page"})
	if isErr || !strings.Contains(out, "Test form") {
		t.Fatalf("tabs_create: %s", out)
	}
	if ask.count() != 1 || ask.last().Browser.Action != "open" {
		t.Fatalf("opening was not asked: %d", ask.count())
	}
	var tab int
	if _, err := fmt.Sscanf(out, "Opened tab %d:", &tab); err != nil {
		t.Fatalf("%q: %v", out, err)
	}
	tree, _, _ := run("read_page", map[string]any{"tabId": tab})
	ref := func(prefix string) string {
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
	if !strings.Contains(tree, `heading "Hello browser"`) || !strings.Contains(tree, `textbox "Your name"`) || !strings.Contains(tree, `link "Open second"`) {
		t.Fatalf("read_page:\n%s", tree)
	}
	field, button := ref(`textbox "Your name"`), ref(`button "Say hello"`)
	if found, _, _ := run("find", map[string]any{"tabId": tab, "text": "say hello"}); !strings.Contains(found, "[ref="+button+"]") {
		t.Fatalf("find: %s", found)
	}
	before := ask.count()
	if out, isErr, _ := run("type", map[string]any{"tabId": tab, "ref": field, "text": "Ada"}); isErr {
		t.Fatalf("type: %s", out)
	}
	if out, isErr, _ := run("click", map[string]any{"tabId": tab, "ref": button}); isErr {
		t.Fatalf("click: %s", out)
	}
	if q := ask.last(); ask.count() != before+2 || q.Browser.Target != "Say hello" || q.Browser.Site != strings.TrimPrefix(srv.URL, "http://") || q.Browser.PageTitle != "Test form" {
		t.Fatalf("asked %d, last %+v %+v", ask.count()-before, q, q.Browser)
	}
	if text, _, _ := run("get_page_text", map[string]any{"tabId": tab}); !strings.Contains(text, "Clicked: Ada") {
		t.Fatalf("after the click:\n%s", text)
	}
	if out, isErr, _ := run("press_key", map[string]any{"tabId": tab, "key": "Enter"}); isErr {
		t.Fatalf("press_key: %s", out)
	}
	if out, _, _ := run("wait", map[string]any{"tabId": tab, "text": "Enter pressed", "seconds": 5}); !strings.Contains(out, "is on the page") {
		t.Fatalf("wait: %s", out)
	}
	if out, isErr, _ := run("scroll", map[string]any{"tabId": tab, "direction": "down", "amount": 1000}); isErr || !strings.Contains(out, "scrolled to 0,1000") {
		t.Fatalf("scroll: %s", out)
	}
	out, isErr, images := run("screenshot", map[string]any{"tabId": tab})
	if isErr || len(images) != 1 {
		t.Fatalf("screenshot: %s", out)
	}
	if b, err := base64.StdEncoding.DecodeString(images[0]); err != nil || len(b) < 1000 || b[0] != 0xFF || b[1] != 0xD8 {
		t.Fatalf("screenshot is not a JPEG: %d bytes %v", len(b), err)
	}
	// Another instance cannot use the tab, and the extension refuses it too.
	res, err := svc.Run(ctx, browser.Who{Instance: other, Agent: other}, "read_page", json.RawMessage(fmt.Sprintf(`{"tabId":%d}`, tab)))
	if err != nil || !res.IsError {
		t.Fatalf("another instance: %+v %v", res, err)
	}
	// A link that opens a new tab: the new tab is the Agent's.
	if out, isErr, _ := run("scroll", map[string]any{"tabId": tab, "direction": "up", "amount": 5000}); isErr {
		t.Fatalf("scroll up: %s", out)
	}
	if out, isErr, _ := run("click", map[string]any{"tabId": tab, "ref": ref(`link "Open second"`)}); isErr {
		t.Fatalf("click link: %s", out)
	}
	deadline = time.Now().Add(10 * time.Second)
	for {
		list, _, _ := run("tabs_list", map[string]any{})
		if strings.Contains(list, "/second") {
			break
		}
		if time.Now().After(deadline) {
			t.Fatalf("the opened tab is not the Agent's:\n%s", list)
		}
		time.Sleep(200 * time.Millisecond)
	}
	if out, isErr, _ := run("tabs_close", map[string]any{"tabId": tab}); isErr {
		t.Fatalf("tabs_close: %s", out)
	}

	// The person hands their tab to the Agent from the popup, and takes it back.
	var mine int
	for deadline := time.Now().Add(10 * time.Second); ; time.Sleep(100 * time.Millisecond) {
		_ = json.Unmarshal([]byte(popup(`chrome.tabs.query({url: '`+srv.URL+`/mine'}).then(t => t[0]?.status === 'complete' ? t[0].id : 0)`)), &mine)
		if mine != 0 {
			break
		}
		if time.Now().After(deadline) {
			t.Fatal("the person's tab never loaded")
		}
	}
	if agents := popup(`chrome.runtime.sendMessage({type: 'agents'}).then(s => s.agents)`); !strings.Contains(agents, `"name":"leader"`) || !strings.Contains(agents, a.ID.String()) {
		t.Fatalf("agents: %s", agents)
	}
	// handed is 1 when the server has the tab as handed over, 0 when it does not have it, -1 otherwise.
	handed := func(id int) int {
		s, _ := svc.State(ctx)
		for _, tab := range s.Tabs {
			if tab.TabID == id && tab.HandedOver {
				return 1
			} else if tab.TabID == id {
				return -1
			}
		}
		return 0
	}
	hand := func() {
		t.Helper()
		if r := popup(fmt.Sprintf(`chrome.runtime.sendMessage({type: 'hand-over', tabId: %d, agentId: '%s'})`, mine, a.ID)); strings.Contains(r, `"error"`) || !strings.Contains(r, `"handed":true`) {
			t.Fatalf("hand over: %s", r)
		}
		waitFor(t, func() bool { return handed(mine) == 1 })
	}
	group := func() string {
		t.Helper()
		return popup(fmt.Sprintf(`chrome.tabs.get(%d).then(t => t.groupId === -1 ? 'none' : 'grouped')`, mine))
	}
	hand()
	if g := group(); g != `"grouped"` {
		t.Fatalf("the handed tab is not in the group: %s", g)
	}
	if out, isErr, _ := run("get_page_text", map[string]any{"tabId": mine}); isErr || !strings.Contains(out, "Inbox of the person") {
		t.Fatalf("the Agent reads the handed tab: %s", out)
	}
	if err := svc.TakeBack(ctx, mine); err != nil {
		t.Fatal(err)
	}
	if g := group(); g != `"none"` {
		t.Fatalf("taken back, still grouped: %s", g)
	}
	if out, isErr, _ := run("get_page_text", map[string]any{"tabId": mine}); !isErr {
		t.Fatalf("the Agent still reads a tab taken back: %s", out)
	}
	hand()
	// A click waiting for the person's answer on the tab ends, card and all, when they take the tab back in the popup.
	asking, ended := make(chan struct{}, 1), make(chan struct{}, 1)
	svc.Asker = askerFunc(func(ctx context.Context, q executor.PermissionAsk) executor.PermissionAnswer {
		asking <- struct{}{}
		<-ctx.Done()
		ended <- struct{}{}
		return executor.PermissionAnswer{}
	})
	clicked := make(chan string, 1)
	go func() {
		res, err := svc.Run(ctx, who, "click", json.RawMessage(fmt.Sprintf(`{"tabId":%d,"x":5,"y":5}`, mine)))
		if err != nil || len(res.Content) == 0 {
			clicked <- fmt.Sprintf("%+v %v", res, err)
			return
		}
		clicked <- res.Content[0].Text
	}()
	select {
	case <-asking:
	case <-time.After(10 * time.Second):
		t.Fatal("the click on the handed tab was not asked about")
	}
	popup(fmt.Sprintf(`chrome.runtime.sendMessage({type: 'take-back', tabId: %d})`, mine))
	select {
	case out := <-clicked:
		if !strings.Contains(out, "took the tab back") {
			t.Fatalf("the waiting click: %s", out)
		}
	case <-time.After(10 * time.Second):
		t.Fatal("the click still waits for its answer after the tab was taken back in the popup")
	}
	select {
	case <-ended:
	case <-time.After(5 * time.Second):
		t.Fatal("the card still waits")
	}
	svc.Asker = ask
	waitFor(t, func() bool { return handed(mine) == 0 })
	if g := group(); g != `"none"` {
		t.Fatalf("taken back in the popup, still grouped: %s", g)
	}
	hand()
	if out, isErr, _ := run("tabs_create", map[string]any{"url": srv.URL + "/second"}); isErr {
		t.Fatalf("tabs_create: %s", out)
	}
	if err := svc.Stop(ctx); err != nil {
		t.Fatal(err)
	}
	// Stop all closes the Agent's own tab and gives the handed one back: still open, out of the group.
	if g := group(); g != `"none"` {
		t.Fatalf("after Stop all: %s", g)
	}
	deadline = time.Now().Add(10 * time.Second)
	for {
		s, _ := svc.State(ctx)
		if list, _, _ := run("tabs_list", map[string]any{}); strings.Contains(list, "no tabs") && len(s.Tabs) == 0 {
			break
		}
		if time.Now().After(deadline) {
			t.Fatal("Stop all left tabs")
		}
		time.Sleep(200 * time.Millisecond)
	}
}

// TestRealChromeDebuggerBar checks Chrome's "started debugging this browser" bar on a visible window
// (LOOP_NOW_TEST_CHROME_VISIBLE=1 with LOOP_NOW_TEST_CHROME and LOOP_NOW_TEST_EXTENSION_DIR; it opens a Chrome window on
// the screen for about a minute and a half, muted): reading, and screenshots of an Agent tab the person has in front,
// never show it; a click shows it (the page's viewport gets shorter by the bar's height), it stays while the Agent keeps
// acting, and it goes about 15 s after the last action. A screenshot of an Agent tab behind the person's tab shows it
// too (Chrome draws that tab through the debugger), for about 15 s. LOOP_NOW_TEST_SHOTS names a folder for screen
// captures of the window at each point.
func TestRealChromeDebuggerBar(t *testing.T) {
	bin, ext := os.Getenv("LOOP_NOW_TEST_CHROME"), os.Getenv("LOOP_NOW_TEST_EXTENSION_DIR")
	if bin == "" || ext == "" || os.Getenv("LOOP_NOW_TEST_CHROME_VISIBLE") != "1" {
		t.Skip("set LOOP_NOW_TEST_CHROME, LOOP_NOW_TEST_EXTENSION_DIR and LOOP_NOW_TEST_CHROME_VISIBLE=1 to run it")
	}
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
	mux.HandleFunc("GET /page", func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "text/html")
		_, _ = w.Write([]byte(testPage))
	})
	srv := httptest.NewServer(mux)
	defer srv.Close()
	dir := t.TempDir()
	folder, err := browser.PrepareFolder(ext, filepath.Join(dir, "ext"), srv.URL, testKey)
	if err != nil {
		t.Fatal(err)
	}
	svc.Key, svc.Folder, svc.Bundled = folder.Key, folder.Path, folder.Version
	c := startChrome(t, bin, filepath.Join(dir, "profile"), "--window-position=40,40", "--window-size=1000,720")
	if r := c.send(t, "Extensions.loadUnpacked", map[string]any{"path": folder.Path}); !strings.Contains(string(r), `"id"`) {
		t.Fatalf("loadUnpacked: %s", r)
	}
	waitFor := func(what string, ok func() bool, limit time.Duration) {
		t.Helper()
		for deadline := time.Now().Add(limit); !ok(); time.Sleep(100 * time.Millisecond) {
			if time.Now().After(deadline) {
				t.Fatalf("timed out: %s", what)
			}
		}
	}
	waitFor("the extension connects", func() bool { s, _ := svc.State(ctx); return s.Extension.Connected }, 20*time.Second)
	who := browser.Who{Instance: a.ID, Agent: a.ID}
	run := func(tool string, input any) string {
		t.Helper()
		b, _ := json.Marshal(input)
		res, err := svc.Run(ctx, who, tool, b)
		if err != nil || res.IsError {
			t.Fatalf("%s: %+v %v", tool, res, err)
		}
		return res.Content[0].Text
	}
	var tab int
	if _, err := fmt.Sscanf(run("tabs_create", map[string]any{"url": srv.URL + "/page"}), "Opened tab %d:", &tab); err != nil {
		t.Fatal(err)
	}
	// The page's viewport height, read over the test's own debugging pipe (which shows no bar).
	var targets struct {
		TargetInfos []struct {
			TargetID string `json:"targetId"`
			URL      string `json:"url"`
		} `json:"targetInfos"`
	}
	_ = json.Unmarshal(c.send(t, "Target.getTargets", map[string]any{}), &targets)
	var page string
	for _, ti := range targets.TargetInfos {
		if ti.URL == srv.URL+"/page" {
			page = ti.TargetID
		}
	}
	var attached struct {
		SessionID string `json:"sessionId"`
	}
	_ = json.Unmarshal(c.send(t, "Target.attachToTarget", map[string]any{"targetId": page, "flatten": true}), &attached)
	heightOf := func(session string) int {
		t.Helper()
		var r struct {
			Result struct {
				Value int `json:"value"`
			} `json:"result"`
		}
		_ = json.Unmarshal(c.sendTo(t, session, "Runtime.evaluate", map[string]any{"expression": "innerHeight", "returnByValue": true}), &r)
		return r.Result.Value
	}
	height := func() int { return heightOf(attached.SessionID) }
	shots := os.Getenv("LOOP_NOW_TEST_SHOTS")
	shoot := func(name string) {
		if shots == "" {
			return
		}
		// -x: no sound. It needs the Screen Recording permission of the app that runs the test.
		if out, err := exec.Command("screencapture", "-x", "-R", "40,40,1000,720", filepath.Join(shots, name+".png")).CombinedOutput(); err != nil {
			t.Logf("no screen capture %s (Screen Recording permission?): %v %s", name, err, out)
		}
	}
	// The person looks at the Agent's tab (the test brings it to the front, as the person would).
	c.send(t, "Target.activateTarget", map[string]any{"targetId": page})
	time.Sleep(time.Second)
	plain := height()
	run("screenshot", map[string]any{"tabId": tab})
	run("read_page", map[string]any{"tabId": tab})
	run("get_page_text", map[string]any{"tabId": tab})
	run("scroll", map[string]any{"tabId": tab, "direction": "down", "amount": 300})
	time.Sleep(time.Second)
	shoot("1-reading")
	if h := height(); h != plain {
		t.Fatalf("reading changed the viewport (a bar?): %d, was %d", h, plain)
	}
	t.Logf("viewport %d px before acting", plain)
	run("click", map[string]any{"tabId": tab, "x": 5, "y": 5})
	acted := time.Now()
	waitFor("the bar shows while acting", func() bool { return height() < plain }, 5*time.Second)
	bar := plain - height()
	shoot("2-acting")
	t.Logf("the bar took %d px, %s after the click", bar, time.Since(acted).Round(100*time.Millisecond))
	time.Sleep(8 * time.Second)
	run("press_key", map[string]any{"tabId": tab, "key": "End"})
	acted = time.Now()
	time.Sleep(10 * time.Second)
	if h := height(); h != plain-bar {
		t.Fatalf("the bar went while the Agent was acting: %d", h)
	}
	shoot("3-still-acting")
	waitFor("the bar goes after the last action", func() bool { return height() == plain }, 15*time.Second)
	gone := time.Since(acted)
	shoot("4-after")
	t.Logf("the bar went %s after the last action", gone.Round(100*time.Millisecond))
	if gone < 12*time.Second || gone > 18*time.Second {
		t.Fatalf("the bar went %s after the last action, want about 15 s", gone)
	}
	run("screenshot", map[string]any{"tabId": tab})
	time.Sleep(time.Second)
	if h := height(); h != plain {
		t.Fatalf("a screenshot of the tab in front brought the bar back: %d", h)
	}
	// The person goes to a tab of their own; a screenshot of the Agent's tab behind it shows the bar for about 15 s.
	var mine struct {
		TargetID string `json:"targetId"`
	}
	_ = json.Unmarshal(c.send(t, "Target.createTarget", map[string]any{"url": "about:blank"}), &mine)
	c.send(t, "Target.activateTarget", map[string]any{"targetId": mine.TargetID})
	var mineSession struct {
		SessionID string `json:"sessionId"`
	}
	_ = json.Unmarshal(c.send(t, "Target.attachToTarget", map[string]any{"targetId": mine.TargetID, "flatten": true}), &mineSession)
	time.Sleep(time.Second)
	theirs := heightOf(mineSession.SessionID)
	run("screenshot", map[string]any{"tabId": tab})
	shot := time.Now()
	waitFor("the bar shows after a screenshot behind the person's tab", func() bool { return heightOf(mineSession.SessionID) < theirs }, 5*time.Second)
	shoot("5-screenshot-behind")
	waitFor("the bar goes after that screenshot", func() bool { return heightOf(mineSession.SessionID) == theirs }, 20*time.Second)
	t.Logf("a screenshot behind the person's tab showed the bar for %s", time.Since(shot).Round(100*time.Millisecond))
}

// TestRealChromeListsAPageThatKeepsChanging checks, in a real Chrome, that the extension still sends its list of Agent
// tabs while a page keeps changing (its title every 25 ms), at least once a second, and that Stop all then answers
// with no Agent tab (LOOP_NOW_TEST_CHROME and LOOP_NOW_TEST_EXTENSION_DIR, as TestRealChrome).
func TestRealChromeListsAPageThatKeepsChanging(t *testing.T) {
	bin, ext := os.Getenv("LOOP_NOW_TEST_CHROME"), os.Getenv("LOOP_NOW_TEST_EXTENSION_DIR")
	if bin == "" || ext == "" {
		t.Skip("set LOOP_NOW_TEST_CHROME and LOOP_NOW_TEST_EXTENSION_DIR to run it")
	}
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
	mux.HandleFunc("GET /busy", func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "text/html")
		_, _ = w.Write([]byte(`<title>tick 0</title><script>let n = 0; setInterval(() => { document.title = 'tick ' + ++n }, 25)</script>`))
	})
	srv := httptest.NewServer(mux)
	defer srv.Close()
	dir := t.TempDir()
	folder, err := browser.PrepareFolder(ext, filepath.Join(dir, "ext"), srv.URL, testKey)
	if err != nil {
		t.Fatal(err)
	}
	svc.Key, svc.Folder, svc.Bundled = folder.Key, folder.Path, folder.Version
	c := startChrome(t, bin, filepath.Join(dir, "profile"))
	if r := c.send(t, "Extensions.loadUnpacked", map[string]any{"path": folder.Path}); !strings.Contains(string(r), `"id"`) {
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
	if res, err := svc.Run(ctx, browser.Who{Instance: a.ID, Agent: a.ID}, "tabs_create", []byte(`{"url":"`+srv.URL+`/busy"}`)); err != nil || res.IsError {
		t.Fatalf("tabs_create: %+v %v", res, err)
	}
	// In front, where Chrome does not slow the page's timers down to once a second (a tab in the background changes
	// its title only that often, which leaves the lists their quiet moment).
	var targets struct {
		TargetInfos []struct {
			TargetID string `json:"targetId"`
			URL      string `json:"url"`
		} `json:"targetInfos"`
	}
	_ = json.Unmarshal(c.send(t, "Target.getTargets", map[string]any{}), &targets)
	for _, ti := range targets.TargetInfos {
		if strings.HasSuffix(ti.URL, "/busy") {
			c.send(t, "Target.activateTarget", map[string]any{"targetId": ti.TargetID})
		}
	}
	// Each list the extension sends brings the title the page has then.
	titles := map[string]bool{}
	for deadline := time.Now().Add(5 * time.Second); time.Now().Before(deadline) && len(titles) < 3; time.Sleep(50 * time.Millisecond) {
		if s, _ := svc.State(ctx); len(s.Tabs) == 1 {
			titles[s.Tabs[0].Title] = true
		}
	}
	if len(titles) < 3 {
		t.Fatalf("the lists stopped while the page kept changing: titles seen %v", titles)
	}
	if err := svc.Stop(ctx); err != nil {
		t.Fatal(err)
	}
	if s, _ := svc.State(ctx); len(s.Tabs) != 0 {
		t.Fatalf("after Stop all: %+v", s.Tabs)
	}
}

// TestRealChromeStopAllWhileATabKeepsChanging checks, in a real Chrome, what Stop all answers when, while it runs, the
// person hands an Agent a page that keeps changing (its title every 25 ms, in front) and hands another tab over and
// takes it back: only what the extension said it has left after closing, never the list Loop Now had (with the tab
// taken back). The extension 0.3.1 says it in its answer; an older one (LOOP_NOW_TEST_EXTENSION_DIR built from an
// older commit) only in its next list of tabs, which that page puts off: Stop answers browser_stop_unconfirmed then.
// LOOP_NOW_TEST_CHROME and LOOP_NOW_TEST_EXTENSION_DIR as TestRealChrome.
func TestRealChromeStopAllWhileATabKeepsChanging(t *testing.T) {
	bin, ext := os.Getenv("LOOP_NOW_TEST_CHROME"), os.Getenv("LOOP_NOW_TEST_EXTENSION_DIR")
	if bin == "" || ext == "" {
		t.Skip("set LOOP_NOW_TEST_CHROME and LOOP_NOW_TEST_EXTENSION_DIR to run it")
	}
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
	page := func(path, body string) {
		mux.HandleFunc("GET "+path, func(w http.ResponseWriter, _ *http.Request) {
			w.Header().Set("Content-Type", "text/html")
			_, _ = w.Write([]byte(body))
		})
	}
	page("/busy", `<title>tick 0</title><script>let n = 0; setInterval(() => { document.title = 'tick ' + ++n }, 25)</script>`)
	page("/mine", `<title>My mail</title><h1>Inbox of the person</h1>`)
	page("/agent", `<title>Agent page</title><p>Opened by the Agent</p>`)
	srv := httptest.NewServer(mux)
	defer srv.Close()
	dir := t.TempDir()
	folder, err := browser.PrepareFolder(ext, filepath.Join(dir, "ext"), srv.URL, testKey)
	if err != nil {
		t.Fatal(err)
	}
	svc.Key, svc.Folder, svc.Bundled = folder.Key, folder.Path, folder.Version
	c := startChrome(t, bin, filepath.Join(dir, "profile"))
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
	// The person's two tabs and the popup, before any Agent tab (so none has an Agent tab as its opener).
	var busyTarget struct {
		TargetID string `json:"targetId"`
	}
	_ = json.Unmarshal(c.send(t, "Target.createTarget", map[string]any{"url": srv.URL + "/busy"}), &busyTarget)
	c.send(t, "Target.createTarget", map[string]any{"url": srv.URL + "/mine"})
	popup := openPopup(t, c, loaded.ID)
	tabID := func(path string) int {
		t.Helper()
		var id int
		for deadline := time.Now().Add(10 * time.Second); id == 0; time.Sleep(100 * time.Millisecond) {
			_ = json.Unmarshal([]byte(popup(`chrome.tabs.query({url: '`+srv.URL+path+`'}).then(t => t[0]?.status === 'complete' ? t[0].id : 0)`)), &id)
			if id == 0 && time.Now().After(deadline) {
				t.Fatalf("the tab %s never loaded", path)
			}
		}
		return id
	}
	busy, mine := tabID("/busy"), tabID("/mine")
	res, err := svc.Run(ctx, browser.Who{Instance: a.ID, Agent: a.ID}, "tabs_create", []byte(`{"url":"`+srv.URL+`/agent"}`))
	if err != nil || res.IsError {
		t.Fatalf("tabs_create: %+v %v", res, err)
	}
	agentTab := tabID("/agent")
	// In front, where Chrome does not slow the page's timers down to once a second.
	c.send(t, "Target.activateTarget", map[string]any{"targetId": busyTarget.TargetID})
	hand := func(id int, kind string) {
		t.Helper()
		if r := popup(fmt.Sprintf(`chrome.runtime.sendMessage({type: '%s', tabId: %d, agentId: '%s'})`, kind, id, a.ID)); strings.Contains(r, `"error"`) {
			t.Fatalf("%s %d: %s", kind, id, r)
		}
	}

	type answer struct {
		err  error
		tabs []apitypes.BrowserTab
		at   time.Time
	}
	stopped := make(chan answer, 1)
	go func() {
		err := svc.Stop(ctx)
		s, _ := svc.State(ctx)
		stopped <- answer{err, s.Tabs, time.Now()}
	}()
	// The extension has closed the Agent's tab: close_all ran. The person hands the busy page over, then their mail tab,
	// and takes the mail tab back.
	waitFor(t, func() bool { return popup(fmt.Sprintf(`chrome.tabs.get(%d).then(() => 1, () => 0)`, agentTab)) == "0" })
	var early *answer
	select {
	case r := <-stopped:
		early = &r
	default:
	}
	hand(busy, "hand-over")
	hand(mine, "hand-over")
	hand(mine, "take-back")
	handed := time.Now()
	r := early
	if r == nil {
		select {
		case got := <-stopped:
			r = &got
		case <-time.After(20 * time.Second):
			t.Fatal("Stop did not answer")
		}
	}
	// What the extension has: the busy page only.
	var left struct {
		Tabs []struct {
			TabID int `json:"tabId"`
		} `json:"tabs"`
	}
	_ = json.Unmarshal([]byte(popup(`chrome.runtime.sendMessage({type: 'popup-state'})`)), &left)
	if len(left.Tabs) != 1 || left.Tabs[0].TabID != busy {
		t.Fatalf("the extension's tabs: %+v (busy page %d)", left.Tabs, busy)
	}
	s, _ := svc.State(ctx)
	version := ""
	if s.Extension.Version != nil {
		version = *s.Extension.Version
	}
	ids := func(tabs []apitypes.BrowserTab) []int {
		out := []int{}
		for _, tb := range tabs {
			out = append(out, tb.TabID)
		}
		return out
	}
	switch {
	case early != nil:
		// It answered before the person handed anything over: the extension had no Agent tab left.
		if r.err != nil || len(r.tabs) != 0 {
			t.Fatalf("Stop answered before the hand-overs: %v with %v", r.err, ids(r.tabs))
		}
		t.Logf("extension %s: Stop answered before the hand-overs, with no tab", version)
	case r.at.Before(handed):
		t.Logf("extension %s: Stop answered while the person handed tabs over: %v with %v", version, r.err, ids(r.tabs))
	case r.err != nil:
		if !apperr.Is(r.err, apperr.CodeBrowserStopUnconfirmed) {
			t.Fatalf("Stop: %v", r.err)
		}
		t.Logf("extension %s: Stop answered after the hand-overs, unconfirmed: %v", version, r.err)
	default:
		if got := ids(r.tabs); len(got) != 1 || got[0] != busy {
			t.Fatalf("extension %s: Stop answered with the tabs %v; the extension has only %d (tab %d was taken back)", version, got, busy, mine)
		}
		t.Logf("extension %s: Stop answered after the hand-overs with the busy page", version)
	}
}
