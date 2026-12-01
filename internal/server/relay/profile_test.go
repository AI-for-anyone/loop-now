package relay_test

import (
	"context"
	"encoding/json"
	"net/http"
	"os"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"loop-now/internal/server/relay"
)

func ptr(s string) *string { return &s }

func deref(s *string) string {
	if s == nil {
		return "<nil>"
	}
	return *s
}

// testClock lets a test move the account's time forward (the refresh is rate-limited on it).
type testClock struct{ at atomic.Int64 }

func newClock(e *accountEnv) *testClock {
	c := &testClock{}
	c.at.Store(time.Now().UnixNano())
	e.acc.Now = func() time.Time { return time.Unix(0, c.at.Load()) }
	return c
}

func (c *testClock) advance(d time.Duration) { c.at.Add(int64(d)) }

func profileIs(t *testing.T, what string, got *relay.Profile, email, name *string) {
	t.Helper()
	if got == nil {
		t.Fatalf("%s: no account, want email %s name %s", what, deref(email), deref(name))
	}
	if deref(got.Email) != deref(email) || deref(got.Name) != deref(name) {
		t.Fatalf("%s: email %s name %s, want email %s name %s", what, deref(got.Email), deref(got.Name), deref(email), deref(name))
	}
}

func writeFile(t *testing.T, path string, f relay.File) {
	t.Helper()
	data, err := json.Marshal(f)
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(path, data, 0o600); err != nil {
		t.Fatal(err)
	}
}

func (e *accountEnv) noPersonalDataLogged(values ...string) {
	e.t.Helper()
	logs := e.logs.String()
	for _, v := range values {
		if strings.Contains(logs, v) {
			e.t.Fatalf("%q was logged:\n%s", v, logs)
		}
	}
}

func TestSignInKeepsTheAccountsEmailAndName(t *testing.T) {
	e := newAccount(t)
	e.fake.SetAccount("acct-1", ptr("alice@example.com"), ptr("Alice Liddell"))
	e.signIn("acct-1")
	profileIs(t, "status", e.acc.Status().Account, ptr("alice@example.com"), ptr("Alice Liddell"))
	f := readFile(t, e.acc.Path)
	profileIs(t, "file", f.Profile, ptr("alice@example.com"), ptr("Alice Liddell"))
	// Kept across a restart.
	again := &relay.Account{Client: e.acc.Client, Path: e.acc.Path}
	if err := again.Load(); err != nil {
		t.Fatal(err)
	}
	profileIs(t, "after a restart", again.Status().Account, ptr("alice@example.com"), ptr("Alice Liddell"))
	e.noPersonalDataLogged("alice@example.com", "Alice Liddell")
}

func TestSignInWithoutNameOrEmail(t *testing.T) {
	e := newAccount(t)
	e.fake.SetAccount("acct-1", ptr("bob@example.com"), nil)
	e.signIn("acct-1")
	profileIs(t, "email only", e.acc.Status().Account, ptr("bob@example.com"), nil)

	e2 := newAccount(t)
	e2.signIn("acct-2")
	profileIs(t, "neither", e2.acc.Status().Account, nil, nil)
}

func TestSignInAtARelayWithoutAccountData(t *testing.T) {
	e := newAccount(t)
	e.fake.NoAccountData = true
	e.signIn("acct-1")
	st := e.acc.Status()
	if !st.SignedIn || st.Account != nil {
		t.Fatalf("signed in without the account object: %+v", st)
	}
	// Asking later finds no GET /v1/account either: still signed in, still not known.
	e.acc.RefreshProfile(context.Background())
	if st := e.acc.Status(); !st.SignedIn || st.Account != nil || st.Error != nil {
		t.Fatalf("after a refresh at an older relay: %+v", st)
	}
}

