//go:build unix

package httpapi_test

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"net"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/google/uuid"

	"loop-now/internal/server/apitypes"
	"loop-now/internal/server/browser/ws"
	"loop-now/internal/server/confirmation"
	"loop-now/internal/server/httpapi"
	"loop-now/internal/server/terminal"
)

// desktopApp plays the Loop Now app's end of the channel: after the person passed the system's prompt it asks for a
// confirmation.
type desktopApp struct {
	t    *testing.T
	mu   sync.Mutex
	conn net.Conn
	r    *bufio.Reader
}

func (d *desktopApp) confirm(action string, device *uuid.UUID) string {
	d.t.Helper()
	d.mu.Lock()
	defer d.mu.Unlock()
	req := map[string]any{"id": 1, "type": "confirmation", "action": action}
	if device != nil {
		req["deviceId"] = *device
	}
	b, _ := json.Marshal(req)
	go func() { _, _ = d.conn.Write(append(b, '\n')) }()
	line, err := d.r.ReadBytes('\n')
	if err != nil {
		d.t.Fatal(err)
	}
	var out struct{ Confirmation, Error string }
	if err := json.Unmarshal(line, &out); err != nil || out.Confirmation == "" {
		d.t.Fatalf("no confirmation: %s %v", line, err)
	}
	return out.Confirmation
}

type terminalSetup struct {
	svc *terminal.Service
	app *desktopApp // nil without the app
}

// withTerminal gives the server terminals running /bin/sh, with the desktop app's channel when app is true.
func withTerminal(t *testing.T, e *env, app bool, setup httpapi.TerminalSetup) *terminalSetup {
	t.Helper()
	svc := terminal.New(terminal.Options{Shell: "/bin/sh", Home: t.TempDir(), User: "tester", Locale: []string{"LANG=en_US.UTF-8"},
		HangupGrace: time.Second, OnEvent: e.api.RecordTerminalEvent})
	t.Cleanup(func() {
		ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
		defer cancel()
		svc.Shutdown(ctx)
	})
	conf := &confirmation.Service{}
	out := &terminalSetup{svc: svc}
	if app {
		server, client := net.Pipe()
		done := make(chan struct{})
		go func() { conf.Serve(server); close(done) }()
		t.Cleanup(func() { _ = client.Close(); <-done })
		for !conf.Available() {
			time.Sleep(5 * time.Millisecond)
		}
		out.app = &desktopApp{t: t, conn: client, r: bufio.NewReader(client)}
	}
	setup.Service, setup.Confirmations = svc, conf
	if err := e.api.SetupTerminal(context.Background(), setup); err != nil {
		t.Fatal(err)
	}
	return out
}

type terminalAccess struct {
	Allowed bool    `json:"allowed"`
	Reason  *string `json:"reason"`
}

type errorDetails struct {
	Error struct {
		Code    string            `json:"code"`
		Details map[string]string `json:"details"`
	} `json:"error"`
}

func refusal(t *testing.T, b []byte) (code, reason string) {
	t.Helper()
	e := decode[errorDetails](t, b)
	return e.Error.Code, e.Error.Details["reason"]
}

func usageKinds(t *testing.T, e *env) []string {
	t.Helper()
	var out []string
	for _, ev := range decode[struct {
		Events []struct {
			Kind string `json:"kind"`
			By   *struct {
				Kind string `json:"kind"`
			} `json:"by"`
		} `json:"events"`
	}](t, e.expect(200, "GET", "/terminal-usage", nil)).Events {
		by := "-"
		if ev.By != nil {
			by = ev.By.Kind
		}
		out = append(out, ev.Kind+":"+by)
	}
	return out
}

