package browser_test

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/google/uuid"

	"loop-now/internal/server/apitypes"
	"loop-now/internal/server/apperr"
	"loop-now/internal/server/browser"
	"loop-now/internal/server/browser/browsertest"
	"loop-now/internal/server/executor"
	"loop-now/internal/server/store"
	"loop-now/internal/testutil/sqlitetest"
)

const key = "test-key-0123456789abcdef0123456789"

type callers map[uuid.UUID]browser.Caller

func (c callers) BrowserCaller(id uuid.UUID) (browser.Caller, bool) {
	x, ok := c[id]
	return x, ok
}

// asker records what is asked and answers with answer (approve when nil).
type asker struct {
	mu     sync.Mutex
	asks   []executor.PermissionAsk
	answer func(executor.PermissionAsk) executor.PermissionAnswer
}

func (a *asker) AskPermission(ctx context.Context, q executor.PermissionAsk) executor.PermissionAnswer {
	a.mu.Lock()
	a.asks = append(a.asks, q)
	f := a.answer
	a.mu.Unlock()
	if f == nil {
		return executor.PermissionAnswer{Approved: true}
	}
	return f(q)
}

func (a *asker) count() int {
	a.mu.Lock()
	defer a.mu.Unlock()
	return len(a.asks)
}

func (a *asker) last() executor.PermissionAsk {
	a.mu.Lock()
	defer a.mu.Unlock()
	return a.asks[len(a.asks)-1]
}

type env struct {
	t       *testing.T
	st      *store.Store
	svc     *browser.Service
	ask     *asker
	callers callers
	url     string
	a, b    uuid.UUID // two Agents with Chrome on
}

func newEnv(t *testing.T) *env {
	t.Helper()
	ctx := context.Background()
	st := sqlitetest.NewStore(t)
	dc, err := st.EnsureDefaults(ctx, "Org", "Project")
	if err != nil {
		t.Fatal(err)
	}
	mk := func(name, provider string) uuid.UUID {
		a, err := st.CreateAgentWithSettings(ctx, store.ProjectScope(dc.Project.ID), name, provider, "m", "", nil, nil, store.AgentSettings{ChromeAccess: true})
		if err != nil {
			t.Fatal(err)
		}
		return a.ID
	}
	e := &env{t: t, st: st, ask: &asker{}, callers: callers{}}
	e.a, e.b = mk("leader", "claude-code"), mk("helper", "codex-cli")
	run := uuid.New()
	e.callers[e.a] = browser.Caller{Mode: executor.ModeSupervised, Runtime: "claude-code", RunID: run, Chrome: true}
	e.callers[e.b] = browser.Caller{Mode: executor.ModeSupervised, Runtime: "codex", RunID: uuid.New(), Chrome: true}
	e.svc = &browser.Service{Store: st, Callers: e.callers, Asker: e.ask, Key: key, Folder: "/tmp/ext", Bundled: "0.4.0", CallTimeout: 5 * time.Second}
	srv := httptest.NewServer(serveExtension(t, e.svc))
	t.Cleanup(srv.Close)
	e.url = "ws" + strings.TrimPrefix(srv.URL, "http") + browser.ConnectPath
	return e
}

// serveExtension is svc's extension endpoint for a test's server; make it after the test's store. A test may end right
// after an action while the server still handles what the extension sent after it: the list of tabs that follows a
// change, whose new tab the server may look up in the test database. httptest.Server.Close does not wait for that (the
// WebSocket was taken over from it), so the test's database could close, and its folder be removed, under the lookup
// ("TempDir RemoveAll cleanup: directory not empty"). As the test ends, after the extensions it connected were closed
// (their cleanups, made later, run first) and before its database closes, this waits until the server let go of each
// connection.
func serveExtension(t *testing.T, svc *browser.Service) http.HandlerFunc {
	t.Helper()
	var (
		mu      sync.Mutex
		ended   bool
		serving sync.WaitGroup
	)
	t.Cleanup(func() {
		mu.Lock()
		ended = true
		mu.Unlock()
		let := make(chan struct{})
		go func() {
			serving.Wait()
			close(let)
		}()
		select {
		case <-let:
		case <-time.After(10 * time.Second):
			t.Error("the server still served an extension connection 10 s after the test ended; close every extension the test connects")
		}
	})
	return func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		if ended {
			mu.Unlock()
			http.Error(w, "The test has ended.", http.StatusServiceUnavailable)
			return
		}
		serving.Add(1)
		mu.Unlock()
		defer serving.Done()
		svc.ServeExtension(w, r)
	}
}

func (e *env) connect(o browsertest.Options) *browsertest.Extension {
	e.t.Helper()
	if o.Key == "" {
		o.Key = key
	}
	x, err := browsertest.Connect(e.url, o)
	if err != nil {
		e.t.Fatal(err)
	}
	e.t.Cleanup(x.Close)
	if x.Welcome.Type == "welcome" {
		e.waitConnected(true)
	}
	return x
}

func (e *env) waitConnected(want bool) {
	e.t.Helper()
	deadline := time.Now().Add(5 * time.Second)
	for time.Now().Before(deadline) {
		st, err := e.svc.State(context.Background())
		if err != nil {
			e.t.Fatal(err)
		}
		if st.Extension.Connected == want {
			return
		}
		time.Sleep(10 * time.Millisecond)
	}
	e.t.Fatalf("extension connected never became %v", want)
}

func (e *env) run(who uuid.UUID, tool, input string) apitypes.BrowserActionResult {
	e.t.Helper()
	res, err := e.svc.Run(context.Background(), browser.Who{Instance: who, Agent: who}, tool, json.RawMessage(input))
	if err != nil {
		e.t.Fatalf("%s %s: %v", tool, input, err)
	}
	return res
}

func text(r apitypes.BrowserActionResult) string {
	var parts []string
	for _, c := range r.Content {
		if c.Type == "text" {
			parts = append(parts, c.Text)
		}
	}
	return strings.Join(parts, "\n")
}

// open opens a tab for an instance and returns its id.
func (e *env) open(who uuid.UUID, url string) int {
	e.t.Helper()
	res := e.run(who, "tabs_create", `{"url":"`+url+`"}`)
	if res.IsError {
		e.t.Fatalf("tabs_create: %s", text(res))
	}
	st, _ := e.svc.State(context.Background())
	for _, tab := range st.Tabs {
		if tab.URL == url && tab.AgentID == who {
			return tab.TabID
		}
	}
	e.t.Fatalf("no tab for %s in %+v", url, st.Tabs)
	return 0
}

func TestOnlyTheExtensionWithTheKeyConnects(t *testing.T) {
	e := newEnv(t)
	wrong := e.connect(browsertest.Options{Key: "another key"})
	if wrong.Welcome.Type != "refused" || !strings.Contains(wrong.Welcome.Error, "key") {
		t.Fatalf("wrong key: %+v", wrong.Welcome)
	}
	if _, err := browsertest.Connect(e.url, browsertest.Options{Origin: "https://evil.example", Key: key}); err == nil || !strings.Contains(err.Error(), "403") {
		t.Fatalf("a web page origin: %v, want 403", err)
	}
	ok := e.connect(browsertest.Options{})
	if ok.Welcome.Type != "welcome" || ok.Welcome.BundledVersion != "0.4.0" {
		t.Fatalf("right key: %+v", ok.Welcome)
	}
	if err := ok.Ping(); err != nil {
		t.Fatal(err)
	}
	deadline := time.Now().Add(5 * time.Second)
	for ok.Pongs() == 0 && time.Now().Before(deadline) {
		time.Sleep(10 * time.Millisecond)
	}
	if ok.Pongs() != 1 {
		t.Fatal("no pong for a ping")
	}
	st, _ := e.svc.State(context.Background())
	if !st.Extension.Connected || *st.Extension.Version != "0.0.1" || *st.Extension.Chrome != "158.0.0.0" || *st.Folder != "/tmp/ext" || *st.Extension.BundledVersion != "0.4.0" {
		t.Fatalf("state: %+v", st.Extension)
	}
	ok.Close()
	e.waitConnected(false)
}

