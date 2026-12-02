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
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/google/uuid"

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

func startChrome(t *testing.T, bin, profile string) *chromePipe {
	t.Helper()
	inR, inW, err := os.Pipe()
	if err != nil {
		t.Fatal(err)
	}
	outR, outW, err := os.Pipe()
	if err != nil {
		t.Fatal(err)
	}
	cmd := exec.Command(bin, "--headless=new", "--remote-debugging-pipe", "--enable-unsafe-extension-debugging", "--user-data-dir="+profile,
		"--no-first-run", "--no-default-browser-check", "--mute-audio", "--window-size=1200,900", "about:blank")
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
	folder, err := browser.PrepareFolder(ext, filepath.Join(dir, "ext"), srv.URL)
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
	var popupTarget struct {
		TargetID string `json:"targetId"`
	}
	_ = json.Unmarshal(c.send(t, "Target.createTarget", map[string]any{"url": "chrome-extension://" + loaded.ID + "/popup.html"}), &popupTarget)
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
	popup(fmt.Sprintf(`chrome.runtime.sendMessage({type: 'take-back', tabId: %d})`, mine))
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