// TestTheTerminalTurnsOnOnlyWithThePersonsConfirmation: a plain request to the local API (which an Agent's shell could
// also send) cannot turn it on; only a confirmation the desktop app asked for, for this change, used once.
func TestTheTerminalTurnsOnOnlyWithThePersonsConfirmation(t *testing.T) {
	e := newEnv(t)
	ts := withTerminal(t, e, true, httpapi.TerminalSetup{})
	got := decode[httpapi.TerminalSettings](t, e.expect(200, "GET", "/terminal-settings", nil))
	if got.Enabled || got.Source != nil || got.Unavailable != nil || got.Confirmation != "desktop" {
		t.Fatalf("off at first, the app takes confirmations: %+v", got)
	}
	if a := decode[terminalAccess](t, e.expect(200, "GET", "/terminal-access", nil)); a.Allowed || *a.Reason != "off" {
		t.Fatalf("access while off: %+v", a)
	}
	if code, reason := refusal(t, e.expect(403, "POST", "/terminals", nil)); code != "terminal_unavailable" || reason != "off" {
		t.Fatalf("a terminal while off: %s %s", code, reason)
	}
	for _, body := range []map[string]any{
		{"enabled": true},
		{"enabled": true, "confirmation": "made-up"},
		{"enabled": true, "confirmation": ts.app.confirm("allow_device_terminal", ptr(uuid.New()))},
	} {
		if code := errorCode(t, e.expect(403, "PUT", "/terminal-settings", body)); code != "confirmation_required" {
			t.Fatalf("%v: %s", body, code)
		}
	}
	token := ts.app.confirm("enable_terminal", nil)
	on := decode[httpapi.TerminalSettings](t, e.expect(200, "PUT", "/terminal-settings", map[string]any{"enabled": true, "confirmation": token}))
	if !on.Enabled || *on.Source != "confirmation" {
		t.Fatalf("on: %+v", on)
	}
	if a := decode[terminalAccess](t, e.expect(200, "GET", "/terminal-access", nil)); !a.Allowed || a.Reason != nil {
		t.Fatalf("access while on: %+v", a)
	}
	// Off needs no confirmation; the same confirmation cannot turn it on again.
	if off := decode[httpapi.TerminalSettings](t, e.expect(200, "PUT", "/terminal-settings", map[string]any{"enabled": false})); off.Enabled {
		t.Fatalf("off: %+v", off)
	}
	if code := errorCode(t, e.expect(403, "PUT", "/terminal-settings", map[string]any{"enabled": true, "confirmation": token})); code != "confirmation_required" {
		t.Fatalf("a used confirmation: %s", code)
	}
	if kinds := strings.Join(usageKinds(t, e), ","); kinds != "disabled:computer,enabled:computer" {
		t.Fatalf("usage: %s", kinds)
	}
}

func ptr[T any](v T) *T { return &v }

// TestWithoutTheAppOnlyTheConfigurationTurnsItOn: a server the app does not run takes no confirmation, so the API
// never turns the terminal on; LOOP_NOW_TERMINAL=on does at start, and the API can still turn it off.
func TestWithoutTheAppOnlyTheConfigurationTurnsItOn(t *testing.T) {
	e := newEnv(t)
	withTerminal(t, e, false, httpapi.TerminalSetup{})
	if got := decode[httpapi.TerminalSettings](t, e.expect(200, "GET", "/terminal-settings", nil)); got.Confirmation != "none" || got.Enabled {
		t.Fatalf("no app: %+v", got)
	}
	if code := errorCode(t, e.expect(403, "PUT", "/terminal-settings", map[string]any{"enabled": true, "confirmation": "anything"})); code != "confirmation_required" {
		t.Fatalf("no app, no turning on: %s", code)
	}

	c := newEnv(t)
	withTerminal(t, c, false, httpapi.TerminalSetup{ConfigOn: true})
	got := decode[httpapi.TerminalSettings](t, c.expect(200, "GET", "/terminal-settings", nil))
	if !got.Enabled || *got.Source != "configuration" {
		t.Fatalf("on by configuration: %+v", got)
	}
	c.expect(201, "POST", "/terminals", nil)
	c.expect(200, "PUT", "/terminal-settings", map[string]any{"enabled": false})
	if kinds := strings.Join(usageKinds(t, c), ","); !strings.HasSuffix(kinds, "enabled:configuration") || !strings.HasPrefix(kinds, "disabled:computer") {
		t.Fatalf("usage: %s", kinds)
	}
}

