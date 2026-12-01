// Package relaytest is a fake Loop Now relay for tests: it follows the relay's v1 contract (sign-in codes bound to a
// PKCE challenge and a redirect URI, one-use codes whose replay revokes the credential, hosts by clientId, idempotent
// tunnel bring-up, release) and lets a test act as the browser and break things on purpose.
package relaytest

import (
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"net/url"
	"regexp"
	"sort"
	"strings"
	"sync"
	"testing"
	"time"
	"unicode"
)

// Host is a host the fake knows.
type Host struct {
	ID, ClientID, Account, Hostname, Name string
	TunnelID                              string // empty while it has no tunnel
	RemotePort                            int
	Tunnels                               int // how many tunnels were made for it
	// RelaySecret signs the relay's calls to the host; Online is what GET /v1/hosts reports (SetOnline).
	RelaySecret string
	Online      bool
}

type code struct {
	challenge, redirectURI, account string
	expires                         time.Time
	used                            bool
	credential                      string // issued by the first use
}

// Fake is a running fake relay.
type Fake struct {
	URL string
	// HostLimit is the cap of hosts per account (3 by default).
	HostLimit int
	// NoAccountData plays a relay from before the account object: the code exchange answers without account and
	// GET /v1/account is 404.
	NoAccountData bool

	srv *httptest.Server
	mu  sync.Mutex
	// codes by their value; credentials -> account; hosts by id.
	codes   map[string]*code
	creds   map[string]string
	hosts   map[string]*Host
	calls   []string
	fail    map[string][]failure
	serial  int
	revoked []string
	events  []Event
	down    bool
	// profiles is what the relay knows about each account (SetAccount); an account without one has null email and
	// name.
	profiles map[string]Profile
}

// Profile is the email and name the relay reports for an account; nil is null.
type Profile struct{ Email, Name *string }

// Event is an event a host sent (POST /v1/hosts/{id}/events): the host it was sent for, the body as sent and the
// status the fake answered.
type Event struct {
	HostID string
	Body   map[string]any
	Status int
}

type failure struct {
	status     int
	code       string
	retryAfter int
}

// New starts a fake relay, closed when the test ends.
func New(t testing.TB) *Fake {
	f := &Fake{HostLimit: 3, codes: map[string]*code{}, creds: map[string]string{}, hosts: map[string]*Host{}, fail: map[string][]failure{},
		profiles: map[string]Profile{}}
	f.srv = httptest.NewServer(http.HandlerFunc(f.serve))
	f.URL = f.srv.URL
	t.Cleanup(f.srv.Close)
	return f
}

// Close stops the fake, so later calls fail to connect.
func (f *Fake) Close() { f.srv.Close() }

func random() string {
	b := make([]byte, 32)
	_, _ = rand.Read(b)
	return base64.RawURLEncoding.EncodeToString(b)
}

// Approve plays the person who signs in to account on the /connect page and presses Continue: it checks the page's
// query like the relay does and returns where the browser is sent (the redirect URI with code and state).
func (f *Fake) Approve(connectURL, account string) (string, error) {
	q, err := f.connectQuery(connectURL)
	if err != nil {
		return "", err
	}
	c := random()
	f.mu.Lock()
	f.codes[c] = &code{challenge: q.Get("code_challenge"), redirectURI: q.Get("redirect_uri"), account: account, expires: time.Now().Add(5 * time.Minute)}
	f.mu.Unlock()
	return withQuery(q.Get("redirect_uri"), "code", c, q.Get("state")), nil
}

// Deny plays the person who presses Cancel on the /connect page.
func (f *Fake) Deny(connectURL string) (string, error) {
	q, err := f.connectQuery(connectURL)
	if err != nil {
		return "", err
	}
	return withQuery(q.Get("redirect_uri"), "error", "access_denied", q.Get("state")), nil
}

