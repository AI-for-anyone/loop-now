package httpapi_test

import (
	"context"
	"encoding/json"
	"net/http"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"

	"loop-now/internal/server/apitypes"
	"loop-now/internal/server/browser"
	"loop-now/internal/server/browser/browsertest"
	"loop-now/internal/server/executor"
	"loop-now/internal/server/store"
)

const browserKey = "browser-key-0123456789abcdef0123456789"

type browserCallers map[uuid.UUID]browser.Caller

func (c browserCallers) BrowserCaller(id uuid.UUID) (browser.Caller, bool) {
	x, ok := c[id]
	return x, ok
}

func (e *env) withBrowser(callers browserCallers, asker executor.PermissionAsker, reveal func(string) error) *browser.Service {
	svc := &browser.Service{Store: e.st, Callers: callers, Asker: asker, Key: browserKey, Folder: "/data/browser-extension", Bundled: "0.4.0",
		Reveal: reveal, CallTimeout: 5 * time.Second}
	e.api.Browser = svc
	return svc
}

func (e *env) connectExtension() *browsertest.Extension {
	e.t.Helper()
	return e.connectExtensionWith(browsertest.Options{Key: browserKey, Version: "0.4.0"})
}

func (e *env) connectExtensionWith(o browsertest.Options) *browsertest.Extension {
	e.t.Helper()
	x, err := browsertest.Connect("ws"+strings.TrimPrefix(e.srv.URL, "http")+browser.ConnectPath, o)
	if err != nil {
		e.t.Fatal(err)
	}
	e.t.Cleanup(x.Close)
	if x.Welcome.Type != "welcome" {
		e.t.Fatalf("refused: %+v", x.Welcome)
	}
	// The server switches its calls to a new connection only after the welcome, and starts reading it after that: an
	// extension it replaces still shows as connected meanwhile, so wait for a ping answered on this one.
	pongs := x.Pongs()
	if err := x.Ping(); err != nil {
		e.t.Fatal(err)
	}
	for deadline := time.Now().Add(5 * time.Second); time.Now().Before(deadline); time.Sleep(10 * time.Millisecond) {
		if x.Pongs() > pongs && decode[apitypes.BrowserState](e.t, e.expect(200, "GET", "/browser", nil)).Extension.Connected {
			return x
		}
	}
	e.t.Fatal("the extension never showed as connected")
	return nil
}

