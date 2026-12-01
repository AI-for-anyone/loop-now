package relay_test

import (
	"context"
	"errors"
	"net/http"
	"net/url"
	"strings"
	"testing"
	"time"

	"loop-now/internal/server/relay"
	"loop-now/internal/server/relay/relaytest"
)

func signedInClient(t *testing.T) (*relaytest.Fake, *relay.Client, string) {
	t.Helper()
	e := newAccount(t)
	e.signIn("acct-1")
	return e.fake, e.acc.Client, e.acc.Credential()
}

func TestRegisterBringUpAndRelease(t *testing.T) {
	fake, c, cred := signedInClient(t)
	ctx := context.Background()
	reg, err := c.Register(ctx, cred, "client-0123456789abcdef", "Studio Mac")
	if err != nil {
		t.Fatal(err)
	}
	h := reg.Host
	if !strings.HasPrefix(reg.RelaySecret, "lnr_") || reg.RelaySecret != fake.Hosts()[0].RelaySecret {
		t.Fatalf("register gave relaySecret %q, the relay has %q", reg.RelaySecret, fake.Hosts()[0].RelaySecret)
	}
	again, err := c.Register(ctx, cred, "client-0123456789abcdef", "Studio Mac")
	if err != nil || again.Host.ID != h.ID || again.Host.Hostname != h.Hostname || again.RelaySecret != reg.RelaySecret {
		t.Fatalf("registering again: %+v %v", again, err)
	}
	up, err := c.BringUp(ctx, cred, h.ID, 53158)
	if err != nil || up.Host.TunnelID == nil || up.TunnelToken != relaytest.TunnelToken(*up.Host.TunnelID) || up.Host.RemotePort == nil || *up.Host.RemotePort != 53158 {
		t.Fatalf("bring-up: %+v %v", up, err)
	}
	if up.RelaySecret != reg.RelaySecret {
		t.Fatalf("bring-up gave relaySecret %q, register %q", up.RelaySecret, reg.RelaySecret)
	}
	if err := c.Release(ctx, cred, h.ID); err != nil {
		t.Fatal(err)
	}
	if _, err := c.BringUp(ctx, cred, h.ID, 53158); relay.Code(err) != relay.CodeNotFound {
		t.Fatalf("bring-up after release: %v", err)
	}
	if len(fake.Hosts()) != 0 {
		t.Fatal("the host is still there")
	}
}

func TestListAndRenameHosts(t *testing.T) {
	fake, c, cred := signedInClient(t)
	ctx := context.Background()
	reg, err := c.Register(ctx, cred, "client-0123456789abcdef", "Studio Mac")
	if err != nil {
		t.Fatal(err)
	}
	other := fake.AddHost("acct-1", "another-computer-0001")
	fake.SetOnline(other.ID, true)
	fake.AddHost("acct-2", "someone-elses-computer")
	list, err := c.ListHosts(ctx, cred)
	if err != nil {
		t.Fatal(err)
	}
	if len(list.Hosts) != 2 || list.HostLimit != 3 || list.Hosts[0].ID != reg.Host.ID || list.Hosts[1].ID != other.ID {
		t.Fatalf("list: %+v", list)
	}
	if list.Hosts[0].Online == nil || *list.Hosts[0].Online || list.Hosts[1].Online == nil || !*list.Hosts[1].Online {
		t.Fatalf("online flags: %+v", list.Hosts)
	}
	if got := c.OpenURL(other.ID); got != fake.URL+"/open/"+other.ID {
		t.Fatalf("open link of another relay = %q", got)
	}
	h, err := c.UpdateHost(ctx, cred, reg.Host.ID, "Studio Mac (office)")
	if err != nil || h.Name != "Studio Mac (office)" || fake.Hosts()[0].Name != "Studio Mac (office)" {
		t.Fatalf("rename: %+v %v", h, err)
	}
	if _, err := c.UpdateHost(ctx, cred, "00000000-0000-4000-8000-999999999999", "x"); relay.Code(err) != relay.CodeNotFound {
		t.Fatalf("renaming an unknown host: %v", err)
	}
	if _, err := c.ListHosts(ctx, "lnh_unknown"); relay.Code(err) != relay.CodeUnauthorized {
		t.Fatalf("listing with an unknown credential: %v", err)
	}
}

func TestRelayErrorsCarryTheirFields(t *testing.T) {
	fake, c, cred := signedInClient(t)
	ctx := context.Background()
	fake.HostLimit = 1
	fake.AddHost("acct-1", "another-computer-0001")
	_, err := c.Register(ctx, cred, "client-0123456789abcdef", "")
	var re *relay.Error
	if !errors.As(err, &re) || re.Status != http.StatusForbidden || re.Code != relay.CodeHostLimitReached || re.Limit != 1 || relay.Retryable(err) {
		t.Fatalf("host limit: %#v", err)
	}
	fake.FailRetryAfter("POST /v1/hosts", 409, "busy", 3)
	_, err = c.Register(ctx, cred, "client-0123456789abcdef", "")
	if !errors.As(err, &re) || re.Code != relay.CodeBusy || re.RetryAfter != 3*time.Second || !relay.Retryable(err) {
		t.Fatalf("busy: %#v", err)
	}
	fake.Fail("POST /v1/hosts", 502, "upstream_error")
	if _, err = c.Register(ctx, cred, "client-0123456789abcdef", ""); !relay.Retryable(err) {
		t.Fatalf("upstream error is retryable: %v", err)
	}
	if _, err = c.Register(ctx, "lnh_unknown", "client-0123456789abcdef", ""); relay.Code(err) != relay.CodeUnauthorized || relay.Retryable(err) {
		t.Fatalf("unknown credential: %v", err)
	}
	fake.Close()
	_, err = c.Register(ctx, cred, "client-0123456789abcdef", "")
	if !errors.As(err, &re) || re.Status != 0 || !relay.Retryable(err) {
		t.Fatalf("relay down: %#v", err)
	}
}