func withQuery(redirectURI, key, value, state string) string {
	u, _ := url.Parse(redirectURI)
	q := u.Query()
	q.Set(key, value)
	q.Set("state", state)
	u.RawQuery = q.Encode()
	return u.String()
}

func (f *Fake) connectQuery(connectURL string) (url.Values, error) {
	u, err := url.Parse(connectURL)
	if err != nil {
		return nil, err
	}
	if u.Scheme+"://"+u.Host != f.URL || u.Path != "/connect" {
		return nil, fmt.Errorf("not this relay's /connect: %s", connectURL)
	}
	q := u.Query()
	r, err := url.Parse(q.Get("redirect_uri"))
	switch {
	case err != nil || r.Scheme != "http" || r.Hostname() != "127.0.0.1" || r.Port() == "" || r.User != nil || r.Fragment != "":
		return nil, fmt.Errorf("redirect_uri breaks the contract: %q", q.Get("redirect_uri"))
	case q.Get("state") == "" || len(q.Get("state")) > 512:
		return nil, fmt.Errorf("state breaks the contract")
	case len(q.Get("code_challenge")) != 43:
		return nil, fmt.Errorf("code_challenge is not 43 characters")
	case q.Get("code_challenge_method") != "S256":
		return nil, fmt.Errorf("code_challenge_method is not S256")
	case len([]rune(q.Get("host_name"))) > 64:
		return nil, fmt.Errorf("host_name is longer than 64 characters")
	}
	return q, nil
}

// Calls returns the calls made so far, such as "POST /v1/hosts".
func (f *Fake) Calls() []string {
	f.mu.Lock()
	defer f.mu.Unlock()
	return append([]string(nil), f.calls...)
}

// Count returns how often call (such as "POST /v1/hosts/{id}/tunnel") was made; host ids are written {id}.
func (f *Fake) Count(call string) int {
	n := 0
	for _, c := range f.Calls() {
		if c == call {
			n++
		}
	}
	return n
}

// Fail makes the next call of call (such as "POST /v1/hosts/{id}/tunnel") answer status with code.
func (f *Fake) Fail(call string, status int, errCode string) {
	f.FailRetryAfter(call, status, errCode, 0)
}

// FailRetryAfter is Fail with a Retry-After header in seconds.
func (f *Fake) FailRetryAfter(call string, status int, errCode string, retryAfter int) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.fail[call] = append(f.fail[call], failure{status: status, code: errCode, retryAfter: retryAfter})
}

// RevokeAll revokes every credential of account, as signing out elsewhere or a leaked code would.
func (f *Fake) RevokeAll(account string) {
	f.mu.Lock()
	defer f.mu.Unlock()
	for c, a := range f.creds {
		if a == account {
			delete(f.creds, c)
			f.revoked = append(f.revoked, c)
		}
	}
}

// Revoked reports whether credential was revoked.
func (f *Fake) Revoked(credential string) bool {
	f.mu.Lock()
	defer f.mu.Unlock()
	for _, c := range f.revoked {
		if c == credential {
			return true
		}
	}
	return false
}

// Credentials is how many live credentials there are.
func (f *Fake) Credentials() int {
	f.mu.Lock()
	defer f.mu.Unlock()
	return len(f.creds)
}

// Hosts returns copies of the hosts, oldest first.
func (f *Fake) Hosts() []Host {
	f.mu.Lock()
	defer f.mu.Unlock()
	var out []Host
	for _, h := range f.hosts {
		out = append(out, *h)
	}
	sort.Slice(out, func(i, j int) bool { return out[i].ID < out[j].ID })
	return out
}

// SetAccount sets the email and name the relay reports for account (in the code exchange and GET /v1/account), as an
// approval on /connect copies them from the person's profile.
func (f *Fake) SetAccount(account string, email, name *string) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.profiles[account] = Profile{Email: email, Name: name}
}

// accountJSONLocked is the contract's account object of account.
func (f *Fake) accountJSONLocked(account string) map[string]any {
	p := f.profiles[account]
	return map[string]any{"id": account, "email": p.Email, "name": p.Name}
}

