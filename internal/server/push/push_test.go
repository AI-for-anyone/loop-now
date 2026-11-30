package push_test

import (
	"bytes"
	"io"
	"log/slog"
	"net/http"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"
	"unicode/utf8"

	"loop-now/internal/server/push"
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

type env struct {
	t    *testing.T
	fake *relaytest.Fake
	acc  *relay.Account
	n    *push.Notifier
	logs *lockedBuffer
}

func newEnv(t *testing.T, signIn bool) *env {
	t.Helper()
	fake := relaytest.New(t)
	logs := &lockedBuffer{}
	log := slog.New(slog.NewTextHandler(logs, &slog.HandlerOptions{Level: slog.LevelDebug}))
	acc := &relay.Account{Client: &relay.Client{BaseURL: fake.URL}, Path: filepath.Join(t.TempDir(), "relay", "host.json"),
		HostName: func() string { return "Studio Mac" }, Log: log}
	if err := acc.Load(); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(acc.Close)
	e := &env{t: t, fake: fake, acc: acc, logs: logs}
	if signIn {
		e.signIn()
	}
	e.n = &push.Notifier{Account: acc, Client: acc.Client, Log: log, Pauses: []time.Duration{5 * time.Millisecond, 10 * time.Millisecond}, QueueSize: 4}
	t.Cleanup(e.n.Close)
	return e
}

func (e *env) signIn() {
	e.t.Helper()
	in, err := e.acc.StartSignIn()
	if err != nil {
		e.t.Fatal(err)
	}
	back, err := e.fake.Approve(in.URL, "acct-1")
	if err != nil {
		e.t.Fatal(err)
	}
	resp, err := http.Get(back)
	if err != nil {
		e.t.Fatal(err)
	}
	_, _ = io.Copy(io.Discard, resp.Body)
	resp.Body.Close()
	if e.acc.Credential() == "" {
		e.t.Fatal("not signed in")
	}
}

// waitEvents waits until the relay accepted n events and returns them.
func (e *env) waitEvents(n int) []relaytest.Event {
	e.t.Helper()
	deadline := time.Now().Add(5 * time.Second)
	for {
		got := e.fake.Events()
		if len(got) >= n {
			return got
		}
		if time.Now().After(deadline) {
			e.t.Fatalf("the relay got %d events, want %d; calls %v", len(got), n, e.fake.EventCalls())
		}
		time.Sleep(5 * time.Millisecond)
	}
}

func approval(title string) push.Event {
	return push.Event{Kind: relay.KindApprovalRequested, AgentName: "server", ProjectName: "loop-now", Title: title,
		Path: "/p/loop-now/agents/01a22c47-0000-7000-8000-000000000002/chat"}
}

func TestAnEventReachesTheRelayForThisComputer(t *testing.T) {
	e := newEnv(t, true)
	before := time.Now().UTC().Add(-time.Second)
	e.n.Notify(approval("Run a command"))
	got := e.waitEvents(1)
	hosts := e.fake.Hosts()
	if len(hosts) != 1 || got[0].HostID != hosts[0].ID {
		t.Fatalf("sent for %s; the relay has %+v", got[0].HostID, hosts)
	}
	if id, _ := e.acc.Host(); id != hosts[0].ID {
		t.Fatal("the registration was not kept")
	}
	b := got[0].Body
	for k, v := range map[string]any{"kind": "approval_requested", "agentName": "server", "projectName": "loop-now",
		"title": "Run a command", "path": "/p/loop-now/agents/01a22c47-0000-7000-8000-000000000002/chat"} {
		if b[k] != v {
			t.Errorf("%s = %#v, want %#v", k, b[k], v)
		}
	}
	if id, _ := b["eventId"].(string); len(id) != 36 {
		t.Errorf("eventId = %#v", b["eventId"])
	}
	if at, err := time.Parse("2006-01-02T15:04:05.000Z", b["createdAt"].(string)); err != nil || at.Before(before.Truncate(time.Millisecond)) {
		t.Errorf("createdAt = %#v", b["createdAt"])
	}
	// A platform Agent has no project, and an event may have no title.
	e.n.Notify(push.Event{Kind: relay.KindQuestionAsked, AgentName: "main", Path: "/platform/agents/a/chat"})
	if b := e.waitEvents(2)[1].Body; b["projectName"] != nil || b["title"] != nil || b["eventId"] == got[0].Body["eventId"] {
		t.Fatalf("second event: %+v", b)
	}
}

func TestNothingIsSentWhenOffOrSignedOut(t *testing.T) {
	e := newEnv(t, false)
	// Signed out: nothing, not even a registration.
	e.n.Notify(approval("signed out"))
	e.signIn()
	// The switch off.
	if err := e.acc.SetNotify(relay.NotificationSettings{ApprovalRequested: true, QuestionAsked: true}); err != nil {
		t.Fatal(err)
	}
	e.n.Notify(approval("switch off"))
	// The kind off.
	if err := e.acc.SetNotify(relay.NotificationSettings{Enabled: true, QuestionAsked: true}); err != nil {
		t.Fatal(err)
	}
	e.n.Notify(approval("kind off"))
	// Finished replies are off by default.
	if err := e.acc.SetNotify(relay.DefaultNotify); err != nil {
		t.Fatal(err)
	}
	e.n.Notify(push.Event{Kind: relay.KindReplyFinished, AgentName: "server", Title: "default off", Path: "/platform/agents/a/chat"})
	// The one that goes: events are sent in order, so once it arrived the others would have.
	e.n.Notify(push.Event{Kind: relay.KindQuestionAsked, AgentName: "server", Title: "sent", Path: "/platform/agents/a/chat"})
	got := e.waitEvents(1)
	time.Sleep(50 * time.Millisecond)
	if calls := e.fake.EventCalls(); len(calls) != 1 || got[0].Body["title"] != "sent" {
		t.Fatalf("calls: %+v", calls)
	}
}

func TestARetrySendsTheSameEventID(t *testing.T) {
	e := newEnv(t, true)
	e.fake.Fail("POST /v1/hosts/{id}/events", http.StatusServiceUnavailable, "busy")
	e.fake.Fail("POST /v1/hosts/{id}/events", http.StatusBadGateway, "upstream")
	e.n.Notify(approval("retried"))
	e.waitEvents(1)
	calls := e.fake.EventCalls()
	if len(calls) != 3 {
		t.Fatalf("calls: %+v", calls)
	}
	for _, c := range calls[1:] {
		if c.Body["eventId"] != calls[0].Body["eventId"] {
			t.Fatalf("a retry has another eventId: %+v", calls)
		}
	}
}

func TestARelayThatIsDownNeitherBlocksNorPilesUp(t *testing.T) {
	e := newEnv(t, true)
	e.n.Notify(approval("first"))
	e.waitEvents(1)
	e.fake.SetDown(true)
	start := time.Now()
	for range 200 {
		e.n.Notify(approval("while down"))
	}
	if d := time.Since(start); d > 200*time.Millisecond {
		t.Fatalf("Notify blocked for %v", d)
	}
	// The queue holds a few; the rest are dropped at once, and each queued one is tried a few times, then dropped.
	deadline := time.Now().Add(5 * time.Second)
	for e.n.Pending() > 0 && time.Now().Before(deadline) {
		time.Sleep(10 * time.Millisecond)
	}
	if e.n.Pending() != 0 {
		t.Fatalf("%d events still waiting", e.n.Pending())
	}
	if calls := len(e.fake.EventCalls()); calls > 1+(4+1)*3 { // the first, then the queue and the one sending, 3 tries each
		t.Fatalf("%d calls while down: the events piled up", calls)
	}
	if n := strings.Count(e.logs.String(), "level=WARN msg=\"could not tell the relay"); n != 1 {
		t.Fatalf("%d warnings for one streak of failures:\n%s", n, e.logs.String())
	}
	if n := strings.Count(e.logs.String(), "level=WARN msg=\"too many events"); n != 1 {
		t.Fatalf("%d warnings for one streak of dropped events:\n%s", n, e.logs.String())
	}
	// Back up: events go again, and a later failure warns again.
	e.fake.SetDown(false)
	e.n.Notify(approval("back"))
	if got := e.waitEvents(2); got[1].Body["title"] != "back" {
		t.Fatalf("after the relay came back: %+v", got[1])
	}
	if !strings.Contains(e.logs.String(), "events reach the relay again") {
		t.Fatal("no note that events reach the relay again")
	}
	e.fake.SetDown(true)
	e.n.Notify(approval("down again"))
	deadline = time.Now().Add(5 * time.Second)
	for strings.Count(e.logs.String(), "level=WARN msg=\"could not tell the relay") < 2 && time.Now().Before(deadline) {
		time.Sleep(10 * time.Millisecond)
	}
	if n := strings.Count(e.logs.String(), "level=WARN msg=\"could not tell the relay"); n != 2 {
		t.Fatalf("%d warnings after a second streak", n)
	}
}

func TestARefusedCredentialSignsOutWithoutRetrying(t *testing.T) {
	e := newEnv(t, true)
	e.n.Notify(approval("first"))
	e.waitEvents(1)
	e.fake.RevokeAll("acct-1")
	e.n.Notify(approval("refused"))
	deadline := time.Now().Add(5 * time.Second)
	for e.acc.Credential() != "" && time.Now().Before(deadline) {
		time.Sleep(5 * time.Millisecond)
	}
	if e.acc.Credential() != "" {
		t.Fatal("still signed in")
	}
	time.Sleep(50 * time.Millisecond)
	if n := e.fake.Count("POST /v1/hosts/{id}/events"); n != 2 {
		t.Fatalf("%d event calls; a refused credential was retried", n)
	}
}

func TestTheTitleIsOneShortLine(t *testing.T) {
	e := newEnv(t, true)
	e.n.Notify(approval("  first line\tof it\r\nsecond line " + strings.Repeat("x", 300)))
	e.n.Notify(approval(strings.Repeat("长", 200))) // check-english: zh (characters, not bytes, are counted)
	got := e.waitEvents(2)
	if title := got[0].Body["title"].(string); title != "first line of it" {
		t.Fatalf("title = %q", title)
	}
	title := got[1].Body["title"].(string)
	if utf8.RuneCountInString(title) != relay.MaxEventTitle || !strings.HasSuffix(title, "…") {
		t.Fatalf("title = %q (%d characters)", title, utf8.RuneCountInString(title))
	}
}

func TestARateLimitDropsWithoutResendingUntilItResets(t *testing.T) {
	e := newEnv(t, true)
	e.fake.FailRetryAfter("POST /v1/hosts/{id}/events", http.StatusTooManyRequests, "rate_limited", 1)
	e.n.Notify(approval("limited"))
	e.n.Notify(approval("held back"))
	deadline := time.Now().Add(5 * time.Second)
	for e.n.Pending() > 0 && time.Now().Before(deadline) {
		time.Sleep(5 * time.Millisecond)
	}
	if calls := e.fake.EventCalls(); len(calls) != 1 || calls[0].Status != http.StatusTooManyRequests {
		t.Fatalf("calls while limited: %+v", calls)
	}
	time.Sleep(1100 * time.Millisecond)
	e.n.Notify(approval("after the reset"))
	if got := e.waitEvents(1); got[0].Body["title"] != "after the reset" {
		t.Fatalf("after the reset: %+v", got)
	}
}

func TestARefusedEventIsDroppedAtOnce(t *testing.T) {
	e := newEnv(t, true)
	e.fake.Fail("POST /v1/hosts/{id}/events", http.StatusBadRequest, "invalid_request")
	e.n.Notify(approval("refused"))
	e.n.Notify(approval("next"))
	e.waitEvents(1)
	if calls := e.fake.EventCalls(); len(calls) != 2 || calls[0].Status != http.StatusBadRequest {
		t.Fatalf("calls: %+v", calls)
	}
}

func TestAReleasedHostIsRegisteredAgain(t *testing.T) {
	e := newEnv(t, true)
	e.n.Notify(approval("first"))
	first := e.waitEvents(1)[0]
	e.fake.Release(first.HostID)
	e.n.Notify(approval("after the release"))
	got := e.waitEvents(2)
	hosts := e.fake.Hosts()
	if len(hosts) != 1 || got[1].HostID != hosts[0].ID || got[1].HostID == first.HostID {
		t.Fatalf("sent for %s; hosts %+v", got[1].HostID, hosts)
	}
	if id, _ := e.acc.Host(); id != hosts[0].ID {
		t.Fatalf("kept host %s", id)
	}
	calls := e.fake.EventCalls()
	if len(calls) != 3 || calls[1].Status != http.StatusNotFound || calls[2].Body["eventId"] != calls[1].Body["eventId"] {
		t.Fatalf("calls: %+v", calls)
	}
}

func TestEventsKeepTheContractsRules(t *testing.T) {
	e := newEnv(t, true)
	e.n.Notify(push.Event{Kind: relay.KindTaskBlocked, AgentName: "  a\u202Eb  " + strings.Repeat("n", 100), ProjectName: "\t",
		Title: "\n\n", Path: "/p/%E4%B8%AD/tasks/1?record=2"})
	got := e.waitEvents(1)[0].Body
	if name := got["agentName"].(string); utf8.RuneCountInString(name) != relay.MaxNameLength || strings.ContainsRune(name, 0x202E) {
		t.Fatalf("agentName = %q", name)
	}
	if got["projectName"] != nil || got["title"] != nil {
		t.Fatalf("blank names were sent: %+v", got)
	}
}