// TestTheTerminalIsRefusedWhereItCannotBeSafe: root, a console listener other than loopback.
func TestTheTerminalIsRefusedWhereItCannotBeSafe(t *testing.T) {
	for _, reason := range []string{httpapi.TerminalRoot, httpapi.TerminalNotLoopback} {
		e := newEnv(t)
		ts := withTerminal(t, e, true, httpapi.TerminalSetup{Unavailable: reason})
		if got := decode[httpapi.TerminalSettings](t, e.expect(200, "GET", "/terminal-settings", nil)); got.Unavailable == nil || *got.Unavailable != reason {
			t.Fatalf("%s: %+v", reason, got)
		}
		token := ts.app.confirm("enable_terminal", nil)
		if code, why := refusal(t, e.expect(403, "PUT", "/terminal-settings", map[string]any{"enabled": true, "confirmation": token})); code != "terminal_unavailable" || why != reason {
			t.Fatalf("%s: %s %s", reason, code, why)
		}
		if a := decode[terminalAccess](t, e.expect(200, "GET", "/terminal-access", nil)); a.Allowed || *a.Reason != reason {
			t.Fatalf("%s: %+v", reason, a)
		}
	}
}

func (e *env) enableTerminal(ts *terminalSetup) {
	e.t.Helper()
	e.expect(200, "PUT", "/terminal-settings", map[string]any{"enabled": true, "confirmation": ts.app.confirm("enable_terminal", nil)})
}

// wsClient is an attached console.
type wsClient struct {
	t    *testing.T
	conn *ws.Conn
	mu   sync.Mutex
	out  strings.Builder
	err  error
	done chan struct{}
}

func dialTerminal(t *testing.T, base string, id uuid.UUID, hdr http.Header) (*wsClient, error) {
	t.Helper()
	conn, err := ws.Dial("ws"+strings.TrimPrefix(base, "http")+"/api/v1/terminals/"+id.String()+"/attach", hdr, 8<<20)
	if err != nil {
		return nil, err
	}
	c := &wsClient{t: t, conn: conn, done: make(chan struct{})}
	t.Cleanup(func() { _ = conn.Close() })
	go func() {
		defer close(c.done)
		for {
			bin, msg, err := conn.ReadMessage()
			c.mu.Lock()
			if err != nil {
				c.err = err
				c.mu.Unlock()
				return
			}
			if bin {
				c.out.Write(msg)
			}
			c.mu.Unlock()
		}
	}()
	return c, nil
}

func (c *wsClient) waitOutput(re string) {
	c.t.Helper()
	rx := regexp.MustCompile(re)
	deadline := time.Now().Add(10 * time.Second)
	for time.Now().Before(deadline) {
		c.mu.Lock()
		ok := rx.MatchString(c.out.String())
		c.mu.Unlock()
		if ok {
			return
		}
		time.Sleep(20 * time.Millisecond)
	}
	c.t.Fatalf("no output matching %q", re)
}

// waitClosed waits for the server to close the connection, within a second as the design asks, and returns the code.
func (c *wsClient) waitClosed() uint16 {
	c.t.Helper()
	select {
	case <-c.done:
	case <-time.After(time.Second):
		c.t.Fatal("the connection was not closed within a second")
	}
	var ce *ws.CloseError
	if !errors.As(c.err, &ce) {
		c.t.Fatalf("no close frame: %v", c.err)
	}
	return ce.Code
}

func handshakeStatus(err error) int {
	var he *ws.HandshakeError
	if errors.As(err, &he) {
		return he.Status
	}
	return 0
}

