package httpapi_test

import (
	"bytes"
	"encoding/json"
	"io"
	"log/slog"
	"net/http"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"

	"loop-now/internal/server/relay"
	"loop-now/internal/server/relay/relaytest"
	"loop-now/internal/server/tunnel"
)

// relayEnv is a remote door whose server is signed in to a fake relay, with access from phones on and this computer
// registered (cloudflared is not available here, so the tunnel stays failed, but the relay secret is kept).
type relayEnv struct {
	*remoteEnv
	fake *relaytest.Fake
	acc  *relay.Account
	m    *tunnel.Manager
	logs *syncBuffer // the server's log
}

type syncBuffer struct {
	mu sync.Mutex
	b  bytes.Buffer
}

func (b *syncBuffer) Write(p []byte) (int, error) {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.b.Write(p)
}
func (b *syncBuffer) String() string { b.mu.Lock(); defer b.mu.Unlock(); return b.b.String() }

func newRelayEnv(t *testing.T, signIn bool) *relayEnv {
	t.Helper()
	r := newRemoteEnv(t)
	fake := relaytest.New(t)
	acc := &relay.Account{Client: &relay.Client{BaseURL: fake.URL}, Path: filepath.Join(t.TempDir(), "relay", "host.json"), HostName: func() string { return "Studio Mac" }}
	if err := acc.Load(); err != nil {
		t.Fatal(err)
	}
	m := &tunnel.Manager{Account: acc, Client: acc.Client, Door: r.door, Installer: unsupportedInstaller{}, Log: slog.New(slog.DiscardHandler)}
	acc.OnChange = m.AccountChanged
	t.Cleanup(func() { m.Close(); acc.Close() })
	r.api.Relay = m
	e := &relayEnv{remoteEnv: r, fake: fake, acc: acc, m: m, logs: &syncBuffer{}}
	r.api.Log = slog.New(slog.NewTextHandler(e.logs, nil))
	if !signIn {
		return e
	}
	e.signIn("acct-1")
	r.expect(200, "PUT", "/tunnel", map[string]any{"enabled": true})
	deadline := time.Now().Add(5 * time.Second)
	for acc.RelaySecret() == "" {
		if time.Now().After(deadline) {
			t.Fatal("the relay secret never arrived")
		}
		time.Sleep(10 * time.Millisecond)
	}
	return e
}

// signIn signs the server in to account through the console, playing the browser.
func (e *relayEnv) signIn(account string) {
	e.t.Helper()
	in := decode[relay.SignIn](e.t, e.expect(201, "POST", "/relay-account/sign-in", nil))
	back, err := e.fake.Approve(in.URL, account)
	if err != nil {
		e.t.Fatal(err)
	}
	resp, err := http.Get(back)
	if err != nil {
		e.t.Fatal(err)
	}
	_, _ = io.Copy(io.Discard, resp.Body)
	resp.Body.Close()
}

// relayCall is the relay's signed call to the remote door; at lets a test move its timestamp, sig replaces the
// signature, and invalid marks a call whose headers break the contract on purpose.
type relayCall struct {
	body    string
	at      time.Time
	nonce   string
	sig     string
	secret  string
	invalid bool
}

func (e *relayEnv) call(c relayCall) (int, []byte, http.Header) {
	e.t.Helper()
	if c.at.IsZero() {
		c.at = time.Now()
	}
	if c.nonce == "" {
		c.nonce = "nonce-" + strconv.FormatInt(time.Now().UnixNano(), 36)
	}
	if c.secret == "" {
		c.secret = e.fake.Hosts()[0].RelaySecret
	}
	ts := strconv.FormatInt(c.at.Unix(), 10)
	if c.sig == "" {
		c.sig = relay.Sign(c.secret, http.MethodPost, relay.PairingCodesPath, ts, c.nonce, []byte(c.body))
	}
	req, _ := http.NewRequest(http.MethodPost, e.base+relay.PairingCodesPath, bytes.NewReader([]byte(c.body)))
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("User-Agent", "loop-now-relay/1")
	req.Header.Set(relay.HeaderTimestamp, ts)
	req.Header.Set(relay.HeaderNonce, c.nonce)
	req.Header.Set(relay.HeaderSignature, c.sig)
	if c.invalid {
		req.Header.Set("X-Contract-Invalid-Request", "1")
	}
	resp, err := e.v.Client().Do(req)
	if err != nil {
		e.t.Fatal(err)
	}
	defer resp.Body.Close()
	b, _ := io.ReadAll(resp.Body)
	return resp.StatusCode, b, resp.Header
}