// SetOnline sets what GET /v1/hosts reports as the host's online.
func (f *Fake) SetOnline(hostID string, online bool) {
	f.mu.Lock()
	defer f.mu.Unlock()
	if h := f.hosts[hostID]; h != nil {
		h.Online = online
	}
}

// SetName renames a host, as another computer or the relay would.
func (f *Fake) SetName(hostID, name string) {
	f.mu.Lock()
	defer f.mu.Unlock()
	if h := f.hosts[hostID]; h != nil {
		h.Name = name
	}
}

// Recycle deletes a host's tunnel, as the relay's offline recycle does; the next bring-up makes a new one.
func (f *Fake) Recycle(hostID string) {
	f.mu.Lock()
	defer f.mu.Unlock()
	if h := f.hosts[hostID]; h != nil {
		h.TunnelID = ""
	}
}

// AddHost registers a host for account directly, as another computer would.
func (f *Fake) AddHost(account, clientID string) Host {
	f.mu.Lock()
	defer f.mu.Unlock()
	h := f.newHostLocked(account, clientID, "")
	return *h
}

func (f *Fake) newHostLocked(account, clientID, name string) *Host {
	f.serial++
	h := &Host{ID: fmt.Sprintf("00000000-0000-4000-8000-%012d", f.serial), ClientID: clientID, Account: account, Name: name,
		Hostname: fmt.Sprintf("h%011d.loop-now.test", f.serial), RelaySecret: "lnr_" + random()}
	f.hosts[h.ID] = h
	return h
}

// TunnelToken is the run token the fake hands out for a tunnel.
func TunnelToken(tunnelID string) string { return "token-for-" + tunnelID }

func (f *Fake) serve(w http.ResponseWriter, r *http.Request) {
	call := r.Method + " " + r.URL.Path
	var hostID string
	if rest, ok := strings.CutPrefix(r.URL.Path, "/v1/hosts/"); ok {
		hostID, _, _ = strings.Cut(rest, "/")
		call = r.Method + " " + strings.Replace(r.URL.Path, hostID, "{id}", 1)
	}
	f.mu.Lock()
	f.calls = append(f.calls, call)
	if f.down {
		f.mu.Unlock()
		f.recordFailedEvent(call, hostID, r, http.StatusServiceUnavailable)
		writeError(w, http.StatusServiceUnavailable, "unavailable", "The relay is down (the test said so).")
		return
	}
	if q := f.fail[call]; len(q) > 0 {
		fl := q[0]
		f.fail[call] = q[1:]
		f.mu.Unlock()
		f.recordFailedEvent(call, hostID, r, fl.status)
		if fl.retryAfter > 0 {
			w.Header().Set("Retry-After", fmt.Sprint(fl.retryAfter))
		}
		writeError(w, fl.status, fl.code, "injected by the test")
		return
	}
	f.mu.Unlock()
	w.Header().Set("Cache-Control", "no-store")
	switch call {
	case "POST /v1/auth/token":
		f.token(w, r)
		return
	}
	account, credential, ok := f.auth(r)
	if !ok {
		w.Header().Set("WWW-Authenticate", "Bearer")
		writeError(w, http.StatusUnauthorized, "unauthorized", "No valid host credential.")
		return
	}
	switch call {
	case "POST /v1/auth/revoke":
		f.mu.Lock()
		delete(f.creds, credential)
		f.revoked = append(f.revoked, credential)
		f.mu.Unlock()
		w.WriteHeader(http.StatusNoContent)
	case "GET /v1/account":
		if f.NoAccountData {
			writeError(w, http.StatusNotFound, "not_found", "No such path.")
			return
		}
		f.mu.Lock()
		body := map[string]any{"account": f.accountJSONLocked(account)}
		f.mu.Unlock()
		writeJSON(w, http.StatusOK, body)
	case "GET /v1/hosts":
		f.list(w, account)
	case "POST /v1/hosts":
		f.register(w, r, account)
	case "PATCH /v1/hosts/{id}":
		f.rename(w, r, account, hostID)
	case "POST /v1/hosts/{id}/tunnel":
		f.bringUp(w, r, account, hostID)
	case "POST /v1/hosts/{id}/events":
		f.event(w, r, account, hostID)
	case "DELETE /v1/hosts/{id}":
		f.mu.Lock()
		h := f.hosts[hostID]
		if h == nil || h.Account != account {
			f.mu.Unlock()
			writeError(w, http.StatusNotFound, "not_found", "No such host.")
			return
		}
		delete(f.hosts, hostID)
		f.mu.Unlock()
		w.WriteHeader(http.StatusNoContent)
	default:
		writeError(w, http.StatusNotFound, "not_found", "No such path.")
	}
}