// TestTheTerminalAtTheLocalDoor: the console here opens, renames, attaches to and closes terminals; a page from another
// site cannot attach.
func TestTheTerminalAtTheLocalDoor(t *testing.T) {
	e := newEnv(t)
	ts := withTerminal(t, e, true, httpapi.TerminalSetup{})
	e.enableTerminal(ts)
	// None yet: an empty array, not null (the contract validates it).
	if empty := decode[struct {
		Terminals []terminal.Info `json:"terminals"`
	}](t, e.expect(200, "GET", "/terminals", nil)); empty.Terminals == nil || len(empty.Terminals) != 0 {
		t.Fatalf("empty list: %+v", empty)
	}
	created := decode[terminal.Info](t, e.expect(201, "POST", "/terminals", map[string]any{"cols": 100, "rows": 30}))
	if created.Cols != 100 || created.Rows != 30 || created.OpenedBy.Kind != "computer" || created.State != "running" {
		t.Fatalf("created: %+v", created)
	}
	e.expect(422, "POST", "/terminals", map[string]any{"cols": 0}, "X-Contract-Invalid-Request", "1")
	renamed := decode[terminal.Info](t, e.expect(200, "PATCH", "/terminals/"+created.ID.String(), map[string]any{"name": "  build  "}))
	if renamed.Name == nil || *renamed.Name != "build" {
		t.Fatalf("renamed: %+v", renamed)
	}
	e.expect(422, "PATCH", "/terminals/"+created.ID.String(), map[string]any{"name": "a\tb"})
	if back := decode[terminal.Info](t, e.expect(200, "PATCH", "/terminals/"+created.ID.String(), map[string]any{"name": nil})); back.Name != nil {
		t.Fatalf("name taken away: %+v", back)
	}
	list := decode[struct {
		Terminals []terminal.Info `json:"terminals"`
		Max       int             `json:"max"`
	}](t, e.expect(200, "GET", "/terminals", nil))
	if len(list.Terminals) != 1 || list.Max != 8 {
		t.Fatalf("list: %+v", list)
	}

	if _, err := dialTerminal(t, e.srv.URL, created.ID, http.Header{"Origin": {"https://evil.example"}}); handshakeStatus(err) != 403 {
		t.Fatalf("another site's page: %v", err)
	}
	c, err := dialTerminal(t, e.srv.URL, created.ID, http.Header{"Origin": {e.srv.URL}})
	if err != nil {
		t.Fatal(err)
	}
	if err := c.conn.WriteBinary([]byte("echo local-$((3*3))\n")); err != nil {
		t.Fatal(err)
	}
	c.waitOutput(`local-9`)
	if _, err := dialTerminal(t, e.srv.URL, uuid.New(), nil); handshakeStatus(err) != 404 {
		t.Fatalf("no such terminal: %v", err)
	}
	e.expect(204, "DELETE", "/terminals/"+created.ID.String(), nil)
	if code := c.waitClosed(); code != 1000 {
		t.Fatalf("closed: %d", code)
	}
	if kinds := strings.Join(usageKinds(t, e), ","); kinds != "closed:computer,attached:computer,opened:computer,enabled:computer" {
		t.Fatalf("usage: %s", kinds)
	}
	// Turning the switch off ends every terminal and refuses new ones.
	other := decode[terminal.Info](t, e.expect(201, "POST", "/terminals", nil))
	e.expect(200, "PUT", "/terminal-settings", map[string]any{"enabled": false})
	if got, _ := ts.svc.Get(other.ID); got.State != "ended" || *got.EndReason != terminal.EndSwitchedOff {
		t.Fatalf("switched off: %+v", got)
	}
	if code, reason := refusal(t, e.expect(403, "GET", "/terminals", nil)); code != "terminal_unavailable" || reason != "off" {
		t.Fatalf("list while off: %s %s", code, reason)
	}
}

