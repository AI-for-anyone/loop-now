package relay_test

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"log/slog"
	"net/http"
	"net/url"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"testing"
	"time"

	"loop-now/internal/server/apperr"
	"loop-now/internal/server/relay"
	"loop-now/internal/server/relay/relaytest"
)

type lockedBuffer struct {
	mu sync.Mutex
	b  bytes.Buffer
}

func (l *lockedBuffer) Write(p []byte) (int, error) {
	l.mu.Lock()
	defer l.mu.Unlock()
	return l.b.Write(p)
}
func (l *lockedBuffer) String() string { l.mu.Lock(); defer l.mu.Unlock(); return l.b.String() }

type accountEnv struct {
	t       *testing.T
	fake    *relaytest.Fake
	acc     *relay.Account
	logs    *lockedBuffer
	changes chan struct{}
}

func newAccount(t *testing.T) *accountEnv {
	t.Helper()
	fake := relaytest.New(t)
	logs := &lockedBuffer{}
	e := &accountEnv{t: t, fake: fake, logs: logs, changes: make(chan struct{}, 10)}
	e.acc = &relay.Account{Client: &relay.Client{BaseURL: fake.URL}, Path: filepath.Join(t.TempDir(), "relay", "host.json"),
		HostName: func() string { return "Studio Mac" }, Log: slog.New(slog.NewTextHandler(logs, &slog.HandlerOptions{Level: slog.LevelDebug})),
		OnChange: func() { e.changes <- struct{}{} }}
	if err := e.acc.Load(); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(e.acc.Close)
	return e
}

// browse is the system browser following a redirect back to the server: it returns the status and the page.
func browse(t *testing.T, target string) (int, string) {
	t.Helper()
	resp, err := http.Get(target)
	if err != nil {
		t.Fatalf("GET %s: %v", target, err)
	}
	defer resp.Body.Close()
	b, _ := io.ReadAll(resp.Body)
	return resp.StatusCode, string(b)
}

func (e *accountEnv) signIn(account string) relay.SignIn {
	e.t.Helper()
	in, err := e.acc.StartSignIn()
	if err != nil {
		e.t.Fatal(err)
	}
	back, err := e.fake.Approve(in.URL, account)
	if err != nil {
		e.t.Fatal(err)
	}
	if status, body := browse(e.t, back); status != 200 || !strings.Contains(body, "Signed in") {
		e.t.Fatalf("callback answered %d: %s", status, body)
	}
	return in
}

func readFile(t *testing.T, path string) relay.File {
	t.Helper()
	data, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	var f relay.File
	if err := json.Unmarshal(data, &f); err != nil {
		t.Fatal(err)
	}
	return f
}

func TestSignInWithPKCEStoresThePrivateCredential(t *testing.T) {
	e := newAccount(t)
	in, err := e.acc.StartSignIn()
	if err != nil {
		t.Fatal(err)
	}
	u, _ := url.Parse(in.URL)
	q := u.Query()
	redirect, _ := url.Parse(q.Get("redirect_uri"))
	if u.Path != "/connect" || q.Get("code_challenge_method") != "S256" || len(q.Get("code_challenge")) != 43 || len(q.Get("state")) < 43 ||
		redirect.Scheme != "http" || redirect.Hostname() != "127.0.0.1" || redirect.Path != relay.CallbackPath || q.Get("host_name") != "Studio Mac" {
		t.Fatalf("connect URL breaks the contract: %s", in.URL)
	}
	if d := time.Until(in.ExpiresAt); d < 9*time.Minute || d > 10*time.Minute {
		t.Fatalf("the sign-in waits 10 minutes, expires in %v", d)
	}
	if st := e.acc.Status(); st.SignIn == nil || st.SignIn.URL != in.URL || st.SignedIn {
		t.Fatalf("status while waiting: %+v", st)
	}
	back, err := e.fake.Approve(in.URL, "acct-1")
	if err != nil {
		t.Fatal(err)
	}
	status, body := browse(t, back)
	if status != 200 || !strings.Contains(body, "Signed in") || !strings.Contains(body, "已登录") { // check-english: zh (the page shows both languages)
		t.Fatalf("callback page %d: %s", status, body)
	}
	select {
	case <-e.changes:
	case <-time.After(2 * time.Second):
		t.Fatal("OnChange was not called after the sign-in")
	}
	st := e.acc.Status()
	if !st.SignedIn || st.AccountID == nil || *st.AccountID != "acct-1" || st.SignedInAt == nil || st.SignIn != nil || st.Error != nil || st.RelayURL != e.fake.URL {
		t.Fatalf("status after sign-in: %+v", st)
	}
	f := readFile(t, e.acc.Path)
	if !strings.HasPrefix(f.Credential, "lnh_") || f.AccountID != "acct-1" || f.RelayURL != e.fake.URL || f.ClientID == "" {
		t.Fatalf("file: %+v", f)
	}
	if runtime.GOOS != "windows" {
		info, _ := os.Stat(e.acc.Path)
		dir, _ := os.Stat(filepath.Dir(e.acc.Path))
		if info.Mode().Perm() != 0o600 || dir.Mode().Perm() != 0o700 {
			t.Fatalf("file mode %v, folder mode %v; want 0600 and 0700", info.Mode().Perm(), dir.Mode().Perm())
		}
	}
	if strings.Contains(e.logs.String(), f.Credential) {
		t.Fatal("the credential was logged")
	}
	if e.acc.Credential() != f.Credential {
		t.Fatal("Credential() differs from the file")
	}
	// The callback listened once: the port is closed now.
	waitClosed(t, back)
}

