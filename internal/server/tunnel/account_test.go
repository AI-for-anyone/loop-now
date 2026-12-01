package tunnel_test

import (
	"context"
	"sync/atomic"
	"testing"
	"time"

	"loop-now/internal/server/relay"
)

func ptr(s string) *string { return &s }

func nameOf(st relay.Status) string {
	if st.Account == nil || st.Account.Name == nil {
		return ""
	}
	return *st.Account.Name
}

func TestServerStartRefreshesTheAccountsEmailAndName(t *testing.T) {
	e := newEnv(t)
	e.fake.SetAccount("acct-1", ptr("alice@example.com"), nil)
	e.signIn("acct-1")
	if st := e.m.AccountStatus(); st.Account == nil || st.Account.Email == nil || st.Account.Name != nil {
		t.Fatalf("after the sign-in: %+v", st.Account)
	}
	// The person adds a name to the account; the next server start sees it.
	e.fake.SetAccount("acct-1", ptr("alice@example.com"), ptr("Alice Liddell"))
	e.m.Close()
	e.m = e.manager()
	e.m.Start()
	deadline := time.Now().Add(5 * time.Second)
	for nameOf(e.m.AccountStatus()) != "Alice Liddell" {
		if time.Now().After(deadline) {
			t.Fatalf("the start did not refresh the account: %+v", e.m.AccountStatus().Account)
		}
		time.Sleep(10 * time.Millisecond)
	}
	if n := e.fake.Count("GET /v1/account"); n != 1 {
		t.Fatalf("GET /v1/account calls: %d", n)
	}
}

func TestServerStartSignedOutAsksNothing(t *testing.T) {
	e := newEnv(t)
	e.m.Start()
	e.m.Close()
	if calls := e.fake.Calls(); len(calls) != 0 {
		t.Fatalf("signed out, the relay was called: %v", calls)
	}
}

func TestRefreshAccountAsksTheRelayAtMostOnceAMinute(t *testing.T) {
	e := newEnv(t)
	var now atomic.Int64
	now.Store(time.Now().UnixNano())
	e.acc.Now = func() time.Time { return time.Unix(0, now.Load()) }
	e.fake.SetAccount("acct-1", nil, nil)
	e.signIn("acct-1")
	e.fake.SetAccount("acct-1", ptr("alice@example.com"), ptr("Alice Liddell"))
	if st := e.m.RefreshAccount(context.Background()); nameOf(st) != "" || e.fake.Count("GET /v1/account") != 0 {
		t.Fatalf("right after the sign-in the relay was asked: %+v", st.Account)
	}
	now.Add(int64(relay.ProfileRefreshEvery))
	st := e.m.RefreshAccount(context.Background())
	if nameOf(st) != "Alice Liddell" || st.Account.Email == nil || *st.Account.Email != "alice@example.com" || !st.SignedIn {
		t.Fatalf("a minute later: %+v", st)
	}
}

func TestRefreshAccountWithARefusedCredentialSignsOut(t *testing.T) {
	e := newEnv(t)
	var now atomic.Int64
	now.Store(time.Now().UnixNano())
	e.acc.Now = func() time.Time { return time.Unix(0, now.Load()) }
	e.fake.SetAccount("acct-1", ptr("alice@example.com"), nil)
	e.signIn("acct-1")
	e.fake.RevokeAll("acct-1")
	now.Add(int64(relay.ProfileRefreshEvery))
	if st := e.m.RefreshAccount(context.Background()); st.SignedIn || st.Account != nil || st.Error == nil {
		t.Fatalf("after a refused credential: %+v", st)
	}
}