// TestATerminalOfAnAgentStartsInItsFolder: in the folder the person picked, else the Agent's own (made when it is not
// there yet); a picked folder that is gone is an error, never another folder.
func TestATerminalOfAnAgentStartsInItsFolder(t *testing.T) {
	e := newEnv(t)
	e.enableTerminal(withTerminal(t, e, true, httpapi.TerminalSetup{}))
	picked, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	picked = filepath.Join(picked, "site")
	if err := os.Mkdir(picked, 0o755); err != nil {
		t.Fatal(err)
	}
	model := map[string]any{"provider": "anthropic", "modelId": "claude-x"}
	with := decode[apitypes.Agent](t, e.expect(201, "POST", e.agents(), map[string]any{"name": "with", "model": model, "workingDirectory": picked}))
	without := decode[apitypes.Agent](t, e.expect(201, "POST", e.agents(), map[string]any{"name": "without", "model": model}))
	own := decode[apitypes.FolderLocation](t, e.expect(200, "GET", "/agents/"+without.ID.String()+"/folder", nil))
	if err := os.RemoveAll(own.Path); err != nil {
		t.Fatal(err)
	}
	for _, c := range []struct {
		agent uuid.UUID
		dir   string
	}{{with.ID, picked}, {without.ID, own.Path}} {
		info := decode[terminal.Info](t, e.expect(201, "POST", "/terminals", map[string]any{"agentId": c.agent}))
		if info.AgentID == nil || *info.AgentID != c.agent {
			t.Fatalf("whose terminal: %+v", info)
		}
		client, err := dialTerminal(t, e.srv.URL, info.ID, http.Header{"Origin": {e.srv.URL}})
		if err != nil {
			t.Fatal(err)
		}
		real, err := filepath.EvalSymlinks(c.dir)
		if err != nil {
			t.Fatal(err)
		}
		if err := client.conn.WriteBinary([]byte("echo \"at=$(pwd -P)=\"\n")); err != nil {
			t.Fatal(err)
		}
		client.waitOutput("at=" + regexp.QuoteMeta(real) + "=")
	}
	if plain := decode[terminal.Info](t, e.expect(201, "POST", "/terminals", nil)); plain.AgentID != nil {
		t.Fatalf("a terminal of nobody: %+v", plain)
	}

	e.expect(404, "POST", "/terminals", map[string]any{"agentId": uuid.New()})
	e.expect(422, "POST", "/terminals", map[string]any{"agentId": "/etc"}, "X-Contract-Invalid-Request", "1")
	// A file in its place is no folder either.
	if err := os.RemoveAll(picked); err != nil {
		t.Fatal(err)
	}
	for range 2 {
		if code, _ := refusal(t, e.expect(409, "POST", "/terminals", map[string]any{"agentId": with.ID})); code != "working_folder_missing" {
			t.Fatalf("folder gone: %s", code)
		}
		if err := os.WriteFile(picked, nil, 0o600); err != nil {
			t.Fatal(err)
		}
	}
	list := decode[struct {
		Terminals []terminal.Info `json:"terminals"`
	}](t, e.expect(200, "GET", "/terminals", nil))
	if len(list.Terminals) != 3 {
		t.Fatalf("nothing opened somewhere else: %+v", list)
	}
}

// phoneHeader is what a browser at the remote door sends on a WebSocket handshake: its cookie and Origin.
func (p *phone) wsHeader() http.Header {
	u, _ := url.Parse(p.r.base)
	h := http.Header{"Origin": {p.r.base}}
	var cookies []string
	for _, c := range p.client.Jar.Cookies(u) {
		cookies = append(cookies, c.Name+"="+c.Value)
	}
	h.Set("Cookie", strings.Join(cookies, "; "))
	return h
}