func waitClosed(t *testing.T, target string) {
	t.Helper()
	deadline := time.Now().Add(3 * time.Second)
	for {
		resp, err := http.Get(target)
		if err != nil {
			return
		}
		resp.Body.Close()
		if time.Now().After(deadline) {
			t.Fatalf("the sign-in's listener still answers %s (%d)", target, resp.StatusCode)
		}
		time.Sleep(20 * time.Millisecond)
	}
}

func TestSignInRefusesAWrongStateAndKeepsWaiting(t *testing.T) {
	e := newAccount(t)
	in, _ := e.acc.StartSignIn()
	back, _ := e.fake.Approve(in.URL, "acct-1")
	u, _ := url.Parse(back)
	q := u.Query()
	q.Set("state", "someone-elses-state")
	u.RawQuery = q.Encode()
	if status, _ := browse(t, u.String()); status != http.StatusBadRequest {
		t.Fatalf("a wrong state answered %d", status)
	}
	if st := e.acc.Status(); st.SignedIn || st.SignIn == nil {
		t.Fatalf("after a wrong state the sign-in still waits: %+v", st)
	}
	if status, _ := browse(t, back); status != 200 {
		t.Fatalf("the right return answered %d", status)
	}
	if !e.acc.Status().SignedIn {
		t.Fatal("not signed in after the right return")
	}
	if e.fake.Count("POST /v1/auth/token") != 1 {
		t.Fatalf("token calls: %v", e.fake.Calls())
	}
}

func TestSignInCancelledInTheBrowser(t *testing.T) {
	e := newAccount(t)
	in, _ := e.acc.StartSignIn()
	back, _ := e.fake.Deny(in.URL)
	if status, body := browse(t, back); status != 200 || !strings.Contains(body, "cancelled") {
		t.Fatalf("cancel page %d: %s", status, body)
	}
	st := e.acc.Status()
	if st.SignedIn || st.SignIn != nil || st.Error == nil || !strings.Contains(*st.Error, "cancelled") {
		t.Fatalf("status after cancel: %+v", st)
	}
	if e.fake.Count("POST /v1/auth/token") != 0 {
		t.Fatal("a cancelled sign-in exchanged a code")
	}
	waitClosed(t, back)
}

func TestSignInTimesOut(t *testing.T) {
	e := newAccount(t)
	e.acc.SignInTTL = 100 * time.Millisecond
	in, _ := e.acc.StartSignIn()
	back, _ := e.fake.Approve(in.URL, "acct-1")
	deadline := time.Now().Add(3 * time.Second)
	for e.acc.Status().SignIn != nil {
		if time.Now().After(deadline) {
			t.Fatal("the sign-in did not time out")
		}
		time.Sleep(10 * time.Millisecond)
	}
	st := e.acc.Status()
	if st.SignedIn || st.Error == nil || !strings.Contains(*st.Error, "timed out") {
		t.Fatalf("status after the timeout: %+v", st)
	}
	waitClosed(t, back)
}

func TestSignInWithARefusedCode(t *testing.T) {
	e := newAccount(t)
	in, _ := e.acc.StartSignIn()
	back, _ := e.fake.Approve(in.URL, "acct-1")
	e.fake.Fail("POST /v1/auth/token", 400, "invalid_grant")
	if status, body := browse(t, back); status != http.StatusBadGateway || !strings.Contains(body, "failed") {
		t.Fatalf("failure page %d: %s", status, body)
	}
	st := e.acc.Status()
	if st.SignedIn || st.Error == nil || !strings.Contains(*st.Error, "invalid_grant") {
		t.Fatalf("status after a refused code: %+v", st)
	}
}

