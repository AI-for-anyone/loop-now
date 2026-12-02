package browser_test

import (
	"context"
	"encoding/json"
	"io/fs"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"loop-now/internal/browserhost"
	"loop-now/internal/server/browser"
	"loop-now/internal/server/executor"
	"loop-now/internal/server/store"
	"loop-now/internal/testutil/sqlitetest"
)

// copyStoreLike copies the built extension without loop-now.json, as an install from the Chrome Web Store has it (the
// manifest keeps its key, so Chrome gives it the development id the helper allows).
func copyStoreLike(t *testing.T, src, dst string) {
	t.Helper()
	err := filepath.WalkDir(src, func(p string, d fs.DirEntry, err error) error {
		if err != nil {
			return err
		}
		rel, _ := filepath.Rel(src, p)
		if d.IsDir() {
			return os.MkdirAll(filepath.Join(dst, rel), 0o700)
		}
		if rel == browser.ConfigFile {
			return nil
		}
		b, err := os.ReadFile(p)
		if err != nil {
			return err
		}
		return os.WriteFile(filepath.Join(dst, rel), b, 0o600)
	})
	if err != nil {
		t.Fatal(err)
	}
}

// TestRealChromeFindsLoopNow loads the built extension without loop-now.json into a headless Chrome on a profile of
// its own (LOOP_NOW_TEST_CHROME, LOOP_NOW_TEST_EXTENSION_DIR) and checks the two ways a store install finds Loop Now:
// Chrome's native messaging helper, registered only in that profile's NativeMessagingHosts folder, and a pairing
// code entered through the popup. Forgetting the pairing with no helper leaves it not set up; a helper naming a stopped
// Loop Now leaves it offline, with the popup's form behind a link. Skipped unless both are set; it builds
// cmd/loop-now-browser-host with the go on PATH.
func TestRealChromeFindsLoopNow(t *testing.T) {
	bin, ext := os.Getenv("LOOP_NOW_TEST_CHROME"), os.Getenv("LOOP_NOW_TEST_EXTENSION_DIR")
	if bin == "" || ext == "" {
		t.Skip("set LOOP_NOW_TEST_CHROME and LOOP_NOW_TEST_EXTENSION_DIR to run it")
	}
	ctx := context.Background()
	dir := t.TempDir()
	helper := filepath.Join(dir, browserhost.Binary("darwin"))
	build := exec.Command("go", "build", "-o", helper, "./cmd/loop-now-browser-host")
	build.Dir = filepath.Join("..", "..", "..")
	if out, err := build.CombinedOutput(); err != nil {
		t.Fatalf("build the helper: %v\n%s", err, out)
	}
	st := sqlitetest.NewStore(t)
	dc, err := st.EnsureDefaults(ctx, "Org", "Project")
	if err != nil {
		t.Fatal(err)
	}
	a, err := st.CreateAgentWithSettings(ctx, store.ProjectScope(dc.Project.ID), "leader", "claude-code", "m", "", nil, nil, store.AgentSettings{ChromeAccess: true})
	if err != nil {
		t.Fatal(err)
	}
	svc := &browser.Service{Store: st, Callers: callers{a.ID: {Mode: executor.ModeFull, Runtime: "claude-code", Chrome: true}}, Asker: &asker{}, Key: testKey, CallTimeout: 30 * time.Second}
	mux := http.NewServeMux()
	mux.HandleFunc("GET "+browser.ConnectPath, func(w http.ResponseWriter, r *http.Request) { svc.ServeExtension(w, r) })
	mux.HandleFunc(browser.PairPath, svc.ServePair)
	mux.HandleFunc("GET /page", func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "text/html")
		_, _ = w.Write([]byte(testPage))
	})
	srv := httptest.NewServer(mux)
	defer srv.Close()
	svc.Server = srv.URL

	profile := filepath.Join(dir, "profile")
	hostOpts := browserhost.Options{DataDir: filepath.Join(dir, "data"), Helper: helper, Connection: browserhost.Connection{Server: srv.URL, Key: testKey},
		Dirs: []string{filepath.Join(profile, "NativeMessagingHosts")}}
	if _, err := browserhost.Install(hostOpts); err != nil {
		t.Fatal(err)
	}
	extDir := filepath.Join(dir, "ext")
	copyStoreLike(t, ext, extDir)

	c := startChrome(t, bin, profile)
	var loaded struct {
		ID string `json:"id"`
	}
	if r := c.send(t, "Extensions.loadUnpacked", map[string]any{"path": extDir}); json.Unmarshal(r, &loaded) != nil || loaded.ID != browserhost.DevExtensionID {
		t.Fatalf("loadUnpacked: %s (want the id %s)", r, browserhost.DevExtensionID)
	}
	waitSource := func(want string) {
		t.Helper()
		deadline := time.Now().Add(40 * time.Second)
		for {
			s, _ := svc.State(ctx)
			if s.Extension.Connected && s.Extension.Source != nil && *s.Extension.Source == want {
				return
			}
			if time.Now().After(deadline) {
				src := "<none>"
				if s.Extension.Source != nil {
					src = *s.Extension.Source
				}
				t.Fatalf("the extension did not connect by %s (connected %v, source %s)", want, s.Extension.Connected, src)
			}
			time.Sleep(100 * time.Millisecond)
		}
	}
	waitSource(browser.SourceNativeHost)
	b, _ := json.Marshal(map[string]any{"url": srv.URL + "/page"})
	res, err := svc.Run(ctx, browser.Who{Instance: a.ID, Agent: a.ID}, "tabs_create", b)
	if err != nil || res.IsError || !strings.Contains(res.Content[0].Text, "Test form") {
		t.Fatalf("tabs_create through the native messaging connection: %+v %v", res, err)
	}

	// Pairing: the helper is gone; the person enters a code in the popup.
	if err := browserhost.Uninstall(hostOpts); err != nil {
		t.Fatal(err)
	}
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
	// shown says what the popup shows on screen (not the hidden attributes; a CSS display can override them): the
	// "Connect with a code" offer, the pairing form and the "Paired with a code" line.
	shown := func() string {
		t.Helper()
		return popup(`new Promise((r) => setTimeout(() => r(['pair-offer', 'pair', 'paired'].map((id) => document.getElementById(id).checkVisibility() ? id : '-').join(' ')), 700))`)
	}
	reload := func() {
		t.Helper()
		c.sendTo(t, attached.SessionID, "Page.reload", map[string]any{})
		for deadline := time.Now().Add(10 * time.Second); popup(`Promise.resolve(document.readyState === 'complete' && !!document.getElementById('pair-offer'))`) != "true"; time.Sleep(100 * time.Millisecond) {
			if time.Now().After(deadline) {
				t.Fatal("the popup page did not load again")
			}
		}
	}
	// click clicks an element of the popup with the mouse, at its middle.
	click := func(id string) {
		t.Helper()
		var at struct{ X, Y float64 }
		if err := json.Unmarshal([]byte(popup(`Promise.resolve((() => { const r = document.getElementById('`+id+`').getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 } })())`)), &at); err != nil {
			t.Fatal(err)
		}
		for _, typ := range []string{"mousePressed", "mouseReleased"} {
			c.sendTo(t, attached.SessionID, "Input.dispatchMouseEvent", map[string]any{"type": typ, "x": at.X, "y": at.Y, "button": "left", "clickCount": 1})
		}
	}
	// Connected by the helper: no offer, no form, no pairing line.
	if v := shown(); v != `"- - -"` {
		t.Fatalf("connected by the helper, the popup shows: %s", v)
	}
	type popupState struct {
		State, Source, Server, Error string
	}
	ask := func(js string) popupState {
		t.Helper()
		var s popupState
		if err := json.Unmarshal([]byte(popup(js)), &s); err != nil {
			t.Fatalf("popup state: %v", err)
		}
		return s
	}
	// A wrong code says why and keeps the connection it has.
	if s := ask(`chrome.runtime.sendMessage({type: 'pair', server: '` + srv.URL + `', code: 'ZZZZ-ZZZZ'})`); s.Error == "" || s.Source == browser.SourcePairing {
		t.Fatalf("a wrong code: %+v", s)
	}
	// Another computer's address is refused before anything is sent.
	if s := ask(`chrome.runtime.sendMessage({type: 'pair', server: 'http://192.168.1.10:8780', code: 'ZZZZ-ZZZZ'})`); s.Error == "" {
		t.Fatalf("a remote address: %+v", s)
	}
	pc, err := svc.NewPairingCode()
	if err != nil {
		t.Fatal(err)
	}
	port := strings.TrimPrefix(srv.URL, "http://127.0.0.1:")
	if s := ask(`chrome.runtime.sendMessage({type: 'pair', server: '` + port + `', code: '` + strings.ToLower(pc.Code) + `'})`); s.Error != "" || s.Source != browser.SourcePairing || s.State != "connected" {
		t.Fatalf("pair: %+v", s)
	}
	waitSource(browser.SourcePairing)
	reload()
	if v := shown(); v != `"- - paired"` {
		t.Fatalf("paired, the popup shows: %s", v)
	}
	// Forgetting the pairing with no helper leaves it not set up.
	if s := ask(`chrome.runtime.sendMessage({type: 'forget-pairing'})`); s.State != "no-config" || s.Source != "" {
		t.Fatalf("forget: %+v", s)
	}
	waitFor(t, func() bool { s, _ := svc.State(ctx); return !s.Extension.Connected })

	// The helper names a Loop Now that is not running (another one, stopped): the popup offers a code behind a link,
	// and pairing with the running one through the popup's form works.
	hostOpts.Connection.Server = "http://127.0.0.1:1"
	if _, err := browserhost.Install(hostOpts); err != nil {
		t.Fatal(err)
	}
	ask(`chrome.runtime.sendMessage({type: 'connect'})`)
	for deadline := time.Now().Add(20 * time.Second); ; time.Sleep(200 * time.Millisecond) {
		s := ask(`chrome.runtime.sendMessage({type: 'popup-state'})`)
		if s.State == "offline" && s.Source == browser.SourceNativeHost {
			break
		}
		if time.Now().After(deadline) {
			t.Fatalf("the helper's stopped Loop Now: %+v", s)
		}
	}
	reload()
	if v := shown(); v != `"pair-offer - -"` {
		t.Fatalf("offline, the popup shows: %s", v)
	}
	click("pair-offer")
	if v := shown(); v != `"- pair -"` {
		t.Fatalf("after the offer was clicked, the popup shows: %s", v)
	}
	pc, err = svc.NewPairingCode()
	if err != nil {
		t.Fatal(err)
	}
	popup(`Promise.resolve((document.getElementById('pair-server').value = '` + srv.URL + `', document.getElementById('pair-code').value = '` + pc.Code + `', document.getElementById('pair-form').requestSubmit()))`)
	waitSource(browser.SourcePairing)
	// The open popup shows the pairing, not the form or the offer, without being opened again.
	if v := shown(); v != `"- - paired"` {
		t.Fatalf("paired through the form, the popup shows: %s", v)
	}
}