// TestTheTerminalAtTheRemoteDoor is the access matrix for devices: paired through this computer's Loop Now account,
// yes; paired with a code, no until the person allows it with a confirmation; taking it back, removing the device,
// closing the remote door or leaving the account closes its connections at once; a device can change none of it.
func TestTheTerminalAtTheRemoteDoor(t *testing.T) {
	e := newRelayEnv(t, true)
	e.acc.OnChange = func() { e.m.AccountChanged(); e.api.TerminalAccessChanged() }
	ts := withTerminal(t, e.env, true, httpapi.TerminalSetup{})
	e.enableTerminal(ts)

	codePhone := e.phone()
	codeDevice := codePhone.pair()
	if codeDevice.PairedVia != "code" || codeDevice.TerminalAllowed || codeDevice.TerminalAccess != "none" {
		t.Fatalf("paired with a code: %+v", codeDevice)
	}
	if a := decode[terminalAccess](t, codePhone.expect(200, "GET", "/terminal-access", nil)); a.Allowed || *a.Reason != "device_not_allowed" {
		t.Fatalf("a code-paired device: %+v", a)
	}
	if code, reason := refusal(t, codePhone.expect(403, "POST", "/terminals", nil)); code != "terminal_unavailable" || reason != "device_not_allowed" {
		t.Fatalf("a code-paired device opens one: %s %s", code, reason)
	}

	status, body, _ := e.call(relayCall{body: `{"deviceName":"Pixel · App"}`})
	if status != 200 {
		t.Fatalf("relay call: %d %s", status, body)
	}
	accountPhone := e.phone()
	accountDevice := decode[apitypes.Device](t, accountPhone.expect(201, "POST", "/device-sessions", map[string]any{"code": decode[struct{ Code string }](t, body).Code}))
	if accountDevice.PairedVia != "account" || accountDevice.TerminalAccess != "account" {
		t.Fatalf("paired through the account: %+v", accountDevice)
	}
	if a := decode[terminalAccess](t, accountPhone.expect(200, "GET", "/terminal-access", nil)); !a.Allowed {
		t.Fatalf("an account-paired device: %+v", a)
	}
	opened := decode[terminal.Info](t, accountPhone.expect(201, "POST", "/terminals", nil))
	if opened.OpenedBy.Kind != "device" || *opened.OpenedBy.DeviceName != "Pixel · App" {
		t.Fatalf("opened by the device: %+v", opened)
	}
	if _, err := dialTerminal(t, e.base, opened.ID, codePhone.wsHeader()); handshakeStatus(err) != 403 {
		t.Fatalf("a code-paired device attaches: %v", err)
	}
	if _, err := dialTerminal(t, e.base, opened.ID, http.Header{"Origin": {e.base}}); handshakeStatus(err) != 401 {
		t.Fatalf("no session attaches: %v", err)
	}
	accountConn, err := dialTerminal(t, e.base, opened.ID, accountPhone.wsHeader())
	if err != nil {
		t.Fatal(err)
	}
	_ = accountConn.conn.WriteBinary([]byte("echo remote-$((5*5))\n"))
	accountConn.waitOutput(`remote-25`)

	// A device can change neither the switch nor permissions.
	for _, c := range []struct {
		method, path string
		body         any
	}{
		{"PUT", "/terminal-settings", map[string]any{"enabled": false}},
		{"GET", "/terminal-settings", nil},
		{"GET", "/terminal-usage", nil},
		{"PUT", "/devices/" + codeDevice.ID.String() + "/terminal-permission", map[string]any{"allowed": true}},
	} {
		if code := errorCode(t, accountPhone.expect(403, c.method, c.path, c.body)); code != "forbidden" {
			t.Fatalf("%s %s from a device: %s", c.method, c.path, code)
		}
	}

	// Allowing the code-paired device needs a confirmation made for it.
	perm := "/devices/" + codeDevice.ID.String() + "/terminal-permission"
	if code := errorCode(t, e.expect(403, "PUT", perm, map[string]any{"allowed": true})); code != "confirmation_required" {
		t.Fatalf("without a confirmation: %s", code)
	}
	if code := errorCode(t, e.expect(403, "PUT", perm, map[string]any{"allowed": true, "confirmation": ts.app.confirm("allow_device_terminal", &accountDevice.ID)})); code != "confirmation_required" {
		t.Fatalf("a confirmation for another device: %s", code)
	}
	allowed := decode[apitypes.Device](t, e.expect(200, "PUT", perm, map[string]any{"allowed": true, "confirmation": ts.app.confirm("allow_device_terminal", &codeDevice.ID)}))
	if !allowed.TerminalAllowed || allowed.TerminalAccess != "allowed" {
		t.Fatalf("allowed: %+v", allowed)
	}
	codeConn, err := dialTerminal(t, e.base, opened.ID, codePhone.wsHeader())
	if err != nil {
		t.Fatal(err)
	}
	_ = codeConn.conn.WriteBinary([]byte("echo allowed-$((2*4))\n"))
	codeConn.waitOutput(`allowed-8`)
	// Taking it back closes its connection at once; the terminal keeps running.
	if d := decode[apitypes.Device](t, e.expect(200, "PUT", perm, map[string]any{"allowed": false})); d.TerminalAccess != "none" {
		t.Fatalf("taken back: %+v", d)
	}
	if code := codeConn.waitClosed(); code != terminal.CloseAccessLost {
		t.Fatalf("taken back: %d", code)
	}

	// Leaving the account: the account-paired device loses it at once.
	e.expect(204, "DELETE", "/relay-account", nil)
	if code := accountConn.waitClosed(); code != terminal.CloseAccessLost {
		t.Fatalf("signed out: %d", code)
	}
	if a := decode[terminalAccess](t, accountPhone.expect(200, "GET", "/terminal-access", nil)); a.Allowed || *a.Reason != "account_changed" {
		t.Fatalf("after signing out: %+v", a)
	}
	devicesNow := decode[apitypes.DeviceList](t, e.expect(200, "GET", "/devices", nil))
	for _, d := range devicesNow.Devices {
		if d.TerminalAccess != "none" {
			t.Fatalf("no device may use it now: %+v", d)
		}
	}
	if got, _ := ts.svc.Get(opened.ID); got.State != "running" {
		t.Fatalf("the terminal keeps running: %+v", got)
	}
	usage := strings.Join(usageKinds(t, e.env), ",")
	for _, want := range []string{"device_disallowed:computer", "device_allowed:computer", "opened:device", "attached:device"} {
		if !strings.Contains(usage, want) {
			t.Fatalf("usage %s lacks %s", usage, want)
		}
	}
}