func TestCancelAndRestartReplaceTheWaitingSignIn(t *testing.T) {
	e := newAccount(t)
	first, _ := e.acc.StartSignIn()
	firstBack, _ := e.fake.Approve(first.URL, "acct-1")
	second, err := e.acc.StartSignIn()
	if err != nil {
		t.Fatal(err)
	}
	waitClosed(t, firstBack)
	e.acc.CancelSignIn()
	secondBack, _ := e.fake.Approve(second.URL, "acct-1")
	waitClosed(t, secondBack)
	if st := e.acc.Status(); st.SignIn != nil || st.SignedIn {
		t.Fatalf("after cancel: %+v", st)
	}
}

func TestStartSignInWhileSignedInIsRefused(t *testing.T) {
	e := newAccount(t)
	e.signIn("acct-1")
	if _, err := e.acc.StartSignIn(); !apperr.Is(err, apperr.CodeRelaySignedIn) {
		t.Fatalf("got %v, want relay_signed_in", err)
	}
}

func TestSignOutRevokesAndDeletesTheCredential(t *testing.T) {
	e := newAccount(t)
	e.signIn("acct-1")
	if err := e.acc.SetTunnelEnabled(true); err != nil {
		t.Fatal(err)
	}
	if err := e.acc.SetHost("host-1", "abc.loop-now.test"); err != nil {
		t.Fatal(err)
	}
	cred := e.acc.Credential()
	clientID := e.acc.ClientID()
	e.acc.SignOut(context.Background())
	if !e.fake.Revoked(cred) {
		t.Fatal("the relay did not revoke the credential")
	}
	f := readFile(t, e.acc.Path)
	if f.Credential != "" || f.AccountID != "" || f.SignedInAt != nil || f.TunnelEnabled || f.ClientID != clientID || f.HostID != "host-1" {
		t.Fatalf("file after sign-out: %+v", f)
	}
	if e.acc.Status().SignedIn {
		t.Fatal("still signed in")
	}
}

func TestSignOutWhenTheRelayIsDownStillForgets(t *testing.T) {
	e := newAccount(t)
	e.signIn("acct-1")
	e.fake.Close()
	e.acc.SignOut(context.Background())
	if f := readFile(t, e.acc.Path); f.Credential != "" {
		t.Fatal("the credential was kept")
	}
}

func TestForgetOnlyTheRefusedCredential(t *testing.T) {
	e := newAccount(t)
	e.signIn("acct-1")
	<-e.changes
	_ = e.acc.SetTunnelEnabled(true)
	e.acc.Forget("lnh_some-older-credential")
	if !e.acc.Status().SignedIn {
		t.Fatal("an older credential's refusal signed the newer one out")
	}
	e.acc.Forget(e.acc.Credential())
	st := e.acc.Status()
	if st.SignedIn || st.Error == nil || !e.acc.TunnelEnabled() {
		t.Fatalf("after Forget (the switch stays on): %+v", st)
	}
	select {
	case <-e.changes:
	case <-time.After(time.Second):
		t.Fatal("OnChange was not called after Forget")
	}
}

func TestAFileOfAnotherRelayReadsAsSignedOut(t *testing.T) {
	e := newAccount(t)
	e.signIn("acct-1")
	_ = e.acc.SetHost("host-1", "abc.loop-now.test")
	clientID := e.acc.ClientID()
	other := &relay.Account{Client: &relay.Client{BaseURL: "https://relay.example.test"}, Path: e.acc.Path}
	if err := other.Load(); err != nil {
		t.Fatal(err)
	}
	if other.Status().SignedIn || other.Credential() != "" || other.ClientID() != clientID {
		t.Fatalf("another relay sees: %+v", other.Status())
	}
	if id, _ := other.Host(); id != "" {
		t.Fatal("another relay sees the host")
	}
}

func TestLoadMakesTheFilePrivate(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("file modes")
	}
	e := newAccount(t)
	_ = os.Chmod(e.acc.Path, 0o644)
	if err := e.acc.Load(); err != nil {
		t.Fatal(err)
	}
	if info, _ := os.Stat(e.acc.Path); info.Mode().Perm() != 0o600 {
		t.Fatalf("mode %v", info.Mode().Perm())
	}
}

func TestChallengeOfIsS256(t *testing.T) {
	// RFC 7636 appendix B.
	if got := relay.ChallengeOf("dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk"); got != "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM" {
		t.Fatalf("got %s", got)
	}
}