func TestWithoutTheExtensionTheToolSaysSo(t *testing.T) {
	e := newEnv(t)
	res := e.run(e.a, "tabs_create", `{"url":"https://example.com"}`)
	if !res.IsError || !strings.Contains(text(res), "extension is not connected") {
		t.Fatalf("%+v", res)
	}
	if e.ask.count() != 0 {
		t.Fatal("asked although nothing could happen")
	}
	// Waiting needs no browser.
	if res := e.run(e.a, "wait", `{"seconds":0.01}`); res.IsError {
		t.Fatalf("wait: %+v", res)
	}
}

func TestAnAgentWithoutChromeOrWithBadInputIsRefused(t *testing.T) {
	e := newEnv(t)
	e.connect(browsertest.Options{})
	off := uuid.New()
	e.callers[off] = browser.Caller{Mode: executor.ModeFull, Chrome: false}
	_, err := e.svc.Run(context.Background(), browser.Who{Instance: off, Agent: off}, "tabs_list", nil)
	if ae, ok := apperr.As(err); !ok || ae.Status != 403 {
		t.Fatalf("chrome off: %v", err)
	}
	_, err = e.svc.Run(context.Background(), browser.Who{Instance: uuid.New()}, "tabs_list", nil)
	if ae, ok := apperr.As(err); !ok || ae.Status != 403 {
		t.Fatalf("no such process: %v", err)
	}
	_, err = e.svc.Run(context.Background(), browser.Who{Instance: e.a, Agent: e.a}, "tabs_create", json.RawMessage(`{"url":"file:///etc/hosts"}`))
	if ae, ok := apperr.As(err); !ok || ae.Status != 422 {
		t.Fatalf("file address: %v", err)
	}
}

func TestAnInstanceUsesOnlyItsOwnTabs(t *testing.T) {
	e := newEnv(t)
	x := e.connect(browsertest.Options{})
	tab := e.open(e.a, "https://example.com/a")
	if got := text(e.run(e.a, "tabs_list", `{}`)); !strings.Contains(got, "https://example.com/a") {
		t.Fatalf("tabs_list: %s", got)
	}
	if got := text(e.run(e.b, "tabs_list", `{}`)); !strings.Contains(got, "no tabs") {
		t.Fatalf("the other Agent's tabs_list: %s", got)
	}
	res := e.run(e.b, "read_page", `{"tabId":`+itoa(tab)+`}`)
	if !res.IsError || !strings.Contains(text(res), "not one of your tabs") {
		t.Fatalf("the other Agent reading: %+v", res)
	}
	// A tab the person opened is not in the group's table at all.
	res = e.run(e.a, "click", `{"tabId":7,"x":1,"y":1}`)
	if !res.IsError || !strings.Contains(text(res), "not one of your tabs") {
		t.Fatalf("the person's tab: %+v", res)
	}
	for _, c := range x.Calls() {
		if c.Method == "read_page" || c.Method == "click" {
			t.Fatalf("a refused call reached the browser: %+v", c)
		}
	}
	if got := text(e.run(e.a, "read_page", `{"tabId":`+itoa(tab)+`}`)); got != "read_page of https://example.com/a" {
		t.Fatalf("own read_page: %q", got)
	}
}

func TestReadingNeverAsksActingAsksOnePerAction(t *testing.T) {
	e := newEnv(t)
	x := e.connect(browsertest.Options{})
	e.callers[e.a] = browser.Caller{Mode: executor.ModeAuto, Runtime: "claude-code", RunID: e.callers[e.a].RunID, Chrome: true}
	tab := e.open(e.a, "https://shop.example/cart")
	if e.ask.count() != 1 {
		t.Fatalf("opening a page asked %d times", e.ask.count())
	}
	first := e.ask.last()
	if first.Title != "Chrome: open https://shop.example/cart" || first.Browser.Action != "open" || first.Browser.Site != "shop.example" ||
		first.AgentID != e.a || first.RunID != e.callers[e.a].RunID || first.Kind != executor.PermissionTool {
		t.Fatalf("open asked %+v %+v", first, first.Browser)
	}
	for _, read := range []string{"read_page", "get_page_text", "screenshot"} {
		e.run(e.a, read, `{"tabId":`+itoa(tab)+`}`)
	}
	e.run(e.a, "find", `{"tabId":`+itoa(tab)+`,"text":"Pay"}`)
	e.run(e.a, "scroll", `{"tabId":`+itoa(tab)+`,"direction":"down"}`)
	e.run(e.a, "wait", `{"tabId":`+itoa(tab)+`,"text":"Paid"}`)
	if e.ask.count() != 1 {
		t.Fatalf("reading asked: %d", e.ask.count())
	}
	x.Name("e7", "Pay now")
	e.ask.answer = func(executor.PermissionAsk) executor.PermissionAnswer {
		return executor.PermissionAnswer{Reason: "not with my card"}
	}
	res := e.run(e.a, "click", `{"tabId":`+itoa(tab)+`,"ref":"e7"}`)
	if !res.IsError || !strings.Contains(text(res), "not with my card") {
		t.Fatalf("refused click: %+v", res)
	}
	q := e.ask.last()
	if q.Title != `Chrome: click button "Pay now" on shop.example` || q.Browser.Target != "Pay now" || q.Browser.Action != "click" ||
		q.Browser.PageTitle != "Page https://shop.example/cart" || !strings.Contains(q.Detail, `click ref=e7 button "Pay now"`) {
		t.Fatalf("click asked %+v %+v", q, q.Browser)
	}
	for _, c := range x.Calls() {
		if c.Method == "click" {
			t.Fatal("a refused click reached the browser")
		}
	}
	e.ask.answer = nil
	before := e.ask.count()
	if res := e.run(e.a, "type", `{"tabId":`+itoa(tab)+`,"ref":"e7","text":"hi"}`); res.IsError {
		t.Fatalf("type: %+v", res)
	}
	e.run(e.a, "press_key", `{"tabId":`+itoa(tab)+`,"key":"Enter"}`)
	if e.ask.count() != before+2 {
		t.Fatalf("type and press_key asked %d times", e.ask.count()-before)
	}
	// An element that is not there is said before anyone is asked.
	before = e.ask.count()
	if res := e.run(e.a, "click", `{"tabId":`+itoa(tab)+`,"ref":"e99"}`); !res.IsError || !strings.Contains(text(res), "no element e99") {
		t.Fatalf("missing element: %+v", res)
	}
	if e.ask.count() != before {
		t.Fatal("asked about an element that is not there")
	}
}

func TestAllowOnThisSiteStopsTheQuestionsForThatSite(t *testing.T) {
	e := newEnv(t)
	x := e.connect(browsertest.Options{})
	x.Name("e1", "Publish")
	tab := e.open(e.a, "https://creator.example/publish")
	if _, err := e.st.GrantBrowserSite(context.Background(), e.a, "creator.example"); err != nil {
		t.Fatal(err)
	}
	before := e.ask.count()
	e.run(e.a, "click", `{"tabId":`+itoa(tab)+`,"ref":"e1"}`)
	e.run(e.a, "navigate", `{"tabId":`+itoa(tab)+`,"url":"https://creator.example/drafts"}`)
	if e.ask.count() != before {
		t.Fatalf("asked on an allowed site: %d", e.ask.count()-before)
	}
	// The grant is the Agent's: another Agent on the same site is still asked.
	other := e.open(e.b, "https://creator.example/b")
	before = e.ask.count()
	e.run(e.b, "click", `{"tabId":`+itoa(other)+`,"ref":"e1"}`)
	if e.ask.count() != before+1 {
		t.Fatal("another Agent's click was not asked")
	}
	// Another site is asked again.
	before = e.ask.count()
	e.run(e.a, "navigate", `{"tabId":`+itoa(tab)+`,"url":"https://mail.example/"}`)
	if e.ask.count() != before+1 || e.ask.last().Browser.Site != "mail.example" {
		t.Fatalf("going to another site: %d asks", e.ask.count()-before)
	}
	st, _ := e.svc.State(context.Background())
	if len(st.SiteGrants) != 1 || st.SiteGrants[0].Site != "creator.example" || st.SiteGrants[0].AgentName != "leader" {
		t.Fatalf("grants: %+v", st.SiteGrants)
	}
	if err := e.svc.RevokeGrant(context.Background(), st.SiteGrants[0].ID); err != nil {
		t.Fatal(err)
	}
	before = e.ask.count()
	e.run(e.a, "press_key", `{"tabId":`+itoa(tab)+`,"key":"Enter"}`)
	if e.ask.count() != before+1 {
		t.Fatal("not asked after the grant was revoked")
	}
}