func TestAReplayedCodeIsRefusedAndRevokesTheFirstCredential(t *testing.T) {
	e := newAccount(t)
	in, _ := e.acc.StartSignIn()
	back, _ := e.fake.Approve(in.URL, "acct-1")
	browse(t, back)
	cred := e.acc.Credential()
	// The fake relay follows the contract: the same code a second time fails and revokes what the first use issued.
	_, err := e.acc.Client.ExchangeCode(context.Background(), queryOf(t, back, "code"), "a-verifier-that-does-not-matter-here-000000", strings.SplitN(back, "?", 2)[0])
	if relay.Code(err) != relay.CodeInvalidGrant || !e.fake.Revoked(cred) {
		t.Fatalf("replay: %v, revoked %v", err, e.fake.Revoked(cred))
	}
}

func queryOf(t *testing.T, raw, key string) string {
	t.Helper()
	u, err := url.Parse(raw)
	if err != nil {
		t.Fatal(err)
	}
	return u.Query().Get(key)
}

func TestOpenURLOfTheDefaultRelayIsOnLoopNowApp(t *testing.T) {
	c := &relay.Client{BaseURL: relay.DefaultURL}
	if got := c.OpenURL("1b0c7e8e-3f4b-4c1a-8f5e-2a9d6b7c8d90"); got != "https://loop-now.app/open/1b0c7e8e-3f4b-4c1a-8f5e-2a9d6b7c8d90" {
		t.Fatalf("open link = %q", got)
	}
}

func TestSendEventToTheHostsAccount(t *testing.T) {
	fake, c, cred := signedInClient(t)
	ctx := context.Background()
	reg, err := c.Register(ctx, cred, "client-0123456789abcdef", "Studio Mac")
	if err != nil {
		t.Fatal(err)
	}
	project, title := "loop-now", "Run a command"
	at := time.Date(2026, 11, 30, 12, 0, 0, 123456789, time.UTC)
	ev := relay.HostEvent{EventID: "01a22c47-0000-7000-8000-000000000001", Kind: relay.KindApprovalRequested, AgentName: "server",
		ProjectName: &project, Title: &title, Path: "/p/loop-now/agents/01a22c47-0000-7000-8000-000000000002/chat", CreatedAt: at}
	if err := c.SendEvent(ctx, cred, reg.Host.ID, ev); err != nil {
		t.Fatal(err)
	}
	got := fake.Events()
	if len(got) != 1 || got[0].HostID != reg.Host.ID {
		t.Fatalf("events: %+v", got)
	}
	want := map[string]any{"eventId": ev.EventID, "kind": "approval_requested", "agentName": "server", "projectName": "loop-now",
		"title": "Run a command", "path": ev.Path, "createdAt": "2026-11-30T12:00:00.123Z"}
	for k, v := range want {
		if got[0].Body[k] != v {
			t.Errorf("%s = %#v, want %#v", k, got[0].Body[k], v)
		}
	}
	// A platform Agent has no project, and an event may have no title: null, not left out.
	ev.ProjectName, ev.Title = nil, nil
	if err := c.SendEvent(ctx, cred, reg.Host.ID, ev); err != nil {
		t.Fatal(err)
	}
	body := fake.Events()[1].Body
	for _, k := range []string{"projectName", "title"} {
		if v, ok := body[k]; !ok || v != nil {
			t.Fatalf("%s = %#v (present %v)", k, v, ok)
		}
	}
	// The relay's limit: 429 with Retry-After.
	fake.FailRetryAfter("POST /v1/hosts/{id}/events", http.StatusTooManyRequests, "rate_limited", 42)
	var re *relay.Error
	if err := c.SendEvent(ctx, cred, reg.Host.ID, ev); !errors.As(err, &re) || re.Status != 429 || re.RetryAfter != 42*time.Second {
		t.Fatalf("rate limited: %v", err)
	}
	// Another account's host is not found.
	other := fake.AddHost("acct-2", "client-other-0123456789")
	if err := c.SendEvent(ctx, cred, other.ID, ev); relay.Code(err) != relay.CodeNotFound {
		t.Fatalf("another account's host: %v", err)
	}
}

func TestGetAccount(t *testing.T) {
	fake, c, cred := signedInClient(t)
	ctx := context.Background()
	got, err := c.GetAccount(ctx, cred)
	if err != nil || got.ID != "acct-1" || got.Email != nil || got.Name != nil {
		t.Fatalf("an account without email and name: %+v %v", got, err)
	}
	fake.SetAccount("acct-1", ptr("alice@example.com"), ptr("Alice Liddell"))
	got, err = c.GetAccount(ctx, cred)
	if err != nil || got.ID != "acct-1" || deref(got.Email) != "alice@example.com" || deref(got.Name) != "Alice Liddell" {
		t.Fatalf("an account with both: %+v %v", got, err)
	}
	if _, err := c.GetAccount(ctx, "lnh_not-a-credential"); relay.Code(err) != relay.CodeUnauthorized {
		t.Fatalf("a refused credential: %v", err)
	}
	fake.NoAccountData = true
	if _, err := c.GetAccount(ctx, cred); relay.Code(err) != relay.CodeNotFound {
		t.Fatalf("a relay without GET /v1/account: %v", err)
	}
}