func TestTheRelaySecretIsKeptPrivatelyWithTheHost(t *testing.T) {
	e := newAccount(t)
	if err := e.acc.SetHost("host-1", "h1.loop-now.test"); err != nil {
		t.Fatal(err)
	}
	if err := e.acc.SetRelaySecret("lnr_the-secret-of-this-host-0000000000000000000"); err != nil {
		t.Fatal(err)
	}
	if info, _ := os.Stat(e.acc.Path); runtime.GOOS != "windows" && info.Mode().Perm() != 0o600 {
		t.Fatalf("mode %v", info.Mode().Perm())
	}
	again := &relay.Account{Client: e.acc.Client, Path: e.acc.Path}
	if err := again.Load(); err != nil {
		t.Fatal(err)
	}
	if again.RelaySecret() != "lnr_the-secret-of-this-host-0000000000000000000" {
		t.Fatalf("after a restart the secret is %q", again.RelaySecret())
	}
	// Signing out keeps the host (its address stays reserved), so its secret stays too.
	e.signIn("acct-1")
	e.acc.SignOut(context.Background())
	if e.acc.RelaySecret() == "" {
		t.Fatal("signing out forgot the host's secret")
	}
	// Forgetting the host forgets its secret.
	if err := e.acc.SetHost("", ""); err != nil {
		t.Fatal(err)
	}
	if e.acc.RelaySecret() != "" {
		t.Fatal("the secret outlived its host")
	}
	if strings.Contains(e.logs.String(), "the-secret-of-this-host") {
		t.Fatal("the secret was logged")
	}
}

func TestTheComputerNameDefaultsAndCanBeChanged(t *testing.T) {
	e := newAccount(t)
	if got := e.acc.Computer(); got.Name != "Studio Mac" || got.DefaultName != "Studio Mac" || got.Custom {
		t.Fatalf("fresh computer: %+v", got)
	}
	if err := e.acc.SetName("  Lei’s 书房 Mac  "); err != nil { // check-english: zh (a name in Chinese stays as typed)
		t.Fatal(err)
	}
	if got := e.acc.Computer(); got.Name != "Lei’s 书房 Mac" || got.DefaultName != "Studio Mac" || !got.Custom { // check-english: zh (a name in Chinese stays as typed)
		t.Fatalf("after a change: %+v", got)
	}
	again := &relay.Account{Client: e.acc.Client, Path: e.acc.Path, HostName: func() string { return "Studio Mac" }}
	if err := again.Load(); err != nil || again.Computer().Name != "Lei’s 书房 Mac" { // check-english: zh (as above)
		t.Fatalf("after a restart: %+v %v", again.Computer(), err)
	}
	// The sign-in page shows the name the person chose.
	in, err := e.acc.StartSignIn()
	if err != nil {
		t.Fatal(err)
	}
	if u, _ := url.Parse(in.URL); u.Query().Get("host_name") != "Lei’s 书房 Mac" { // check-english: zh (as above)
		t.Fatalf("host_name = %q", u.Query().Get("host_name"))
	}
	e.acc.CancelSignIn()
	if err := e.acc.SetName(""); err != nil {
		t.Fatal(err)
	}
	if got := e.acc.Computer(); got.Name != "Studio Mac" || got.Custom {
		t.Fatalf("back to the default: %+v", got)
	}
}

func TestComputerNamesThatBreakTheRulesAreRefused(t *testing.T) {
	e := newAccount(t)
	for _, name := range []string{strings.Repeat("x", 65), "tab\there", "bell\a", "evil\u202egpj.exe", "isolate\u2067x", "line\u2028break", "para\u2029graph", "c1\u0085x", "   ", "bad\xffutf8"} {
		err := e.acc.SetName(name)
		if name == "   " {
			// Only spaces is no name: back to the default.
			if err != nil || e.acc.Computer().Custom {
				t.Fatalf("%q: %v %+v", name, err, e.acc.Computer())
			}
			continue
		}
		if !apperr.Is(err, apperr.CodeValidationFailed) {
			t.Fatalf("%q was accepted: %v", name, err)
		}
	}
	if err := e.acc.SetName(strings.Repeat("名", 64)); err != nil { // check-english: zh (64 characters, not bytes)
		t.Fatalf("64 characters were refused: %v", err)
	}
}

func TestDefaultNameOf(t *testing.T) {
	for raw, want := range map[string]string{
		"Lei’s MacBook Pro":     "Lei’s MacBook Pro",
		"studio.local":          "studio",
		"studio.local.":         "studio",
		" Studio\tMac\n":        "Studio Mac",
		"evil\u202eMac":         "evilMac",
		"":                      "",
		strings.Repeat("a", 80): strings.Repeat("a", 64),
	} {
		if got := relay.DefaultNameOf(raw); got != want {
			t.Errorf("DefaultNameOf(%q) = %q, want %q", raw, got, want)
		}
	}
}