func TestRefreshUpdatesTheEmailAndNameAtMostOnceAMinute(t *testing.T) {
	e := newAccount(t)
	clock := newClock(e)
	e.fake.SetAccount("acct-1", ptr("alice@example.com"), nil)
	e.signIn("acct-1")
	e.fake.SetAccount("acct-1", ptr("alice@new.example"), ptr("Alice Liddell"))

	// The sign-in just told us: not asked again so soon.
	e.acc.RefreshProfile(context.Background())
	if n := e.fake.Count("GET /v1/account"); n != 0 {
		t.Fatalf("asked %d times right after the sign-in", n)
	}
	profileIs(t, "right after the sign-in", e.acc.Status().Account, ptr("alice@example.com"), nil)

	clock.advance(relay.ProfileRefreshEvery)
	e.acc.RefreshProfile(context.Background())
	profileIs(t, "a minute later", e.acc.Status().Account, ptr("alice@new.example"), ptr("Alice Liddell"))
	profileIs(t, "file", readFile(t, e.acc.Path).Profile, ptr("alice@new.example"), ptr("Alice Liddell"))

	// A name removed at the relay is removed here too.
	e.fake.SetAccount("acct-1", ptr("alice@new.example"), nil)
	clock.advance(30 * time.Second)
	e.acc.RefreshProfile(context.Background())
	if n := e.fake.Count("GET /v1/account"); n != 1 {
		t.Fatalf("asked %d times within a minute, want 1", n)
	}
	clock.advance(30 * time.Second)
	e.acc.RefreshProfile(context.Background())
	profileIs(t, "name removed", e.acc.Status().Account, ptr("alice@new.example"), nil)
	e.noPersonalDataLogged("alice@example.com", "alice@new.example", "Alice Liddell")
}

func TestRefreshKeepsTheLastValuesWhenTheRelayFails(t *testing.T) {
	e := newAccount(t)
	clock := newClock(e)
	e.fake.SetAccount("acct-1", ptr("alice@example.com"), ptr("Alice Liddell"))
	e.signIn("acct-1")
	<-e.changes

	e.fake.SetDown(true)
	clock.advance(relay.ProfileRefreshEvery)
	e.acc.RefreshProfile(context.Background())
	e.fake.SetDown(false)
	if n := e.fake.Count("GET /v1/account"); n != 1 {
		t.Fatalf("GET /v1/account calls: %d", n)
	}
	st := e.acc.Status()
	if !st.SignedIn || st.Error != nil {
		t.Fatalf("a relay that is down signed this computer out: %+v", st)
	}
	profileIs(t, "relay down", st.Account, ptr("alice@example.com"), ptr("Alice Liddell"))

	// The relay failing on its side.
	e.fake.Fail("GET /v1/account", http.StatusInternalServerError, "upstream_error")
	clock.advance(relay.ProfileRefreshEvery)
	e.acc.RefreshProfile(context.Background())
	profileIs(t, "relay error", e.acc.Status().Account, ptr("alice@example.com"), ptr("Alice Liddell"))

	// A failure counts for the rate limit: no second call within the minute.
	e.acc.RefreshProfile(context.Background())
	if n := e.fake.Count("GET /v1/account"); n != 2 {
		t.Fatalf("GET /v1/account calls after a failure: %d", n)
	}
	select {
	case <-e.changes:
		t.Fatal("OnChange was called for a failed refresh")
	default:
	}
	e.noPersonalDataLogged("alice@example.com", "Alice Liddell")
}

func TestRefreshWithARefusedCredentialSignsOut(t *testing.T) {
	e := newAccount(t)
	clock := newClock(e)
	e.fake.SetAccount("acct-1", ptr("alice@example.com"), ptr("Alice Liddell"))
	e.signIn("acct-1")
	<-e.changes
	e.fake.RevokeAll("acct-1")
	clock.advance(relay.ProfileRefreshEvery)
	e.acc.RefreshProfile(context.Background())
	st := e.acc.Status()
	if st.SignedIn || st.Account != nil || st.Error == nil {
		t.Fatalf("after the relay refused the credential: %+v", st)
	}
	if f := readFile(t, e.acc.Path); f.Profile != nil || f.Credential != "" {
		t.Fatalf("file: %+v", f)
	}
	select {
	case <-e.changes:
	case <-time.After(time.Second):
		t.Fatal("OnChange was not called")
	}
}