func (f *Fake) auth(r *http.Request) (account, credential string, ok bool) {
	credential, ok = strings.CutPrefix(r.Header.Get("Authorization"), "Bearer ")
	if !ok {
		return "", "", false
	}
	f.mu.Lock()
	defer f.mu.Unlock()
	account, ok = f.creds[credential]
	return account, credential, ok
}

func (f *Fake) token(w http.ResponseWriter, r *http.Request) {
	var in struct{ GrantType, Code, CodeVerifier, RedirectURI string }
	if err := json.NewDecoder(r.Body).Decode(&in); err != nil || in.Code == "" || in.CodeVerifier == "" || in.RedirectURI == "" {
		writeError(w, http.StatusBadRequest, "invalid_request", "A field is missing.")
		return
	}
	if in.GrantType != "authorization_code" {
		writeError(w, http.StatusBadRequest, "unsupported_grant_type", "Unsupported grantType.")
		return
	}
	f.mu.Lock()
	defer f.mu.Unlock()
	c := f.codes[in.Code]
	sum := sha256.Sum256([]byte(in.CodeVerifier))
	switch {
	case c == nil || time.Now().After(c.expires):
		writeError(w, http.StatusBadRequest, "invalid_grant", "Unknown or expired code.")
		return
	case c.used:
		delete(f.creds, c.credential)
		f.revoked = append(f.revoked, c.credential)
		writeError(w, http.StatusBadRequest, "invalid_grant", "The code was already used.")
		return
	case base64.RawURLEncoding.EncodeToString(sum[:]) != c.challenge || in.RedirectURI != c.redirectURI:
		writeError(w, http.StatusBadRequest, "invalid_grant", "The verifier or redirectUri does not match.")
		return
	}
	c.used = true
	c.credential = "lnh_" + random()
	f.creds[c.credential] = c.account
	body := map[string]any{"credential": c.credential, "credentialId": "cred-" + c.account, "accountId": c.account, "tokenType": "Bearer"}
	if !f.NoAccountData {
		body["account"] = f.accountJSONLocked(c.account)
	}
	writeJSON(w, http.StatusOK, body)
}

func (f *Fake) register(w http.ResponseWriter, r *http.Request, account string) {
	var in struct{ ClientID, Name string }
	if err := json.NewDecoder(r.Body).Decode(&in); err != nil || len(in.ClientID) < 16 || len(in.ClientID) > 64 || len([]rune(in.Name)) > 64 {
		writeError(w, http.StatusBadRequest, "invalid_request", "clientId or name breaks the rules.")
		return
	}
	f.mu.Lock()
	defer f.mu.Unlock()
	n := 0
	for _, h := range f.hosts {
		if h.Account != account {
			continue
		}
		if h.ClientID == in.ClientID {
			if in.Name != "" {
				h.Name = in.Name
			}
			writeJSON(w, http.StatusOK, map[string]any{"host": f.hostJSON(h), "relaySecret": h.RelaySecret})
			return
		}
		n++
	}
	if n >= f.HostLimit {
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(http.StatusForbidden)
		_ = json.NewEncoder(w).Encode(map[string]any{"error": map[string]any{"code": "host_limit_reached", "message": fmt.Sprintf("This account already has %d hosts.", f.HostLimit), "limit": f.HostLimit}})
		return
	}
	h := f.newHostLocked(account, in.ClientID, in.Name)
	writeJSON(w, http.StatusCreated, map[string]any{"host": f.hostJSON(h), "relaySecret": h.RelaySecret})
}