func TestComputerNameOnThisMachine(t *testing.T) {
	name := relay.ComputerName()
	if name == "" {
		t.Fatal("this computer has no name")
	}
	if runtime.GOOS == "darwin" {
		out, err := exec.Command("scutil", "--get", "ComputerName").Output()
		if err == nil && strings.TrimSpace(string(out)) != "" && name != relay.DefaultNameOf(string(out)) {
			t.Fatalf("ComputerName() = %q, scutil says %q", name, out)
		}
	}
}

func TestNotificationSettingsDefaultAndAreKept(t *testing.T) {
	e := newAccount(t)
	want := relay.NotificationSettings{Enabled: true, ApprovalRequested: true, QuestionAsked: true, TaskFinished: true, TaskBlocked: true}
	if got := e.acc.Notify(); got != want {
		t.Fatalf("fresh computer: %+v", got)
	}
	if strings.Contains(string(mustRead(t, e.acc.Path)), "notify") {
		t.Fatal("the defaults were written to the file; a later change of the defaults would not reach this computer")
	}
	changed := relay.NotificationSettings{Enabled: true, QuestionAsked: true, ReplyFinished: true}
	if err := e.acc.SetNotify(changed); err != nil {
		t.Fatal(err)
	}
	again := &relay.Account{Client: e.acc.Client, Path: e.acc.Path}
	if err := again.Load(); err != nil || again.Notify() != changed {
		t.Fatalf("after a restart: %+v %v", again.Notify(), err)
	}
	// Signing in and out keeps the person's choice.
	e.signIn("acct-1")
	e.acc.SignOut(context.Background())
	if got := e.acc.Notify(); got != changed {
		t.Fatalf("after signing out: %+v", got)
	}
	// So does a file of another relay, read as signed out.
	other := &relay.Account{Client: &relay.Client{BaseURL: "https://relay.example.test"}, Path: e.acc.Path}
	if err := other.Load(); err != nil || other.Notify() != changed {
		t.Fatalf("another relay: %+v %v", other.Notify(), err)
	}
	off := relay.NotificationSettings{}
	if err := e.acc.SetNotify(off); err != nil || e.acc.Notify() != off {
		t.Fatalf("all off: %+v %v", e.acc.Notify(), err)
	}
}

func TestNotificationSettingsAllowKinds(t *testing.T) {
	s := relay.NotificationSettings{Enabled: true, ApprovalRequested: true, TaskBlocked: true}
	for kind, want := range map[string]bool{
		relay.KindApprovalRequested: true, relay.KindQuestionAsked: false, relay.KindTaskFinished: false,
		relay.KindTaskBlocked: true, relay.KindReplyFinished: false, "something_else": false,
	} {
		if got := s.Allows(kind); got != want {
			t.Errorf("%s: %v", kind, got)
		}
	}
	s.Enabled = false
	if s.Allows(relay.KindApprovalRequested) {
		t.Error("the switch is off but a kind is allowed")
	}
}

func mustRead(t *testing.T, path string) []byte {
	t.Helper()
	b, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	return b
}

func TestEnsureHostRegistersOnce(t *testing.T) {
	e := newAccount(t)
	e.signIn("acct-1")
	ctx := context.Background()
	id, err := e.acc.EnsureHost(ctx, e.acc.Credential())
	if err != nil {
		t.Fatal(err)
	}
	hosts := e.fake.Hosts()
	if len(hosts) != 1 || hosts[0].ID != id || hosts[0].ClientID != e.acc.ClientID() || hosts[0].Name != "Studio Mac" {
		t.Fatalf("relay hosts: %+v (id %s)", hosts, id)
	}
	if got, hostname := e.acc.Host(); got != id || hostname != hosts[0].Hostname || e.acc.RelaySecret() != hosts[0].RelaySecret {
		t.Fatalf("kept host %s %s", got, hostname)
	}
	again, err := e.acc.EnsureHost(ctx, e.acc.Credential())
	if err != nil || again != id || e.fake.Count("POST /v1/hosts") != 1 {
		t.Fatalf("second call: %s %v, %d registrations", again, err, e.fake.Count("POST /v1/hosts"))
	}
	if strings.Contains(e.logs.String(), hosts[0].RelaySecret) {
		t.Fatal("the secret was logged")
	}
}