func TestTheRelaysSignedCallMakesAPairingCodeForTheBrowser(t *testing.T) {
	e := newRelayEnv(t, true)
	status, body, hdr := e.call(relayCall{body: `{"deviceName":"Mac · Chrome"}`})
	if status != http.StatusOK {
		t.Fatalf("signed call: %d %s", status, body)
	}
	if hdr.Get("Cache-Control") != "no-store" {
		t.Fatalf("Cache-Control %q", hdr.Get("Cache-Control"))
	}
	got := decode[struct {
		Code      string `json:"code"`
		ExpiresIn int    `json:"expiresIn"`
	}](t, body)
	if got.Code == "" || got.ExpiresIn != 120 {
		t.Fatalf("answer: %s", body)
	}
	// The browser the relay sends to /pair#<code> redeems it like a QR code; the device gets the relay's name.
	p := e.phone()
	status, out, _ := p.do("POST", "/device-sessions", map[string]any{"code": got.Code})
	if status != http.StatusCreated {
		t.Fatalf("redeem: %d %s", status, out)
	}
	if d := decode[struct{ Name string }](t, out); d.Name != "Mac · Chrome" {
		t.Fatalf("device %s", out)
	}
	if status, out, _ := p.do("GET", "/context", nil); status != http.StatusOK {
		t.Fatalf("the paired browser cannot use the console: %d %s", status, out)
	}
}

func TestTheRelaysSignedCallIsRefusedWhenItIsNotRight(t *testing.T) {
	e := newRelayEnv(t, true)
	nonce := "nonce-replayed-000000"
	at := time.Now()
	if status, body, _ := e.call(relayCall{body: `{}`, at: at, nonce: nonce}); status != http.StatusOK {
		t.Fatalf("first call: %d %s", status, body)
	}
	var messages []string
	for name, c := range map[string]relayCall{
		"replayed":          {body: `{}`, at: at, nonce: nonce},
		"121 seconds late":  {body: `{}`, at: time.Now().Add(-121 * time.Second)},
		"121 seconds early": {body: `{}`, at: time.Now().Add(121 * time.Second)},
		"another secret":    {body: `{}`, secret: "lnr_not-this-hosts-secret-000000000000000000000"},
		"wrong signature":   {body: `{}`, sig: "0000000000000000000000000000000000000000000000000000000000000000"},
		"malformed":         {body: `{}`, sig: "NOT-HEX", invalid: true},
	} {
		status, body, _ := e.call(c)
		if status != http.StatusUnauthorized {
			t.Fatalf("%s: %d %s", name, status, body)
		}
		messages = append(messages, string(body))
	}
	for _, m := range messages[1:] {
		if m != messages[0] {
			t.Fatalf("a refusal tells which check failed: %s vs %s", m, messages[0])
		}
	}
	// A body that changed after signing is refused.
	ts := strconv.FormatInt(time.Now().Unix(), 10)
	sig := relay.Sign(e.fake.Hosts()[0].RelaySecret, http.MethodPost, relay.PairingCodesPath, ts, "nonce-tampered-0000000", []byte(`{"deviceName":"A"}`))
	req, _ := http.NewRequest(http.MethodPost, e.base+relay.PairingCodesPath, bytes.NewReader([]byte(`{"deviceName":"B"}`)))
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set(relay.HeaderTimestamp, ts)
	req.Header.Set(relay.HeaderNonce, "nonce-tampered-0000000")
	req.Header.Set(relay.HeaderSignature, sig)
	resp, err := e.v.Client().Do(req)
	if err != nil {
		t.Fatal(err)
	}
	resp.Body.Close()
	if resp.StatusCode != http.StatusUnauthorized {
		t.Fatalf("tampered body: %d", resp.StatusCode)
	}
	// A device name that breaks the rules is refused after the signature checked out.
	if status, body, _ := e.call(relayCall{body: `{"deviceName":"bell\u0007"}`, invalid: true}); status != http.StatusUnprocessableEntity {
		t.Fatalf("bad device name: %d %s", status, body)
	}
	// A body over 16 KiB is refused like every other failed check, even when signed right.
	big, _ := json.Marshal(map[string]string{"deviceName": string(bytes.Repeat([]byte("x"), 17<<10))})
	status, body, _ := e.call(relayCall{body: string(big), invalid: true})
	if status != http.StatusUnauthorized || string(body) != messages[0] {
		t.Fatalf("17 KiB body: %d %s", status, body)
	}
	// This computer's log says why, and from where.
	logs := e.logs.String()
	for _, want := range []string{"16 KiB", "address=127.0.0.1"} {
		if !strings.Contains(logs, want) {
			t.Fatalf("the refusal log lacks %q:\n%s", want, logs)
		}
	}
	if strings.Contains(logs, "address=0x") {
		t.Fatalf("the refusal log prints a pointer as the address:\n%s", logs)
	}
}