// The console reads the browser page, closes tabs, stops everything, revokes "Allow on this site" and shows the
// extension folder; the extension connects on the console port.
func TestBrowserConsoleEndpoints(t *testing.T) {
	e := newEnv(t)
	ctx := context.Background()
	agent, err := e.st.CreateAgentWithSettings(ctx, store.ProjectScope(e.dc.Project.ID), "leader", "claude-code", "sonnet", "", nil, nil, store.AgentSettings{ChromeAccess: true})
	if err != nil {
		t.Fatal(err)
	}
	callers := browserCallers{agent.ID: {Mode: executor.ModeFull, Runtime: "claude-code", Chrome: true}}
	var revealed string
	svc := e.withBrowser(callers, nil, func(p string) error { revealed = p; return nil })

	st := decode[apitypes.BrowserState](t, e.expect(200, "GET", "/browser", nil))
	if st.Extension.Connected || *st.Folder != "/data/browser-extension" || *st.Extension.BundledVersion != "0.4.0" ||
		len(st.Agents) != 1 || st.Agents[0].Name != "leader" || st.Agents[0].Runtime != "claude-code" || len(st.Tabs) != 0 {
		t.Fatalf("state: %+v", st)
	}
	e.expect(404, "DELETE", "/browser/tabs/5", nil)
	x := e.connectExtension()
	res, err := svc.Run(ctx, browser.Who{Instance: agent.ID, Agent: agent.ID}, "tabs_create", []byte(`{"url":"https://example.com/"}`))
	if err != nil || res.IsError {
		t.Fatalf("tabs_create: %+v %v", res, err)
	}
	st = decode[apitypes.BrowserState](t, e.expect(200, "GET", "/browser", nil))
	if len(st.Tabs) != 1 || st.Tabs[0].AgentName != "leader" || st.Tabs[0].URL != "https://example.com/" || *st.Extension.Version != "0.4.0" {
		t.Fatalf("tabs: %+v", st)
	}
	e.expect(404, "DELETE", "/browser/tabs/99999", nil)
	e.expect(404, "POST", "/browser/tabs/"+strconv.Itoa(st.Tabs[0].TabID)+"/take-back", nil)
	e.expect(204, "DELETE", "/browser/tabs/"+strconv.Itoa(st.Tabs[0].TabID), nil)
	if len(x.Tabs()) != 0 {
		t.Fatalf("not closed: %+v", x.Tabs())
	}
	// A tab the person handed over is taken back: still open, no Agent's.
	if a, err := x.HandOver(77, agent.ID.String(), "https://mail.example/", "Mail"); err != nil || a.Error != "" {
		t.Fatalf("hand over: %+v %v", a, err)
	}
	st = decode[apitypes.BrowserState](t, e.expect(200, "GET", "/browser", nil))
	if len(st.Tabs) != 1 || st.Tabs[0].TabID != 77 || !st.Tabs[0].HandedOver {
		t.Fatalf("handed: %+v", st.Tabs)
	}
	e.expect(204, "POST", "/browser/tabs/77/take-back", nil)
	e.expect(404, "POST", "/browser/tabs/77/take-back", nil)
	if r := x.Released(); len(r) != 1 || r[0] != 77 {
		t.Fatalf("released: %v", r)
	}
	if _, err := svc.Run(ctx, browser.Who{Instance: agent.ID, Agent: agent.ID}, "tabs_create", []byte(`{"url":"https://example.org/"}`)); err != nil {
		t.Fatal(err)
	}
	if st := decode[apitypes.BrowserState](t, e.expect(200, "POST", "/browser/stop", nil)); len(st.Tabs) != 0 {
		t.Fatalf("after stop: %+v", st.Tabs)
	}
	if len(x.Tabs()) != 0 {
		t.Fatalf("stop left tabs: %+v", x.Tabs())
	}
	g, err := e.st.GrantBrowserSite(ctx, agent.ID, "example.com")
	if err != nil {
		t.Fatal(err)
	}
	if st := decode[apitypes.BrowserState](t, e.expect(200, "GET", "/browser", nil)); len(st.SiteGrants) != 1 || st.SiteGrants[0].ID != g.ID {
		t.Fatalf("grants: %+v", st.SiteGrants)
	}
	e.expect(204, "DELETE", "/browser/site-grants/"+g.ID.String(), nil)
	e.expect(404, "DELETE", "/browser/site-grants/"+g.ID.String(), nil)
	e.expect(204, "POST", "/browser/extension-folder/reveal", nil)
	if revealed != "/data/browser-extension" {
		t.Fatalf("revealed %q", revealed)
	}
}