// TestRemovingADeviceOrClosingTheDoorCutsItsTerminal: within a second.
func TestRemovingADeviceOrClosingTheDoorCutsItsTerminal(t *testing.T) {
	r := newRemoteEnv(t)
	ts := withTerminal(t, r.env, true, httpapi.TerminalSetup{})
	r.enableTerminal(ts)
	opened := decode[terminal.Info](t, r.expect(201, "POST", "/terminals", nil))
	allow := func(p *phone) apitypes.Device {
		d := p.pair()
		r.expect(200, "PUT", "/devices/"+d.ID.String()+"/terminal-permission", map[string]any{"allowed": true, "confirmation": ts.app.confirm("allow_device_terminal", &d.ID)})
		return d
	}
	removed, kept := r.phone(), r.phone()
	removedDevice := allow(removed)
	allow(kept)
	removedConn, err := dialTerminal(t, r.base, opened.ID, removed.wsHeader())
	if err != nil {
		t.Fatal(err)
	}
	keptConn, err := dialTerminal(t, r.base, opened.ID, kept.wsHeader())
	if err != nil {
		t.Fatal(err)
	}
	_ = keptConn.conn.WriteBinary([]byte("echo both-$((1+6))\n"))
	removedConn.waitOutput(`both-7`)
	r.expect(204, "DELETE", "/devices/"+removedDevice.ID.String(), nil)
	if code := removedConn.waitClosed(); code != terminal.CloseAccessLost {
		t.Fatalf("removed: %d", code)
	}
	r.expect(200, "PUT", "/remote-access", map[string]any{"enabled": false})
	if code := keptConn.waitClosed(); code != terminal.CloseAccessLost {
		t.Fatalf("door closed: %d", code)
	}
}

// TestStartPrunesTheOldUsageRecord: a server start deletes usage entries older than 30 days even when nothing new is
// recorded (the terminal is off and never used again).
func TestStartPrunesTheOldUsageRecord(t *testing.T) {
	e := newEnv(t)
	ctx := context.Background()
	for _, age := range []time.Duration{31 * 24 * time.Hour, time.Hour} {
		if _, err := e.st.Pool.Exec(ctx, `INSERT INTO terminal_usage (id, at, kind, by_kind) VALUES ($1, $2, 'enabled', 'computer')`, uuid.New(), time.Now().Add(-age)); err != nil {
			t.Fatal(err)
		}
	}
	withTerminal(t, e, false, httpapi.TerminalSetup{})
	var left int
	if err := e.st.Pool.QueryRow(ctx, `SELECT count(*) FROM terminal_usage`).Scan(&left); err != nil || left != 1 {
		t.Fatalf("rows left %d %v, want 1", left, err)
	}
}
