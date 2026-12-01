package httpapi_test

import (
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"loop-now/internal/server/relay"
)

func strp(s string) *string { return &s }

func profileText(p *relay.Profile) string {
	if p == nil {
		return "<no account>"
	}
	s := func(v *string) string {
		if v == nil {
			return "<nil>"
		}
		return *v
	}
	return s(p.Email) + " / " + s(p.Name)
}

// TestRelayAccountShowsTheEmailAndName: the console reads who this computer is signed in as, and Settings can ask the
// relay again (at most once a minute); the answers follow the contract and nothing personal is logged.
func TestRelayAccountShowsTheEmailAndName(t *testing.T) {
	e := newRelayEnv(t, false)
	var now atomic.Int64
	now.Store(time.Now().UnixNano())
	e.acc.Now = func() time.Time { return time.Unix(0, now.Load()) }

	out := decode[relay.Status](t, e.expect(200, "GET", "/relay-account", nil))
	if out.SignedIn || out.Account != nil {
		t.Fatalf("signed out: %+v", out)
	}
	if out := decode[relay.Status](t, e.expect(200, "POST", "/relay-account/refresh", nil)); out.SignedIn || out.Account != nil {
		t.Fatalf("refresh while signed out: %+v", out)
	}
	if n := len(e.fake.Calls()); n != 0 {
		t.Fatalf("signed out, the relay was called: %v", e.fake.Calls())
	}

	e.fake.SetAccount("acct-1", strp("bob@example.com"), nil)
	e.signIn("acct-1")
	out = decode[relay.Status](t, e.expect(200, "GET", "/relay-account", nil))
	if got := profileText(out.Account); !out.SignedIn || got != "bob@example.com / <nil>" {
		t.Fatalf("after the sign-in: %s", got)
	}

	e.fake.SetAccount("acct-1", strp("bob@example.com"), strp("Bob Example"))
	out = decode[relay.Status](t, e.expect(200, "POST", "/relay-account/refresh", nil))
	if got := profileText(out.Account); got != "bob@example.com / <nil>" || e.fake.Count("GET /v1/account") != 0 {
		t.Fatalf("right after the sign-in the relay is not asked again: %s", got)
	}
	now.Add(int64(relay.ProfileRefreshEvery))
	out = decode[relay.Status](t, e.expect(200, "POST", "/relay-account/refresh", nil))
	if got := profileText(out.Account); got != "bob@example.com / Bob Example" {
		t.Fatalf("a minute later: %s", got)
	}
	if got := profileText(decode[relay.Status](t, e.expect(200, "GET", "/relay-account", nil)).Account); got != "bob@example.com / Bob Example" {
		t.Fatalf("read again: %s", got)
	}

	// The relay being down keeps the last values.
	e.fake.SetDown(true)
	now.Add(int64(relay.ProfileRefreshEvery))
	out = decode[relay.Status](t, e.expect(200, "POST", "/relay-account/refresh", nil))
	e.fake.SetDown(false)
	if got := profileText(out.Account); !out.SignedIn || got != "bob@example.com / Bob Example" {
		t.Fatalf("relay down: %s", got)
	}

	// Only the person at the computer may read or refresh it.
	for _, c := range []struct{ method, path string }{{"GET", "/relay-account"}, {"POST", "/relay-account/refresh"}} {
		if status, _, _ := e.phone().do(c.method, c.path, nil); status != 403 {
			t.Fatalf("%s %s at the remote door: %d", c.method, c.path, status)
		}
	}

	// Signing out forgets them.
	e.expect(204, "DELETE", "/relay-account", nil)
	if out := decode[relay.Status](t, e.expect(200, "GET", "/relay-account", nil)); out.SignedIn || out.Account != nil {
		t.Fatalf("after sign-out: %+v", out)
	}
	if logs := e.logs.String(); strings.Contains(logs, "bob@example.com") || strings.Contains(logs, "Bob Example") {
		t.Fatalf("personal data was logged:\n%s", logs)
	}
}

func TestRelayAccountRefreshWithoutARelay(t *testing.T) {
	e := newEnv(t)
	out := decode[relay.Status](t, e.expect(200, "POST", "/relay-account/refresh", nil))
	if out.SignedIn || out.Account != nil || out.RelayURL == "" {
		t.Fatalf("without a relay: %+v", out)
	}
}