// "Allow on this site" answers a browser action's request and remembers the site for the Agent; any other request
// cannot be answered so.
func TestApproveSiteAnswersAndRemembersTheSite(t *testing.T) {
	p := newPermissionEnv(t)
	ctx := context.Background()
	plain, _ := p.ask(ctx, "Run make")
	p.expect(422, "POST", "/permission-requests/"+plain.ID.String()+"/answer", map[string]any{"decision": "approve_site"})
	p.expect(200, "POST", "/permission-requests/"+plain.ID.String()+"/answer", map[string]any{"decision": "reject"})

	out := make(chan executor.PermissionAnswer, 1)
	go func() {
		out <- p.svc.AskPermission(ctx, executor.PermissionAsk{AgentID: p.agent.ID, RunID: p.run, Runtime: "claude-code", Kind: "tool",
			Title: `Chrome: click button "Publish" on creator.example`, Detail: "click ref=e4",
			Browser: &executor.PermissionBrowser{Action: "click", Target: "Publish", Site: "creator.example", PageTitle: "Creator"}})
	}()
	var req apitypes.PermissionRequest
	for deadline := time.Now().Add(10 * time.Second); time.Now().Before(deadline); time.Sleep(10 * time.Millisecond) {
		list := decode[apitypes.PermissionRequestList](t, p.expect(200, "GET", "/agents/"+p.agent.ID.String()+"/permission-requests?state=pending", nil)).Requests
		if len(list) == 1 {
			req = list[0]
			break
		}
	}
	if req.Browser == nil || req.Browser.Action != "click" || *req.Browser.Target != "Publish" || req.Browser.Site != "creator.example" || *req.Browser.PageTitle != "Creator" {
		t.Fatalf("browser request: %+v", req)
	}
	got := decode[apitypes.PermissionRequest](t, p.expect(200, "POST", "/permission-requests/"+req.ID.String()+"/answer", map[string]any{"decision": "approve_site"}))
	if got.State != "approved" {
		t.Fatalf("answered: %+v", got)
	}
	select {
	case a := <-out:
		if !a.Approved {
			t.Fatalf("the runtime was told %+v", a)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("the asker was not answered")
	}
	if ok, err := p.st.HasBrowserSiteGrant(ctx, p.agent.ID, "creator.example"); err != nil || !ok {
		t.Fatalf("site not remembered: %v %v", ok, err)
	}
	p.expect(409, "POST", "/permission-requests/"+req.ID.String()+"/answer", map[string]any{"decision": "approve_site"})
}

// A screenshot kept of a tool call shows with that call in the run's timeline, and GET /tool-images serves it.
func TestToolImagesShowInTheRunTimeline(t *testing.T) {
	e := newEnv(t)
	ctx := context.Background()
	agent, a := e.newAgent("shooter")
	e.expect(202, "POST", a+"/messages", map[string]any{"text": "Look"})
	waitIdle(t, e, a)
	runID := e.lastReply(a).Run.ID
	at := time.Now()
	for _, state := range []string{"started", "succeeded"} {
		at = at.Add(time.Millisecond)
		if err := e.st.AddToolEvent(ctx, runID, store.ToolEvent{ToolCallID: "toolu_shot", ToolName: "mcp__loop-now-browser__screenshot", State: state, At: at}); err != nil {
			t.Fatal(err)
		}
	}
	jpeg := []byte{0xFF, 0xD8, 0xFF, 0xE0, 'f', 'a', 'k', 'e'}
	img, err := e.st.SaveToolImage(ctx, runID, "toolu_shot", "image/jpeg", 1280, 800, jpeg)
	if err != nil {
		t.Fatal(err)
	}
	timeline := decode[struct {
		Entries []struct {
			Type       string               `json:"type"`
			ToolCallID string               `json:"toolCallId"`
			Images     []apitypes.ToolImage `json:"images"`
		} `json:"entries"`
	}](t, e.expect(200, "GET", a+"/runs/"+runID.String()+"/timeline", nil))
	found := false
	for _, entry := range timeline.Entries {
		if entry.Type == "tool" && entry.ToolCallID == "toolu_shot" {
			found = true
			if len(entry.Images) != 1 || entry.Images[0].ID != img.ID || entry.Images[0].MimeType != "image/jpeg" || *entry.Images[0].Width != 1280 || *entry.Images[0].Height != 800 {
				t.Fatalf("images: %+v", entry.Images)
			}
		}
	}
	if !found {
		t.Fatalf("no tool entry: %+v", timeline.Entries)
	}
	code, body, hdr := e.do("GET", "/tool-images/"+img.ID.String(), nil)
	if code != 200 || string(body) != string(jpeg) || hdr.Get("Content-Type") != "image/jpeg" || hdr.Get("X-Content-Type-Options") != "nosniff" {
		t.Fatalf("image: %d %q %v", code, body, hdr)
	}
	e.expect(404, "GET", "/tool-images/"+uuid.NewString(), nil)
	_ = agent
}

// Settings › Browser makes a pairing code; the extension trades it for the key on the console port.
func TestBrowserPairingCode(t *testing.T) {
	e := newEnv(t)
	svc := e.withBrowser(browserCallers{}, nil, nil)
	svc.Server = "http://127.0.0.1:8780"
	pc := decode[apitypes.BrowserPairingCode](t, e.expect(201, "POST", "/browser/pairing-codes", nil))
	if len(pc.Code) != 9 || pc.Server != "http://127.0.0.1:8780" || pc.ExpiresAt.Before(time.Now()) {
		t.Fatalf("code: %+v", pc)
	}
	trade := func(origin string) (int, string) {
		req, _ := http.NewRequest(http.MethodPost, e.srv.URL+browser.PairPath, strings.NewReader(`{"code":"`+pc.Code+`"}`))
		req.Header.Set("Origin", origin)
		res, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		defer res.Body.Close()
		var out struct{ Key string }
		_ = json.NewDecoder(res.Body).Decode(&out)
		return res.StatusCode, out.Key
	}
	if code, key := trade("http://127.0.0.1:8780"); code != 403 || key != "" {
		t.Fatalf("the console's own origin: %d %q", code, key)
	}
	if code, key := trade("chrome-extension://abcdefghijklmnopabcdefghijklmnop"); code != 200 || key != browserKey {
		t.Fatalf("the extension: %d %q", code, key)
	}
	st := decode[apitypes.BrowserState](t, e.expect(200, "GET", "/browser", nil))
	if st.StoreURL != nil || st.NativeHost.Installed || st.NativeHost.Browsers == nil {
		t.Fatalf("state: %+v", st)
	}
}

// "Stop all" answers 502 browser_stop_unconfirmed, not a list from before the stop, when an older extension (its
// close_all answer says nothing) sends no list of its tabs in time: a page in one of them keeps changing.
func TestBrowserStopUnconfirmed(t *testing.T) {
	e := newEnv(t)
	agent, err := e.st.CreateAgentWithSettings(context.Background(), store.ProjectScope(e.dc.Project.ID), "leader", "claude-code", "sonnet", "", nil, nil, store.AgentSettings{ChromeAccess: true})
	if err != nil {
		t.Fatal(err)
	}
	svc := e.withBrowser(browserCallers{agent.ID: {Mode: executor.ModeFull, Runtime: "claude-code", Chrome: true}}, nil, nil)
	svc.ListWait = 200 * time.Millisecond
	x := e.connectExtensionWith(browsertest.Options{Key: browserKey, Version: "0.3.0", OldAnswers: true})
	if res, err := svc.Run(context.Background(), browser.Who{Instance: agent.ID, Agent: agent.ID}, "tabs_create", []byte(`{"url":"https://example.com/"}`)); err != nil || res.IsError {
		t.Fatalf("tabs_create: %+v %v", res, err)
	}
	defer x.Busy()()
	e.expectError(502, "browser_stop_unconfirmed", "POST", "/browser/stop", nil)
	if len(x.Tabs()) != 0 {
		t.Fatalf("stop left tabs: %+v", x.Tabs())
	}

	// The extension disconnects while Stop all waits for its answer: 502 too, and the tabs Loop Now remembered are
	// forgotten; Stop all again, with no extension, answers 200.
	x = e.connectExtensionWith(browsertest.Options{Key: browserKey, Version: "0.3.1"})
	if res, err := svc.Run(context.Background(), browser.Who{Instance: agent.ID, Agent: agent.ID}, "tabs_create", []byte(`{"url":"https://example.org/"}`)); err != nil || res.IsError {
		t.Fatalf("tabs_create: %+v %v", res, err)
	}
	defer x.Hold("close_all")()
	type answer struct {
		code int
		body []byte
	}
	answered := make(chan answer, 1)
	go func() {
		code, body, _ := e.do("POST", "/browser/stop", nil)
		answered <- answer{code, body}
	}()
	for deadline := time.Now().Add(5 * time.Second); len(x.Calls()) == 0 || x.Calls()[len(x.Calls())-1].Method != "close_all"; time.Sleep(10 * time.Millisecond) {
		if time.Now().After(deadline) {
			t.Fatal("close_all never came")
		}
	}
	x.Close()
	select {
	case a := <-answered:
		var eb apitypes.ErrorBody
		if a.code != 502 || json.Unmarshal(a.body, &eb) != nil || eb.Error.Code != "browser_stop_unconfirmed" {
			t.Fatalf("Stop all, the extension gone before its answer: %d %s", a.code, a.body)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("Stop all did not answer")
	}
	if st := decode[apitypes.BrowserState](t, e.expect(200, "POST", "/browser/stop", nil)); st.Extension.Connected || len(st.Tabs) != 0 {
		t.Fatalf("Stop all again, no extension: %+v", st)
	}
}