func (f *Fake) bringUp(w http.ResponseWriter, r *http.Request, account, hostID string) {
	var in struct{ RemotePort int }
	if err := json.NewDecoder(r.Body).Decode(&in); err != nil || in.RemotePort < 1 || in.RemotePort > 65535 {
		writeError(w, http.StatusBadRequest, "invalid_request", "remotePort breaks the rules.")
		return
	}
	f.mu.Lock()
	defer f.mu.Unlock()
	h := f.hosts[hostID]
	if h == nil || h.Account != account {
		writeError(w, http.StatusNotFound, "not_found", "No such host.")
		return
	}
	if h.TunnelID == "" {
		h.Tunnels++
		h.TunnelID = fmt.Sprintf("tunnel-%s-%d", h.ID[len(h.ID)-4:], h.Tunnels)
	}
	h.RemotePort = in.RemotePort
	writeJSON(w, http.StatusOK, map[string]any{"host": f.hostJSON(h), "tunnelToken": TunnelToken(h.TunnelID), "relaySecret": h.RelaySecret})
}

// eventKinds are the kinds the contract knows.
var eventKinds = map[string]bool{"approval_requested": true, "question_asked": true, "task_finished": true, "task_blocked": true, "reply_finished": true}

var (
	eventIDPattern = regexp.MustCompile(`^[A-Za-z0-9_-]{8,64}$`)
	// pathPattern is the contract's path: printable ASCII without spaces, backslashes, quotes, angle brackets,
	// backticks, braces, | or ^, starting with / but not //.
	pathPattern = regexp.MustCompile(`^/[!#-;=?-\[\]_a-z~]*$`)
)

// nameOK is the contract's host name rule (also for agentName, projectName and title, with their own lengths).
func nameOK(v any, maxLen int, required bool) bool {
	if v == nil {
		return !required
	}
	s, ok := v.(string)
	if !ok || s != strings.TrimSpace(s) || s == "" || len([]rune(s)) > maxLen {
		return false
	}
	for _, r := range s {
		if unicode.IsControl(r) || r == 0x2028 || r == 0x2029 || r >= 0x202A && r <= 0x202E || r >= 0x2066 && r <= 0x2069 {
			return false
		}
	}
	return true
}

func (f *Fake) event(w http.ResponseWriter, r *http.Request, account, hostID string) {
	var body map[string]any
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
		writeError(w, http.StatusBadRequest, "invalid_request", "The body is not JSON.")
		return
	}
	id, _ := body["eventId"].(string)
	kind, _ := body["kind"].(string)
	path, isString := body["path"].(string)
	switch {
	case !eventIDPattern.MatchString(id), !eventKinds[kind], !nameOK(body["agentName"], 64, true), !nameOK(body["projectName"], 64, false),
		!nameOK(body["title"], 120, false), body["path"] != nil && (!isString || len(path) > 512 || !pathPattern.MatchString(path) || strings.HasPrefix(path, "//")):
		f.mu.Lock()
		f.events = append(f.events, Event{HostID: hostID, Body: body, Status: http.StatusBadRequest})
		f.mu.Unlock()
		writeError(w, http.StatusBadRequest, "invalid_request", "The event breaks the rules.")
		return
	}
	if at, ok := body["createdAt"].(string); ok {
		if _, err := time.Parse("2006-01-02T15:04:05.000Z", at); err != nil {
			writeError(w, http.StatusBadRequest, "invalid_request", "createdAt is not ISO 8601 in UTC.")
			return
		}
	}
	f.mu.Lock()
	defer f.mu.Unlock()
	h := f.hosts[hostID]
	if h == nil || h.Account != account {
		f.events = append(f.events, Event{HostID: hostID, Body: body, Status: http.StatusNotFound})
		writeError(w, http.StatusNotFound, "not_found", "No such host.")
		return
	}
	f.events = append(f.events, Event{HostID: hostID, Body: body, Status: http.StatusAccepted})
	writeJSON(w, http.StatusAccepted, map[string]any{"accepted": true})
}