func TestFullModeAsksNothing(t *testing.T) {
	e := newEnv(t)
	x := e.connect(browsertest.Options{})
	e.callers[e.a] = browser.Caller{Mode: executor.ModeFull, Runtime: "claude-code", Chrome: true}
	tab := e.open(e.a, "https://example.com")
	x.Name("e1", "Go")
	e.run(e.a, "click", `{"tabId":`+itoa(tab)+`,"ref":"e1"}`)
	e.run(e.a, "tabs_close", `{"tabId":`+itoa(tab)+`}`)
	if e.ask.count() != 0 {
		t.Fatalf("full mode asked %d times", e.ask.count())
	}
	if len(x.Tabs()) != 0 {
		t.Fatalf("tab not closed: %+v", x.Tabs())
	}
	if st, _ := e.svc.State(context.Background()); len(st.Tabs) != 0 {
		t.Fatalf("closed tab still listed: %+v", st.Tabs)
	}
}

func TestStopAllClosesTheGroupAndEndsCallsInProgress(t *testing.T) {
	e := newEnv(t)
	x := e.connect(browsertest.Options{})
	e.callers[e.a] = browser.Caller{Mode: executor.ModeFull, Chrome: true}
	tab := e.open(e.a, "https://example.com")
	e.open(e.b, "https://example.org")
	release := x.Hold("get_page_text")
	defer release()
	done := make(chan apitypes.BrowserActionResult, 1)
	go func() { done <- e.run(e.a, "get_page_text", `{"tabId":`+itoa(tab)+`}`) }()
	waitFor(t, func() bool { return len(x.Calls()) > 0 && x.Calls()[len(x.Calls())-1].Method == "get_page_text" })
	if err := e.svc.Stop(context.Background()); err != nil {
		t.Fatal(err)
	}
	select {
	case res := <-done:
		if !res.IsError || !strings.Contains(text(res), "stopped") {
			t.Fatalf("call in progress: %+v", res)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("the call in progress did not end")
	}
	if len(x.Tabs()) != 0 {
		t.Fatalf("tabs left: %+v", x.Tabs())
	}
	if st, _ := e.svc.State(context.Background()); len(st.Tabs) != 0 {
		t.Fatalf("state tabs: %+v", st.Tabs)
	}
}

// roundTrip returns once the server has read everything the extension sent before (it reads in order and answers a
// ping).
func roundTrip(t *testing.T, x *browsertest.Extension) {
	t.Helper()
	n := x.Pongs()
	if err := x.Ping(); err != nil {
		t.Fatal(err)
	}
	waitFor(t, func() bool { return x.Pongs() > n })
}

// stopWhile runs Stop all while the extension holds close_all (release lets it go on: from Hold, nothing is closed
// yet; from HoldResult, the tabs are closed and only the answer waits) and the list of tabs it sends after closing;
// meanwhile runs in between. The extension's answer says which Agent tabs are left: Stop answers with them at once,
// the list after closing still held (it may not come for long: a page that keeps changing delays it). From an older
// extension (OldAnswers), whose answer says nothing, Stop must not answer before that list. It returns the tabs Stop
// answered with.
func stopWhile(t *testing.T, e *env, x *browsertest.Extension, old bool, release func(), meanwhile func()) []apitypes.BrowserTab {
	t.Helper()
	list := x.Hold(browsertest.HeldTabs)
	defer list()
	stopped := make(chan error, 1)
	go func() { stopped <- e.svc.Stop(context.Background()) }()
	waitFor(t, func() bool { c := x.Calls(); return len(c) > 0 && c[len(c)-1].Method == "close_all" })
	meanwhile()
	release()
	if old {
		select {
		case err := <-stopped:
			st, _ := e.svc.State(context.Background())
			t.Fatalf("Stop answered before the extension's list after closing (%v), with %+v", err, st.Tabs)
		case <-time.After(300 * time.Millisecond):
		}
		list()
	}
	select {
	case err := <-stopped:
		if err != nil {
			t.Fatal(err)
		}
	case <-time.After(2 * time.Second):
		t.Fatal("Stop did not answer")
	}
	st, err := e.svc.State(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	return st.Tabs
}

// eachExtension runs a Stop test with an extension that answers close_all with the tabs left and with an older one.
func eachExtension(t *testing.T, test func(t *testing.T, old bool)) {
	t.Run("answer lists the tabs", func(t *testing.T) { test(t, false) })
	t.Run("older extension", func(t *testing.T) { test(t, true) })
}

// A list of tabs the extension sent before it closed them can come in after Stop forgot the tabs: Stop answers with
// what the extension has after closing, so they are not listed.
func TestStopAllForgetsTabsListedAgainWhileClosing(t *testing.T) {
	eachExtension(t, func(t *testing.T, old bool) {
		e := newEnv(t)
		x := e.connect(browsertest.Options{OldAnswers: old})
		e.open(e.a, "https://example.com")
		tabs := stopWhile(t, e, x, old, x.Hold("close_all"), func() {
			if err := x.ReportTabs(); err != nil { // sent before it closed them
				t.Fatal(err)
			}
		})
		if len(x.Tabs()) != 0 || len(tabs) != 0 {
			t.Fatalf("extension %+v, Stop answered %+v", x.Tabs(), tabs)
		}
	})
}

// A tab an Agent opens after Stop began but before the extension started closing is closed with the others, and not
// listed.
func TestStopAllForgetsATabOpenedBeforeTheExtensionClosed(t *testing.T) {
	eachExtension(t, func(t *testing.T, old bool) {
		e := newEnv(t)
		x := e.connect(browsertest.Options{OldAnswers: old})
		e.open(e.a, "https://example.com")
		tabs := stopWhile(t, e, x, old, x.Hold("close_all"), func() {
			if res := e.run(e.a, "tabs_create", `{"url":"https://example.org/"}`); res.IsError {
				t.Fatalf("tabs_create: %s", text(res))
			}
		})
		if len(x.Tabs()) != 0 || len(tabs) != 0 {
			t.Fatalf("extension %+v, Stop answered %+v", x.Tabs(), tabs)
		}
	})
}

// A tab the person hands over to an Agent after the extension closed the others (its answer still on the way) is not
// one Stop closed: it stays, and stays listed.
func TestStopAllKeepsATabHandedOverWhileClosing(t *testing.T) {
	eachExtension(t, func(t *testing.T, old bool) {
		e := newEnv(t)
		x := e.connect(browsertest.Options{OldAnswers: old})
		e.open(e.a, "https://example.com")
		tabs := stopWhile(t, e, x, old, x.HoldResult("close_all"), func() {
			if a, err := x.HandOver(77, e.a.String(), "https://mail.example/", "Mail"); err != nil || a.Error != "" {
				t.Fatalf("hand over: %+v %v", a, err)
			}
		})
		if got := x.Tabs(); len(got) != 1 || !got[77].Handed {
			t.Fatalf("the extension's tabs: %+v", got)
		}
		if len(tabs) != 1 || tabs[0].TabID != 77 || !tabs[0].HandedOver {
			t.Fatalf("Stop answered with: %+v", tabs)
		}
	})
}

// The same tab handed over again after Stop gave it back (its answer still on the way) is the Agent's again: Stop
// lists it.
func TestStopAllListsATabHandedOverAgainWhileClosing(t *testing.T) {
	eachExtension(t, func(t *testing.T, old bool) {
		e := newEnv(t)
		x := e.connect(browsertest.Options{OldAnswers: old})
		if a, err := x.HandOver(77, e.a.String(), "https://mail.example/", "Mail"); err != nil || a.Error != "" {
			t.Fatalf("hand over: %+v %v", a, err)
		}
		roundTrip(t, x) // the list the hand-over sent is in before the stop
		tabs := stopWhile(t, e, x, old, x.HoldResult("close_all"), func() {
			if r := x.Released(); len(r) != 1 || r[0] != 77 {
				t.Fatalf("not given back: %v", r)
			}
			if a, err := x.HandOver(77, e.a.String(), "https://mail.example/", "Mail"); err != nil || a.Error != "" {
				t.Fatalf("hand over again: %+v %v", a, err)
			}
		})
		if got := x.Tabs(); len(got) != 1 || !got[77].Handed {
			t.Fatalf("the extension's tabs: %+v", got)
		}
		if len(tabs) != 1 || tabs[0].TabID != 77 || !tabs[0].HandedOver {
			t.Fatalf("Stop answered with: %+v", tabs)
		}
	})
}

// When the extension disconnects after Stop all was sent and before it said which Agent tabs it has left (before its
// answer, or before the list an older extension sends after it), Stop says it did not confirm, at once, and does not
// answer with a list from before (one it sent before closing listed the tabs again): the tabs Loop Now remembered are
// forgotten, as without an extension. Stop all again, with no extension connected, answers.
func TestStopAllWhenTheExtensionGoesAwayFirstIsUnconfirmed(t *testing.T) {
	for _, tc := range []struct {
		name          string
		old, answered bool
	}{
		{"before its answer", false, false},
		{"older extension, before its answer", true, false},
		{"older extension, after its answer, before its list", true, true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			e := newEnv(t)
			x := e.connect(browsertest.Options{OldAnswers: tc.old})
			e.open(e.a, "https://example.com")
			defer x.Hold(browsertest.HeldTabs)()
			release := x.Hold("close_all")
			defer release()
			stopped := make(chan error, 1)
			go func() { stopped <- e.svc.Stop(context.Background()) }()
			waitFor(t, func() bool { c := x.Calls(); return len(c) > 0 && c[len(c)-1].Method == "close_all" })
			if err := x.ReportTabs(); err != nil { // sent before it closed them
				t.Fatal(err)
			}
			roundTrip(t, x)
			if tc.answered {
				release() // it closes them and answers; the list after it is held
				waitFor(t, func() bool { return x.Answered("close_all") == 1 })
				roundTrip(t, x) // the answer is in
			}
			x.Close()
			select {
			case err := <-stopped:
				if !apperr.Is(err, apperr.CodeBrowserStopUnconfirmed) {
					st, _ := e.svc.State(context.Background())
					t.Fatalf("Stop answered %v with the tabs %+v, the extension gone", err, st.Tabs)
				}
			case <-time.After(3 * time.Second):
				t.Fatal("Stop waited for an extension that is gone")
			}
			if st, _ := e.svc.State(context.Background()); st.Extension.Connected || len(st.Tabs) != 0 {
				t.Fatalf("after Stop all, the extension gone: connected %v, tabs %+v", st.Extension.Connected, st.Tabs)
			}
			if err := e.svc.Stop(context.Background()); err != nil {
				t.Fatalf("Stop all again, no extension: %v", err)
			}
		})
	}
}

// An extension older than 0.3.1 answers close_all with nothing and lists its tabs only once they have not changed for
// a moment: while a page in one of its tabs keeps changing, no list comes. Stop must not answer as if the list Loop Now
// had were the state after stopping (a tab handed over and taken back meanwhile is still on it): it says the extension
// did not confirm, and the tabs follow once the extension lists them.
func TestStopAllWithNoListFromAnOlderExtensionIsUnconfirmed(t *testing.T) {
	e := newEnv(t)
	e.svc.ListWait = 300 * time.Millisecond
	x := e.connect(browsertest.Options{OldAnswers: true})
	e.open(e.a, "https://example.com")
	roundTrip(t, x)
	busy := x.Busy()
	defer busy()
	release := x.HoldResult("close_all")
	stopped := make(chan error, 1)
	go func() { stopped <- e.svc.Stop(context.Background()) }()
	waitFor(t, func() bool { c := x.Calls(); return len(c) > 0 && c[len(c)-1].Method == "close_all" })
	if a, err := x.HandOver(77, e.a.String(), "https://mail.example/", "Mail"); err != nil || a.Error != "" {
		t.Fatalf("hand over: %+v %v", a, err)
	}
	if err := x.TakeBackByHand(77); err != nil {
		t.Fatal(err)
	}
	release()
	var err error
	select {
	case err = <-stopped:
	case <-time.After(5 * time.Second):
		t.Fatal("Stop did not answer")
	}
	if !apperr.Is(err, apperr.CodeBrowserStopUnconfirmed) {
		st, _ := e.svc.State(context.Background())
		t.Fatalf("Stop answered %v with the tabs %+v; the extension has %+v", err, st.Tabs, x.Tabs())
	}
	busy()
	waitFor(t, func() bool { st, _ := e.svc.State(context.Background()); return len(st.Tabs) == 0 })
}

// Stop does not answer as if the tabs were closed when the extension never answers close_all.
func TestStopAllThatTheExtensionDoesNotAnswerIsUnconfirmed(t *testing.T) {
	e := newEnv(t)
	x := e.connect(browsertest.Options{})
	e.open(e.a, "https://example.com")
	e.svc.CallTimeout = 300 * time.Millisecond
	defer x.Hold("close_all")()
	if err := e.svc.Stop(context.Background()); !apperr.Is(err, apperr.CodeBrowserStopUnconfirmed) {
		st, _ := e.svc.State(context.Background())
		t.Fatalf("Stop answered %v with the tabs %+v; the extension has %+v", err, st.Tabs, x.Tabs())
	}
}

// When the reply ends while an action waits for the person, the request is cancelled as the reply ending, even if the
// CLI never cancels its tool call.
func TestTheReplyEndingEndsAWaitingAction(t *testing.T) {
	e := newEnv(t)
	x := e.connect(browsertest.Options{})
	tab := e.open(e.a, "https://example.com/")
	x.Name("e1", "Buy")
	done := make(chan struct{})
	e.callers[e.a] = browser.Caller{Mode: executor.ModeSupervised, Runtime: "claude-code", RunID: e.callers[e.a].RunID, Chrome: true, Done: done}
	asked := make(chan struct{}, 1)
	reason := make(chan string, 1)
	over := make(chan struct{}) // closed when the test ends, so the request ends even if the action never cancels it
	e.svc.Asker = askerFunc(func(ctx context.Context, q executor.PermissionAsk) executor.PermissionAnswer {
		select {
		case asked <- struct{}{}:
		default:
		}
		select {
		case <-ctx.Done():
			reason <- executor.CancelReason(ctx)
		case <-over:
		}
		return executor.PermissionAnswer{}
	})
	out := make(chan apitypes.BrowserActionResult, 1)
	ended := make(chan struct{})
	defer waitEnded(t, ended)
	defer close(over)
	go func() {
		defer close(ended)
		out <- e.run(e.a, "click", `{"tabId":`+itoa(tab)+`,"ref":"e1"}`)
	}()
	// The reply ends only once the person is being asked; ending it earlier is the case of the next test.
	select {
	case <-asked:
	case res := <-out:
		t.Fatalf("the action ended before asking the person: %+v", res)
	case <-time.After(10 * time.Second):
		t.Fatal("the action never asked the person")
	}
	close(done)
	select {
	case res := <-out:
		if !res.IsError || !strings.Contains(text(res), "reply ended") {
			t.Fatalf("%+v", res)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("the action kept waiting after the reply ended")
	}
	select {
	case r := <-reason:
		if r != "reply_ended" {
			t.Fatalf("cancelled as %q", r)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("the request to the person was never cancelled")
	}
	for _, c := range x.Calls() {
		if c.Method == "click" {
			t.Fatal("the click ran")
		}
	}
}

// When the reply ends before the action gets to ask the person (here while the browser describes the element), the
// action ends with the reply and nobody is asked.
func TestTheReplyEndingBeforeTheAskEndsTheAction(t *testing.T) {
	e := newEnv(t)
	x := e.connect(browsertest.Options{})
	tab := e.open(e.a, "https://example.com/")
	x.Name("e1", "Buy")
	done := make(chan struct{})
	e.callers[e.a] = browser.Caller{Mode: executor.ModeSupervised, Runtime: "claude-code", RunID: e.callers[e.a].RunID, Chrome: true, Done: done}
	asks := e.ask.count()
	out := make(chan apitypes.BrowserActionResult, 1)
	ended := make(chan struct{})
	defer waitEnded(t, ended)
	release := x.Hold("describe")
	defer release()
	go func() {
		defer close(ended)
		out <- e.run(e.a, "click", `{"tabId":`+itoa(tab)+`,"ref":"e1"}`)
	}()
	waitFor(t, func() bool { calls := x.Calls(); return len(calls) > 0 && calls[len(calls)-1].Method == "describe" })
	close(done)
	select {
	case res := <-out:
		if !res.IsError || !strings.Contains(text(res), "reply ended") {
			t.Fatalf("%+v", res)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("the action kept waiting after the reply ended")
	}
	if n := e.ask.count() - asks; n != 0 {
		t.Fatalf("the person was asked %d times after the reply ended", n)
	}
	for _, c := range x.Calls() {
		if c.Method == "click" {
			t.Fatal("the click ran")
		}
	}
}

// waitEnded waits, as a test ends, for an action the test started to end, so that a failing test leaves nothing
// running.
func waitEnded(t *testing.T, ended <-chan struct{}) {
	t.Helper()
	select {
	case <-ended:
	case <-time.After(10 * time.Second):
		t.Error("the action was still running when the test ended")
	}
}

type askerFunc func(ctx context.Context, q executor.PermissionAsk) executor.PermissionAnswer

func (f askerFunc) AskPermission(ctx context.Context, q executor.PermissionAsk) executor.PermissionAnswer {
	return f(ctx, q)
}

// A screenshot is kept with its tool call in the run record when the CLI said which call it is; without the id
// nothing is kept.
func TestAScreenshotIsKeptWithItsToolCall(t *testing.T) {
	e := newEnv(t)
	e.connect(browsertest.Options{})
	ctx := context.Background()
	_, run, err := e.st.InsertMessageAndRun(ctx, store.NewRun{AgentID: e.a, RunID: uuid.Must(uuid.NewV7()), Text: "look", Start: true, InstanceID: uuid.Must(uuid.NewV7())})
	if err != nil {
		t.Fatal(err)
	}
	e.callers[e.a] = browser.Caller{Mode: executor.ModeFull, Runtime: "claude-code", RunID: run.ID, Chrome: true}
	tab := e.open(e.a, "https://example.com/")
	shot := func(id string) apitypes.BrowserActionResult {
		res, err := e.svc.Run(ctx, browser.Who{Instance: e.a, Agent: e.a, ToolCallID: id}, "screenshot", json.RawMessage(`{"tabId":`+itoa(tab)+`}`))
		if err != nil || res.IsError || len(res.Content) != 2 || res.Content[1].Type != "image" {
			t.Fatalf("screenshot: %+v %v", res, err)
		}
		return res
	}
	shot("")
	shot("toolu_1")
	images, err := e.st.RunToolImages(ctx, run.ID)
	if err != nil {
		t.Fatal(err)
	}
	if len(images) != 1 || images[0].ToolCallID != "toolu_1" || images[0].MimeType != "image/jpeg" || *images[0].Width != 2 || *images[0].Height != 3 {
		t.Fatalf("kept: %+v", images)
	}
	_, data, err := e.st.ToolImageData(ctx, images[0].ID)
	if err != nil || string(data) != "jpeg" {
		t.Fatalf("data %q %v", data, err)
	}
}

// Without an id from the CLI (Antigravity and Grok give none), a screenshot is kept with the reply's one open call of
// the screenshot tool; none or more than one, and it is not kept.
func TestAScreenshotWithoutAnIDGoesWithTheOpenScreenshotCall(t *testing.T) {
	e := newEnv(t)
	e.connect(browsertest.Options{})
	ctx := context.Background()
	_, run, err := e.st.InsertMessageAndRun(ctx, store.NewRun{AgentID: e.a, RunID: uuid.Must(uuid.NewV7()), Text: "look", Start: true, InstanceID: uuid.Must(uuid.NewV7())})
	if err != nil {
		t.Fatal(err)
	}
	open := ""
	var asked []string
	e.callers[e.a] = browser.Caller{Mode: executor.ModeFull, Runtime: "antigravity", RunID: run.ID, Chrome: true,
		OpenToolCall: func(tool string) string { asked = append(asked, tool); return open }}
	tab := e.open(e.a, "https://example.com/")
	shot := func() {
		t.Helper()
		if res, err := e.svc.Run(ctx, browser.Who{Instance: e.a, Agent: e.a}, "screenshot", json.RawMessage(`{"tabId":`+itoa(tab)+`}`)); err != nil || res.IsError {
			t.Fatalf("screenshot: %+v %v", res, err)
		}
	}
	shot()
	open = "call_6876"
	shot()
	images, err := e.st.RunToolImages(ctx, run.ID)
	if err != nil {
		t.Fatal(err)
	}
	if len(images) != 1 || images[0].ToolCallID != "call_6876" || len(asked) != 2 || asked[0] != "screenshot" {
		t.Fatalf("kept %+v, asked %v", images, asked)
	}
}

func TestReleaseClosesTheTabsOfAnInstanceThatEnded(t *testing.T) {
	e := newEnv(t)
	x := e.connect(browsertest.Options{})
	mine := e.open(e.a, "https://example.com/1")
	theirs := e.open(e.b, "https://example.com/2")
	e.svc.Release(e.a)
	waitFor(t, func() bool { _, ok := x.Tabs()[mine]; return !ok })
	if _, ok := x.Tabs()[theirs]; !ok {
		t.Fatal("another instance's tab was closed")
	}
	st, _ := e.svc.State(context.Background())
	if len(st.Tabs) != 1 || st.Tabs[0].TabID != theirs {
		t.Fatalf("state tabs: %+v", st.Tabs)
	}
}

// Like Stop: a list of tabs the extension sent before it closed an ended instance's tabs does not keep them listed.
func TestReleaseForgetsTabsListedAgainWhileClosing(t *testing.T) {
	e := newEnv(t)
	x := e.connect(browsertest.Options{})
	e.open(e.a, "https://example.com/1")
	theirs := e.open(e.b, "https://example.com/2")
	release := x.Hold("close_tabs")
	defer release()
	defer x.Hold(browsertest.HeldTabs)() // the list after closing comes later
	e.svc.Release(e.a)
	waitFor(t, func() bool { c := x.Calls(); return len(c) > 0 && c[len(c)-1].Method == "close_tabs" })
	if err := x.ReportTabs(); err != nil {
		t.Fatal(err)
	}
	waitFor(t, func() bool { st, _ := e.svc.State(context.Background()); return len(st.Tabs) == 2 }) // listed again
	release()
	waitFor(t, func() bool {
		st, _ := e.svc.State(context.Background())
		return len(st.Tabs) == 1 && st.Tabs[0].TabID == theirs
	})
}

func TestTheConsoleClosesOneTab(t *testing.T) {
	e := newEnv(t)
	x := e.connect(browsertest.Options{})
	tab := e.open(e.a, "https://example.com/1")
	if err := e.svc.CloseTab(context.Background(), 12345); !apperr.Is(err, apperr.CodeNotFound) {
		t.Fatalf("unknown tab: %v", err)
	}
	if err := e.svc.CloseTab(context.Background(), tab); err != nil {
		t.Fatal(err)
	}
	if len(x.Tabs()) != 0 {
		t.Fatalf("tab left: %+v", x.Tabs())
	}
	other := e.open(e.a, "https://example.com/2")
	x.Close()
	e.waitConnected(false)
	if err := e.svc.CloseTab(context.Background(), other); !apperr.Is(err, apperr.CodeBrowserNotConnected) {
		t.Fatalf("disconnected: %v", err)
	}
}

func TestAReconnectKeepsTheTabsOfLiveOwnersAndClosesTheRest(t *testing.T) {
	e := newEnv(t)
	gone := uuid.New()
	tabs := []browsertest.Tab{
		{TabID: 5, URL: "https://example.com/kept", Title: "Kept", Owner: e.a.String(), OpenedAt: time.Now().UnixMilli()},
		{TabID: 6, URL: "https://example.com/gone", Title: "Gone", Owner: gone.String()},
		{TabID: 7, URL: "https://example.com/bad", Title: "Bad", Owner: "not a uuid"},
	}
	x := e.connect(browsertest.Options{Tabs: tabs})
	if len(x.Welcome.Close) != 2 || x.Welcome.Close[0] != 6 || x.Welcome.Close[1] != 7 {
		t.Fatalf("close: %v", x.Welcome.Close)
	}
	st, _ := e.svc.State(context.Background())
	if len(st.Tabs) != 1 || st.Tabs[0].TabID != 5 || st.Tabs[0].AgentName != "leader" || st.Tabs[0].TaskID != nil {
		t.Fatalf("tabs: %+v", st.Tabs)
	}
	if got := text(e.run(e.a, "get_page_text", `{"tabId":5}`)); got != "get_page_text of https://example.com/kept" {
		t.Fatalf("kept tab: %q", got)
	}
	// A second connection replaces the first.
	y := e.connect(browsertest.Options{Tabs: []browsertest.Tab{tabs[0]}})
	select {
	case <-x.Done():
	case <-time.After(5 * time.Second):
		t.Fatal("the old connection was kept")
	}
	if y.Welcome.Type != "welcome" {
		t.Fatal(y.Welcome)
	}
}

func TestATabAnAgentPageOpensIsTheAgents(t *testing.T) {
	e := newEnv(t)
	x := e.connect(browsertest.Options{})
	opener := e.open(e.a, "https://example.com")
	popup, err := x.OpenByPage(opener, "https://example.com/popup")
	if err != nil {
		t.Fatal(err)
	}
	waitFor(t, func() bool {
		st, _ := e.svc.State(context.Background())
		return len(st.Tabs) == 2
	})
	if got := text(e.run(e.a, "read_page", `{"tabId":`+itoa(popup)+`}`)); got != "read_page of https://example.com/popup" {
		t.Fatalf("popup: %q", got)
	}
	if err := x.CloseByHand(popup); err != nil {
		t.Fatal(err)
	}
	waitFor(t, func() bool {
		st, _ := e.svc.State(context.Background())
		return len(st.Tabs) == 1
	})
}

func TestStateListsTheAgentsThatCanUseChrome(t *testing.T) {
	e := newEnv(t)
	ctx := context.Background()
	dc, _ := e.st.EnsureDefaults(ctx, "Org", "Project")
	if _, err := e.st.CreateAgentWithSettings(ctx, store.ProjectScope(dc.Project.ID), "grok-one", "grok-cli", "m", "", nil, nil, store.AgentSettings{ChromeAccess: true}); err != nil {
		t.Fatal(err)
	}
	if _, err := e.st.CreateAgent(ctx, store.ProjectScope(dc.Project.ID), "plain", "claude-code", "m", ""); err != nil {
		t.Fatal(err)
	}
	st, err := e.svc.State(ctx)
	if err != nil {
		t.Fatal(err)
	}
	var names []string
	for _, a := range st.Agents {
		names = append(names, a.Name+"/"+a.Runtime)
	}
	if strings.Join(names, ",") != "grok-one/grok,helper/codex,leader/claude-code" {
		t.Fatalf("agents: %v", names)
	}
}

// The extension's popup lists the Agents the person can hand a tab to: those whose Chrome switch is on, with their
// project and runtime.
func TestThePopupListsTheAgentsToHandATabTo(t *testing.T) {
	e := newEnv(t)
	ctx := context.Background()
	dc, _ := e.st.EnsureDefaults(ctx, "Org", "Project")
	if _, err := e.st.CreateAgent(ctx, store.ProjectScope(dc.Project.ID), "plain", "claude-code", "m", ""); err != nil {
		t.Fatal(err)
	}
	x := e.connect(browsertest.Options{})
	a, err := x.Request("agents", map[string]any{})
	if err != nil || a.Error != "" {
		t.Fatalf("%+v %v", a, err)
	}
	var got struct {
		Agents []struct {
			AgentID uuid.UUID `json:"agentId"`
			Name    string    `json:"name"`
			Project string    `json:"project"`
			Runtime string    `json:"runtime"`
		} `json:"agents"`
	}
	if err := json.Unmarshal(a.Result, &got); err != nil {
		t.Fatal(err)
	}
	if len(got.Agents) != 2 || got.Agents[0].Name != "helper" || got.Agents[0].Runtime != "Codex" || got.Agents[0].Project != "Project" ||
		got.Agents[1].AgentID != e.a || got.Agents[1].Runtime != "Claude Code" {
		t.Fatalf("agents: %+v", got.Agents)
	}
	if a, _ := x.Request("nonsense", nil); !strings.Contains(a.Error, "does not know") {
		t.Fatalf("unknown request: %+v", a)
	}
}

// The person hands one of their own tabs to an Agent from the popup: it becomes the Agent chat's, which can then read
// and act on it like its own; no other Agent can. Taking it back (from the console or the popup) gives it back: the
// tab stays open, the Agent no longer has it, and an action on it in progress ends.
func TestHandATabOverAndTakeItBack(t *testing.T) {
	e := newEnv(t)
	ctx := context.Background()
	x := e.connect(browsertest.Options{})
	a, err := x.HandOver(55, e.a.String(), "https://mail.example/inbox", "Inbox")
	if err != nil || a.Error != "" {
		t.Fatalf("hand over: %+v %v", a, err)
	}
	var label struct {
		Owner string `json:"owner"`
		Label struct {
			Agent string `json:"agent"`
		} `json:"label"`
	}
	if json.Unmarshal(a.Result, &label); label.Owner != e.a.String() || label.Label.Agent != "leader" {
		t.Fatalf("answer: %s", a.Result)
	}
	st, _ := e.svc.State(ctx)
	if len(st.Tabs) != 1 || st.Tabs[0].TabID != 55 || !st.Tabs[0].HandedOver || st.Tabs[0].AgentID != e.a || st.Tabs[0].Title != "Inbox" {
		t.Fatalf("state: %+v", st.Tabs)
	}
	if got := text(e.run(e.a, "tabs_list", `{}`)); !strings.Contains(got, "tabId 55") || !strings.Contains(got, "handed it to you") {
		t.Fatalf("tabs_list: %s", got)
	}
	if got := text(e.run(e.a, "read_page", `{"tabId":55}`)); got != "read_page of https://mail.example/inbox" {
		t.Fatalf("read: %q", got)
	}
	if res := e.run(e.b, "read_page", `{"tabId":55}`); !res.IsError {
		t.Fatalf("another Agent read it: %+v", res)
	}

	// What cannot be handed over.
	off, err := e.st.CreateAgent(ctx, store.ProjectScope(*mustProject(t, e)), "plain", "claude-code", "m", "")
	if err != nil {
		t.Fatal(err)
	}
	for _, c := range []struct {
		tab        int
		agent, url string
		want       string
	}{
		{55, e.b.String(), "https://mail.example/inbox", "already"},
		{56, off.ID.String(), "https://example.com/", "cannot use Chrome"},
		{56, uuid.New().String(), "https://example.com/", "cannot use Chrome"},
		{56, e.a.String(), "chrome://settings", "web pages"},
	} {
		if a, err := x.HandOver(c.tab, c.agent, c.url, "x"); err != nil || !strings.Contains(a.Error, c.want) {
			t.Fatalf("%+v: %+v %v", c, a, err)
		}
	}

	// Taking it back from the console ends an action in progress on it.
	release := x.Hold("click")
	defer release()
	done := make(chan apitypes.BrowserActionResult, 1)
	e.callers[e.a] = browser.Caller{Mode: executor.ModeFull, Runtime: "claude-code", RunID: e.callers[e.a].RunID, Chrome: true}
	go func() { done <- e.run(e.a, "click", `{"tabId":55,"x":1,"y":1}`) }()
	waitFor(t, func() bool {
		for _, c := range x.Calls() {
			if c.Method == "click" {
				return true
			}
		}
		return false
	})
	if err := e.svc.TakeBack(ctx, 55); err != nil {
		t.Fatal(err)
	}
	select {
	case res := <-done:
		if !res.IsError || !strings.Contains(text(res), "took the tab back") {
			t.Fatalf("the action in progress: %+v", res)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("the action in progress did not end")
	}
	if r := x.Released(); len(r) != 1 || r[0] != 55 {
		t.Fatalf("released: %v", r)
	}
	if st, _ := e.svc.State(ctx); len(st.Tabs) != 0 {
		t.Fatalf("still the Agent's: %+v", st.Tabs)
	}
	if res := e.run(e.a, "read_page", `{"tabId":55}`); !res.IsError {
		t.Fatalf("the Agent still reads it: %+v", res)
	}
	// Only a handed tab is taken back; the Agent's own tab is closed instead.
	own := e.open(e.a, "https://example.com/own")
	if err := e.svc.TakeBack(ctx, own); !apperr.Is(err, apperr.CodeNotFound) {
		t.Fatalf("own tab: %v", err)
	}
	if err := e.svc.TakeBack(ctx, 999); !apperr.Is(err, apperr.CodeNotFound) {
		t.Fatalf("unknown tab: %v", err)
	}
	// From the popup: the extension gives it back and says the tabs changed.
	if a, err := x.HandOver(57, e.a.String(), "https://docs.example/", "Docs"); err != nil || a.Error != "" {
		t.Fatalf("%+v %v", a, err)
	}
	if err := x.TakeBackByHand(57); err != nil {
		t.Fatal(err)
	}
	waitFor(t, func() bool { st, _ := e.svc.State(ctx); return len(st.Tabs) == 1 && st.Tabs[0].TabID == own })
	x.Close()
	e.waitConnected(false)
	if err := e.svc.TakeBack(ctx, own); !apperr.Is(err, apperr.CodeNotFound) {
		t.Fatalf("disconnected, own: %v", err)
	}
}

// An action waiting for the person's answer on a tab ends, and its card with it, when the tab leaves the Agent in the
// extension: the person took a handed tab back in the popup, or closed a tab by hand. (Taking it back from the console
// ends it the same way.)
func TestATabGoneInTheExtensionEndsTheActionWaitingOnIt(t *testing.T) {
	for _, c := range []struct {
		name string
		want string
		gone func(x *browsertest.Extension, tab int) error
	}{
		{"taken back in the popup", "took the tab back", func(x *browsertest.Extension, tab int) error { return x.TakeBackByHand(tab) }},
		{"closed by hand", "tab was closed", func(x *browsertest.Extension, tab int) error { return x.CloseByHand(tab) }},
	} {
		t.Run(c.name, func(t *testing.T) {
			e := newEnv(t)
			x := e.connect(browsertest.Options{})
			tab := 61
			if c.name == "closed by hand" {
				tab = e.open(e.a, "https://example.com/own")
			} else if a, err := x.HandOver(tab, e.a.String(), "https://mail.example/", "Mail"); err != nil || a.Error != "" {
				t.Fatalf("hand over: %+v %v", a, err)
			}
			asking := make(chan struct{}, 1)
			ended := make(chan error, 1)
			e.svc.Asker = askerFunc(func(ctx context.Context, q executor.PermissionAsk) executor.PermissionAnswer {
				asking <- struct{}{}
				<-ctx.Done()
				ended <- context.Cause(ctx)
				return executor.PermissionAnswer{}
			})
			done := make(chan apitypes.BrowserActionResult, 1)
			go func() { done <- e.run(e.a, "click", `{"tabId":`+itoa(tab)+`,"x":1,"y":1}`) }()
			select {
			case <-asking:
			case <-time.After(5 * time.Second):
				t.Fatal("the click was not asked about")
			}
			if err := c.gone(x, tab); err != nil {
				t.Fatal(err)
			}
			select {
			case res := <-done:
				if !res.IsError || !strings.Contains(text(res), c.want) {
					t.Fatalf("the waiting click: %+v", res)
				}
			case <-time.After(5 * time.Second):
				t.Fatal("the click still waits for its answer")
			}
			if err := <-ended; err == nil {
				t.Fatal("the card's wait was not ended")
			}
			for _, call := range x.Calls() {
				if call.Method == "click" {
					t.Fatal("the click ran")
				}
			}
		})
	}
	// The Agent's own tabs_close is not ended by the change it makes, even when the extension reports the tab gone
	// before it answers: its answer is the extension's (here the fake's, which no longer has the tab).
	e := newEnv(t)
	x := e.connect(browsertest.Options{})
	e.callers[e.a] = browser.Caller{Mode: executor.ModeFull, Runtime: "claude-code", RunID: e.callers[e.a].RunID, Chrome: true}
	tab := e.open(e.a, "https://example.com/own")
	release := x.Hold("tabs_close")
	done := make(chan apitypes.BrowserActionResult, 1)
	go func() { done <- e.run(e.a, "tabs_close", `{"tabId":`+itoa(tab)+`}`) }()
	waitFor(t, func() bool {
		for _, call := range x.Calls() {
			if call.Method == "tabs_close" {
				return true
			}
		}
		return false
	})
	if err := x.CloseByHand(tab); err != nil {
		t.Fatal(err)
	}
	time.Sleep(100 * time.Millisecond)
	release()
	if res := <-done; strings.Contains(text(res), "tab was closed") || !strings.Contains(text(res), "not one of your tabs") {
		t.Fatalf("tabs_close was ended by Loop Now: %+v", res)
	}
}

// A tab the person handed over is theirs: the Agent closing it, Stop all and the Agent's deletion give it back (it
// stays open) instead of closing it; tabs the Agent opened close as before. Closing it from the console closes it.
func TestAHandedTabIsGivenBackNotClosed(t *testing.T) {
	e := newEnv(t)
	ctx := context.Background()
	x := e.connect(browsertest.Options{})
	hand := func(id int) {
		t.Helper()
		if a, err := x.HandOver(id, e.a.String(), "https://mail.example/", "Mail"); err != nil || a.Error != "" {
			t.Fatalf("%+v %v", a, err)
		}
	}
	hand(60)
	res := e.run(e.a, "tabs_close", `{"tabId":60}`)
	if res.IsError || !strings.Contains(text(res), "gave tab 60 back") || e.ask.count() != 0 {
		t.Fatalf("tabs_close of a handed tab: %+v, %d asked", res, e.ask.count())
	}
	if r := x.Released(); len(r) != 1 || r[0] != 60 {
		t.Fatalf("released: %v", r)
	}
	for _, c := range x.Calls() {
		if c.Method == "tabs_close" {
			t.Fatal("a handed tab was closed")
		}
	}

	hand(61)
	own := e.open(e.a, "https://example.com/own")
	if err := e.svc.Stop(ctx); err != nil {
		t.Fatal(err)
	}
	if r := x.Released(); len(r) != 2 || r[1] != 61 || len(x.Tabs()) != 0 {
		t.Fatalf("stop all: released %v, left %v", r, x.Tabs())
	}

	hand(62)
	own = e.open(e.a, "https://example.com/own2")
	e.svc.Release(e.a)
	waitFor(t, func() bool { return len(x.Tabs()) == 0 })
	if r := x.Released(); len(r) != 3 || r[2] != 62 {
		t.Fatalf("release: %v", r)
	}
	var closed []int
	for _, c := range x.Calls() {
		if c.Method == "close_tabs" {
			for _, id := range c.Params["tabIds"].([]any) {
				closed = append(closed, int(id.(float64)))
			}
		}
	}
	if len(closed) != 1 || closed[0] != own {
		t.Fatalf("closed: %v", closed)
	}

	hand(63)
	if err := e.svc.CloseTab(ctx, 63); err != nil {
		t.Fatal(err)
	}
	if _, ok := x.Tabs()[63]; ok || len(x.Released()) != 3 {
		t.Fatalf("the console's close: %v %v", x.Tabs(), x.Released())
	}
}

// A reconnecting extension keeps a handed tab of a live owner as handed, and gives back (not closes) one whose owner
// is gone.
func TestAReconnectGivesBackHandedTabsOfOwnersThatAreGone(t *testing.T) {
	e := newEnv(t)
	x := e.connect(browsertest.Options{Tabs: []browsertest.Tab{
		{TabID: 8, URL: "https://mail.example/", Title: "Mail", Owner: e.a.String(), Handed: true},
		{TabID: 9, URL: "https://bank.example/", Title: "Bank", Owner: uuid.New().String(), Handed: true},
		{TabID: 10, URL: "https://example.com/", Title: "Gone", Owner: uuid.New().String()},
	}})
	if len(x.Welcome.Release) != 1 || x.Welcome.Release[0] != 9 || len(x.Welcome.Close) != 1 || x.Welcome.Close[0] != 10 {
		t.Fatalf("welcome: %+v", x.Welcome)
	}
	st, _ := e.svc.State(context.Background())
	if len(st.Tabs) != 1 || st.Tabs[0].TabID != 8 || !st.Tabs[0].HandedOver {
		t.Fatalf("tabs: %+v", st.Tabs)
	}
}

func mustProject(t *testing.T, e *env) *uuid.UUID {
	t.Helper()
	dc, err := e.st.EnsureDefaults(context.Background(), "Org", "Project")
	if err != nil {
		t.Fatal(err)
	}
	return &dc.Project.ID
}

func waitFor(t *testing.T, ok func() bool) {
	t.Helper()
	deadline := time.Now().Add(5 * time.Second)
	for !ok() {
		if time.Now().After(deadline) {
			t.Fatal("timed out")
		}
		time.Sleep(10 * time.Millisecond)
	}
}

func itoa(n int) string { b, _ := json.Marshal(n); return string(b) }

func TestTheStateSaysHowTheExtensionFoundTheServer(t *testing.T) {
	e := newEnv(t)
	e.svc.StoreURL = "https://chromewebstore.google.com/detail/abc"
	e.svc.NativeHost = func() apitypes.BrowserNativeHost {
		return apitypes.BrowserNativeHost{Installed: true, Browsers: []string{"Google Chrome"}}
	}
	st, _ := e.svc.State(context.Background())
	if st.Extension.Source != nil || st.StoreURL == nil || *st.StoreURL != e.svc.StoreURL || !st.NativeHost.Installed || st.NativeHost.Browsers[0] != "Google Chrome" {
		t.Fatalf("before connecting: %+v", st)
	}
	x := e.connect(browsertest.Options{Source: "nativeHost"})
	st, _ = e.svc.State(context.Background())
	if st.Extension.Source == nil || *st.Extension.Source != "nativeHost" {
		t.Fatalf("source: %v", st.Extension.Source)
	}
	x.Close()
	e.waitConnected(false)
	// An older extension says nothing; something unknown is not passed on.
	for _, src := range []string{"", "somewhere"} {
		x := e.connect(browsertest.Options{Source: src})
		st, _ = e.svc.State(context.Background())
		if st.Extension.Source != nil {
			t.Fatalf("%q: source %v", src, *st.Extension.Source)
		}
		x.Close()
		e.waitConnected(false)
	}
	// No store listing, no helper.
	e.svc.StoreURL, e.svc.NativeHost = "", nil
	st, _ = e.svc.State(context.Background())
	if st.StoreURL != nil || st.NativeHost.Installed || st.NativeHost.Browsers == nil {
		t.Fatalf("without: %+v", st)
	}
}

func pair(t *testing.T, url, origin, code string) (int, map[string]string) {
	t.Helper()
	req, _ := http.NewRequest(http.MethodPost, url, strings.NewReader(`{"code":`+string(mustJSON(code))+`}`))
	req.Header.Set("Content-Type", "application/json")
	if origin != "" {
		req.Header.Set("Origin", origin)
	}
	res, err := http.DefaultClient.Do(req)
	if err != nil {
		t.Fatal(err)
	}
	defer res.Body.Close()
	var out map[string]string
	_ = json.NewDecoder(res.Body).Decode(&out)
	return res.StatusCode, out
}

func mustJSON(v any) []byte { b, _ := json.Marshal(v); return b }

func TestAPairingCodeGivesTheKeyOnce(t *testing.T) {
	e := newEnv(t)
	e.svc.Server = "http://127.0.0.1:8780"
	now := time.Date(2026, 12, 2, 10, 0, 0, 0, time.UTC)
	e.svc.Now = func() time.Time { return now }
	srv := httptest.NewServer(http.HandlerFunc(e.svc.ServePair))
	t.Cleanup(srv.Close)
	const ext = "chrome-extension://abcdefghijklmnopabcdefghijklmnop"

	if code, _ := pair(t, srv.URL, ext, "ABCD-EFGH"); code != http.StatusForbidden {
		t.Fatalf("no code made yet: %d", code)
	}
	pc, err := e.svc.NewPairingCode()
	if err != nil {
		t.Fatal(err)
	}
	if len(pc.Code) != 9 || pc.Code[4] != '-' || pc.Server != "http://127.0.0.1:8780" || !pc.ExpiresAt.Equal(now.Add(10*time.Minute)) {
		t.Fatalf("code: %+v", pc)
	}
	// Only an extension page may trade it.
	if code, _ := pair(t, srv.URL, "https://evil.example", pc.Code); code != http.StatusForbidden {
		t.Fatalf("a web page: %d", code)
	}
	if code, _ := pair(t, srv.URL, "", pc.Code); code != http.StatusForbidden {
		t.Fatalf("no origin: %d", code)
	}
	// Typed in lower case without the dash, it still works; then it is used up.
	typed := strings.ToLower(strings.ReplaceAll(pc.Code, "-", " "))
	code, out := pair(t, srv.URL, ext, typed)
	if code != http.StatusOK || out["key"] != key {
		t.Fatalf("trade: %d %v", code, out)
	}
	if code, out := pair(t, srv.URL, ext, pc.Code); code != http.StatusForbidden || out["error"] == "" || out["key"] != "" {
		t.Fatalf("used twice: %d %v", code, out)
	}

	// It runs out after 10 minutes.
	pc, _ = e.svc.NewPairingCode()
	now = now.Add(10*time.Minute + time.Second)
	if code, _ := pair(t, srv.URL, ext, pc.Code); code != http.StatusForbidden {
		t.Fatalf("expired: %d", code)
	}

	// A new code ends the one before; 5 wrong tries end the code.
	old, _ := e.svc.NewPairingCode()
	pc, _ = e.svc.NewPairingCode()
	if code, _ := pair(t, srv.URL, ext, old.Code); code != http.StatusForbidden {
		t.Fatalf("the code before: %d", code)
	}
	for range 5 {
		if code, _ := pair(t, srv.URL, ext, "ZZZZ-ZZZZ"); code != http.StatusForbidden {
			t.Fatalf("wrong code: %d", code)
		}
	}
	if code, _ := pair(t, srv.URL, ext, pc.Code); code != http.StatusForbidden {
		t.Fatalf("after 5 wrong tries the code should not work: %d", code)
	}
	// Only POST.
	res, err := http.Get(srv.URL)
	if err != nil {
		t.Fatal(err)
	}
	res.Body.Close()
	if res.StatusCode != http.StatusMethodNotAllowed {
		t.Fatalf("GET: %d", res.StatusCode)
	}
}