func TestTheRelaysSignedCallIsRefusedWithAccessFromPhonesOff(t *testing.T) {
	e := newRelayEnv(t, true)
	e.expect(200, "PUT", "/tunnel", map[string]any{"enabled": false})
	if status, body, _ := e.call(relayCall{body: `{}`}); status != http.StatusUnauthorized {
		t.Fatalf("access off: %d %s", status, body)
	}
}

func TestTheRelaysSignedCallIsNotOfferedAtTheLocalDoor(t *testing.T) {
	e := newRelayEnv(t, true)
	ts := strconv.FormatInt(time.Now().Unix(), 10)
	sig := relay.Sign(e.fake.Hosts()[0].RelaySecret, http.MethodPost, relay.PairingCodesPath, ts, "nonce-local-door-00000", []byte(`{}`))
	e.expect(403, "POST", "/relay/pairing-codes", map[string]any{},
		relay.HeaderTimestamp, ts, relay.HeaderNonce, "nonce-local-door-00000", relay.HeaderSignature, sig)
}

func TestComputerNameEndpoints(t *testing.T) {
	e := newRelayEnv(t, true)
	got := decode[relay.Computer](t, e.expect(200, "GET", "/computer", nil))
	if got.Name != "Studio Mac" || got.DefaultName != "Studio Mac" || got.Custom {
		t.Fatalf("default: %+v", got)
	}
	got = decode[relay.Computer](t, e.expect(200, "PATCH", "/computer", map[string]any{"name": "  Office iMac "}))
	if got.Name != "Office iMac" || !got.Custom {
		t.Fatalf("renamed: %+v", got)
	}
	if name := e.fake.Hosts()[0].Name; name != "Office iMac" {
		t.Fatalf("the relay calls it %q", name)
	}
	e.expect(422, "PATCH", "/computer", map[string]any{"name": "line break"})
	e.expect(422, "PATCH", "/computer", map[string]any{}, "X-Contract-Invalid-Request", "1")
	got = decode[relay.Computer](t, e.expect(200, "PATCH", "/computer", map[string]any{"name": nil}))
	if got.Name != "Studio Mac" || got.Custom {
		t.Fatalf("back to the default: %+v", got)
	}
	// Only the person at this computer renames it.
	p := e.phone()
	p.pair()
	if status, body, _ := p.do("GET", "/computer", nil); status != http.StatusForbidden {
		t.Fatalf("at the remote door: %d %s", status, body)
	}
}

func TestRelayHostsEndpoint(t *testing.T) {
	e := newRelayEnv(t, false)
	if got := decode[struct{ Hosts []tunnel.ListedHost }](t, e.expect(200, "GET", "/relay/hosts", nil)); len(got.Hosts) != 0 {
		t.Fatalf("signed out: %+v", got)
	}
	e = newRelayEnv(t, true)
	other := e.fake.AddHost("acct-1", "another-computer-0001")
	e.fake.SetName(other.ID, "Laptop")
	e.fake.SetOnline(other.ID, true)
	got := decode[struct{ Hosts []tunnel.ListedHost }](t, e.expect(200, "GET", "/relay/hosts", nil))
	if len(got.Hosts) != 2 || !got.Hosts[0].Self || got.Hosts[0].Name == nil || *got.Hosts[0].Name != "Studio Mac" ||
		got.Hosts[1].Self || !got.Hosts[1].Online || got.Hosts[1].OpenURL != e.fake.URL+"/open/"+other.ID {
		t.Fatalf("hosts: %+v", got.Hosts)
	}
	// A paired device may list them; an unpaired one may not.
	paired := e.phone()
	paired.pair()
	if status, body, _ := paired.do("GET", "/relay/hosts", nil); status != http.StatusOK {
		t.Fatalf("paired device: %d %s", status, body)
	}
	if status, body, _ := e.phone().do("GET", "/relay/hosts", nil); status != http.StatusUnauthorized {
		t.Fatalf("unpaired device: %d %s", status, body)
	}
	// The relay failing with nothing cached.
	e.m.ForgetHosts()
	e.fake.Fail("GET /v1/hosts", 502, "upstream_error")
	e.expect(502, "GET", "/relay/hosts", nil)
}

