package httpapi_test

import (
	"context"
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
	x, err := browsertest.Connect("ws"+strings.TrimPrefix(e.srv.URL, "http")+browser.ConnectPath, browsertest.Options{Key: browserKey, Version: "0.4.0"})
	if err != nil {
		e.t.Fatal(err)
	}
	e.t.Cleanup(x.Close)
	if x.Welcome.Type != "welcome" {
		e.t.Fatalf("refused: %+v", x.Welcome)
	}
	for deadline := time.Now().Add(5 * time.Second); time.Now().Before(deadline); time.Sleep(10 * time.Millisecond) {
		if decode[apitypes.BrowserState](e.t, e.expect(200, "GET", "/browser", nil)).Extension.Connected {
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
	e.expect(204, "DELETE", "/browser/tabs/"+strconv.Itoa(st.Tabs[0].TabID), nil)
	if len(x.Tabs()) != 0 {
		t.Fatalf("not closed: %+v", x.Tabs())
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