func TestRefreshWhenSignedOutAsksNothing(t *testing.T) {
	e := newAccount(t)
	e.acc.RefreshProfile(context.Background())
	if calls := e.fake.Calls(); len(calls) != 0 {
		t.Fatalf("signed out, the relay was called: %v", calls)
	}
	if st := e.acc.Status(); st.Account != nil {
		t.Fatalf("signed out: %+v", st)
	}
}

func TestSignOutForgetsTheEmailAndName(t *testing.T) {
	e := newAccount(t)
	e.fake.SetAccount("acct-1", ptr("alice@example.com"), ptr("Alice Liddell"))
	e.signIn("acct-1")
	e.acc.SignOut(context.Background())
	if st := e.acc.Status(); st.Account != nil {
		t.Fatalf("status after sign-out: %+v", st)
	}
	if f := readFile(t, e.acc.Path); f.Profile != nil {
		t.Fatalf("file after sign-out: %+v", f.Profile)
	}
	// Signing in to an account without them does not show the old ones.
	e.signIn("acct-2")
	profileIs(t, "another account", e.acc.Status().Account, nil, nil)
}

func TestAnAnswerAboutAnotherAccountIsNotTaken(t *testing.T) {
	e := newAccount(t)
	e.fake.SetAccount("acct-1", ptr("alice@example.com"), ptr("Alice Liddell"))
	e.signIn("acct-1")
	f := readFile(t, e.acc.Path)
	f.AccountID = "acct-other" // as if the relay answered for another account than the one signed in
	writeFile(t, e.acc.Path, f)
	acc := &relay.Account{Client: e.acc.Client, Path: e.acc.Path}
	if err := acc.Load(); err != nil {
		t.Fatal(err)
	}
	e.fake.SetAccount("acct-1", ptr("mallory@example.com"), ptr("Mallory"))
	acc.RefreshProfile(context.Background())
	if n := e.fake.Count("GET /v1/account"); n != 1 {
		t.Fatalf("a start-up refresh asks once: %d", n)
	}
	profileIs(t, "answer about acct-1 for acct-other", acc.Status().Account, ptr("alice@example.com"), ptr("Alice Liddell"))
	if !acc.Status().SignedIn {
		t.Fatal("signed out")
	}
}

func TestEmailsAndNamesThatBreakTheContractAreNotShown(t *testing.T) {
	long := strings.Repeat("名", relay.MaxAccountNameLength+1) // check-english: zh (a name of CJK characters counts characters, not bytes)
	okLong := strings.Repeat("名", relay.MaxAccountNameLength) // check-english: zh (as above)
	for _, c := range []struct {
		name               string
		email, accountName *string
		wantEmail, wantNm  *string
	}{
		{"fine", ptr("alice@example.com"), ptr("Alice Liddell"), ptr("alice@example.com"), ptr("Alice Liddell")},
		{"trimmed", ptr(" alice@example.com "), ptr("  Alice  "), ptr("alice@example.com"), ptr("Alice")},
		{"blank is none", ptr(""), ptr("   "), nil, nil},
		{"a right-to-left override", ptr("alice@example.com"), ptr("Alice‮evil"), ptr("alice@example.com"), nil},
		{"an isolate in the email", ptr("al⁦ice@example.com"), nil, nil, nil},
		{"a line break", ptr("alice@example.com\n"), ptr("Al\nice"), ptr("alice@example.com"), nil},
		{"a space in the email", ptr("alice @example.com"), nil, nil, nil},
		{"a zero-width space in the email", ptr("alice​@example.com"), nil, nil, nil},
		{"128 characters", nil, ptr(okLong), nil, ptr(okLong)},
		{"129 characters", nil, ptr(long), nil, nil},
		{"321 characters", ptr(strings.Repeat("a", 309) + "@example.com"), nil, nil, nil},
	} {
		t.Run(c.name, func(t *testing.T) {
			e := newAccount(t)
			e.fake.SetAccount("acct-1", c.email, c.accountName)
			e.signIn("acct-1")
			profileIs(t, c.name, e.acc.Status().Account, c.wantEmail, c.wantNm)
		})
	}
}