func TestRelayOpenLinkEndpoint(t *testing.T) {
	e := newRelayEnv(t, false)
	if got := decode[struct{ URL *string }](t, e.expect(200, "GET", "/relay/open-link", nil)); got.URL != nil {
		t.Fatalf("signed out: %v", *got.URL)
	}
	e = newRelayEnv(t, true)
	want := e.fake.URL + "/open/" + e.fake.Hosts()[0].ID
	if got := decode[struct{ URL *string }](t, e.expect(200, "GET", "/relay/open-link", nil)); got.URL == nil || *got.URL != want {
		t.Fatalf("signed in: %v", got.URL)
	}
	// The pair page reads it without a device session.
	status, body, _ := e.phone().do("GET", "/relay/open-link", nil)
	if got := decode[struct{ URL *string }](t, body); status != http.StatusOK || got.URL == nil || *got.URL != want {
		t.Fatalf("at the remote door: %d %s", status, body)
	}
}

func TestComputerAndRelayEndpointsWithoutARelay(t *testing.T) {
	e := newEnv(t)
	if got := decode[relay.Computer](t, e.expect(200, "GET", "/computer", nil)); got.Name == "" || got.Name != got.DefaultName {
		t.Fatalf("%+v", got)
	}
	e.expect(409, "PATCH", "/computer", map[string]any{"name": "Office iMac"})
	if got := decode[struct{ Hosts []tunnel.ListedHost }](t, e.expect(200, "GET", "/relay/hosts", nil)); len(got.Hosts) != 0 {
		t.Fatalf("%+v", got)
	}
	if got := decode[struct{ URL *string }](t, e.expect(200, "GET", "/relay/open-link", nil)); got.URL != nil {
		t.Fatalf("%v", *got.URL)
	}
}

func TestNotificationSettingsEndpoints(t *testing.T) {
	e := newRelayEnv(t, false)
	got := decode[relay.NotificationSettings](t, e.expect(200, "GET", "/notification-settings", nil))
	if got != relay.DefaultNotify {
		t.Fatalf("default: %+v", got)
	}
	if got != (relay.NotificationSettings{Enabled: true}) {
		t.Fatalf("on by default: %+v", got)
	}
	want := relay.NotificationSettings{}
	body := map[string]any{"enabled": false}
	if got := decode[relay.NotificationSettings](t, e.expect(200, "PUT", "/notification-settings", body)); got != want {
		t.Fatalf("after PUT: %+v", got)
	}
	if got := decode[relay.NotificationSettings](t, e.expect(200, "GET", "/notification-settings", nil)); got != want || e.acc.Notify() != want {
		t.Fatalf("read back: %+v, kept %+v", got, e.acc.Notify())
	}
	e.expect(422, "PUT", "/notification-settings", map[string]any{}, "X-Contract-Invalid-Request", "1")
	e.expect(422, "PUT", "/notification-settings", map[string]any{"enabled": "yes"}, "X-Contract-Invalid-Request", "1")
	// The kinds are chosen on each phone, not here.
	e.expect(422, "PUT", "/notification-settings", map[string]any{"enabled": true, "replyFinished": true}, "X-Contract-Invalid-Request", "1")
	if e.acc.Notify() != want {
		t.Fatalf("a refused PUT changed the settings: %+v", e.acc.Notify())
	}
	// A paired phone may read and change them too.
	p := e.phone()
	p.pair()
	if status, b, _ := p.do("GET", "/notification-settings", nil); status != http.StatusOK || string(b) != `{"enabled":false}`+"\n" && string(b) != `{"enabled":false}` {
		t.Fatalf("at the remote door: %d %s", status, b)
	}
	// A server that could not read its relay file cannot keep them.
	e.api.Relay = nil
	if got := decode[relay.NotificationSettings](t, e.expect(200, "GET", "/notification-settings", nil)); got != relay.DefaultNotify {
		t.Fatalf("without a relay file: %+v", got)
	}
	e.expect(409, "PUT", "/notification-settings", body)
}
