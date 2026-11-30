package httpapi_test

import (
	"net/url"
	"testing"
	"time"

	"loop-now/internal/server/push"
	"loop-now/internal/server/relay"
	"loop-now/internal/server/relay/relaytest"
)

// pushEnv is a computer signed in to a fake relay whose Inbox and conversations tell it what needs the person.
func pushEnv(t *testing.T) *relayEnv {
	t.Helper()
	e := newRelayEnv(t, true)
	if err := e.acc.SetNotify(relay.NotificationSettings{Enabled: true, ApprovalRequested: true, QuestionAsked: true, TaskFinished: true,
		TaskBlocked: true, ReplyFinished: true}); err != nil {
		t.Fatal(err)
	}
	n := &push.Notifier{Account: e.acc, Client: e.acc.Client, Pauses: []time.Duration{}}
	t.Cleanup(n.Close)
	src := &push.Sources{N: n, St: e.st, LongReply: time.Nanosecond}
	e.api.Inbox.Created = src.InboxCreated
	e.conv.RunEnded = src.RunEnded
	return e
}

func (e *relayEnv) relayEvents(n int) []relaytest.Event {
	e.t.Helper()
	deadline := time.Now().Add(5 * time.Second)
	for {
		got := e.fake.Events()
		if len(got) >= n {
			return got
		}
		if time.Now().After(deadline) {
			e.t.Fatalf("the relay got %d events, want %d: %+v", len(got), n, e.fake.EventCalls())
		}
		time.Sleep(5 * time.Millisecond)
	}
}

func TestAQuestionToThePersonAndAReplyReachTheRelay(t *testing.T) {
	e := pushEnv(t)
	agent, a := e.newAgent("Helper")
	chat := "/p/" + url.PathEscape(e.dc.Project.Name) + "/agents/" + agent.ID.String() + "/chat"
	// A plain message to the person is not a question; a question is, without its text.
	e.agentCaller(agent.ID).expect(201, "POST", "/inbox/messages", map[string]any{"to": "@console", "text": "FYI: done."})
	e.agentCaller(agent.ID).expect(201, "POST", "/inbox/messages", map[string]any{"to": "@console", "text": "Ship it?", "options": []string{"Yes", "No"}})
	got := e.relayEvents(1)[0].Body
	if got["kind"] != "question_asked" || got["agentName"] != "Helper" || got["projectName"] != e.dc.Project.Name || got["path"] != chat || got["title"] != nil {
		t.Fatalf("question: %+v", got)
	}
	// The person's message gets a reply.
	e.expect(202, "POST", a+"/messages", map[string]any{"text": "hello"})
	got = e.relayEvents(2)[1].Body
	if got["kind"] != "reply_finished" || got["agentName"] != "Helper" || len(got["path"].(string)) <= len(chat) || got["path"].(string)[:len(chat)+5] != chat+"#run-" {
		t.Fatalf("reply: %+v", got)
	}
	time.Sleep(50 * time.Millisecond)
	if n := len(e.fake.EventCalls()); n != 2 {
		t.Fatalf("%d events: %+v", n, e.fake.EventCalls())
	}
}