// Release deletes a host, as releasing it from another place would.
func (f *Fake) Release(hostID string) {
	f.mu.Lock()
	defer f.mu.Unlock()
	delete(f.hosts, hostID)
}

// recordFailedEvent keeps the body of an event call the fake refused on purpose.
func (f *Fake) recordFailedEvent(call, hostID string, r *http.Request, status int) {
	if call != "POST /v1/hosts/{id}/events" {
		return
	}
	var body map[string]any
	_ = json.NewDecoder(r.Body).Decode(&body)
	f.mu.Lock()
	defer f.mu.Unlock()
	f.events = append(f.events, Event{HostID: hostID, Body: body, Status: status})
}

// Events returns the events the fake accepted, in order.
func (f *Fake) Events() []Event {
	var out []Event
	for _, e := range f.EventCalls() {
		if e.Status == http.StatusAccepted {
			out = append(out, e)
		}
	}
	return out
}

// EventCalls returns every event call, refused ones included, in order.
func (f *Fake) EventCalls() []Event {
	f.mu.Lock()
	defer f.mu.Unlock()
	return append([]Event(nil), f.events...)
}

// SetDown makes every call answer 503 while down, as a relay that fails would.
func (f *Fake) SetDown(down bool) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.down = down
}

func (f *Fake) list(w http.ResponseWriter, account string) {
	f.mu.Lock()
	var mine []*Host
	for _, h := range f.hosts {
		if h.Account == account {
			mine = append(mine, h)
		}
	}
	sort.Slice(mine, func(i, j int) bool { return mine[i].ID < mine[j].ID })
	out := []map[string]any{}
	for _, h := range mine {
		j := f.hostJSON(h)
		j["online"] = h.Online
		out = append(out, j)
	}
	limit := f.HostLimit
	f.mu.Unlock()
	writeJSON(w, http.StatusOK, map[string]any{"hosts": out, "hostLimit": limit})
}

func (f *Fake) rename(w http.ResponseWriter, r *http.Request, account, hostID string) {
	var in struct{ Name *string }
	if err := json.NewDecoder(r.Body).Decode(&in); err != nil || in.Name == nil || *in.Name == "" || len([]rune(*in.Name)) > 64 {
		writeError(w, http.StatusBadRequest, "invalid_request", "name breaks the rules.")
		return
	}
	f.mu.Lock()
	defer f.mu.Unlock()
	h := f.hosts[hostID]
	if h == nil || h.Account != account {
		writeError(w, http.StatusNotFound, "not_found", "No such host.")
		return
	}
	h.Name = *in.Name
	writeJSON(w, http.StatusOK, map[string]any{"host": f.hostJSON(h)})
}

func (f *Fake) hostJSON(h *Host) map[string]any {
	var tunnel, port any
	if h.TunnelID != "" {
		tunnel = h.TunnelID
	}
	if h.RemotePort != 0 {
		port = h.RemotePort
	}
	return map[string]any{"id": h.ID, "hostname": h.Hostname, "url": "https://" + h.Hostname, "name": h.Name, "tunnelId": tunnel,
		"remotePort": port, "createdAt": "2026-11-28T07:30:00.000Z", "lastSeenAt": nil}
}

func writeJSON(w http.ResponseWriter, status int, v any) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(v)
}

func writeError(w http.ResponseWriter, status int, errCode, message string) {
	writeJSON(w, status, map[string]any{"error": map[string]string{"code": errCode, "message": message}})
}
