package httpapi_test

import (
	"context"
	"encoding/json"
	"net/http"
	"reflect"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/google/uuid"

	"loop-now/internal/server/apitypes"
	"loop-now/internal/server/executor"
	"loop-now/internal/server/permissions"
	"loop-now/internal/server/store"
)

// permissionEnv is an Agent with a reply in progress and a permissions service asking the console through the Inbox.
type permissionEnv struct {
	*env
	svc   *permissions.Service
	agent apitypes.Agent
	run   uuid.UUID
}

func newPermissionEnv(t *testing.T) *permissionEnv {
	t.Helper()
	e := newEnv(t)
	agent := decode[apitypes.Agent](t, e.expect(201, "POST", e.agents(), map[string]any{"name": "asker", "model": map[string]any{"provider": "anthropic", "modelId": "claude-x"}}))
	_, run, err := e.st.InsertMessageAndRun(context.Background(), store.NewRun{AgentID: agent.ID, RunID: uuid.Must(uuid.NewV7()), Text: "deploy", Start: true, InstanceID: uuid.Must(uuid.NewV7())})
	if err != nil {
		t.Fatal(err)
	}
	svc := &permissions.Service{Store: e.st, Inbox: e.api.Inbox, Poll: 20 * time.Millisecond}
	e.api.Permissions = svc
	return &permissionEnv{env: e, svc: svc, agent: agent, run: run.ID}
}

// ask asks in the background and returns the pending request and where the answer will come.
func (p *permissionEnv) ask(ctx context.Context, title string) (apitypes.PermissionRequest, chan executor.PermissionAnswer) {
	return p.askRequest(ctx, executor.PermissionAsk{Runtime: "claude-code", Kind: "command", Title: title, Detail: "make deploy"})
}

func (p *permissionEnv) askRequest(ctx context.Context, ask executor.PermissionAsk) (apitypes.PermissionRequest, chan executor.PermissionAnswer) {
	p.t.Helper()
	ask.AgentID, ask.RunID = p.agent.ID, p.run
	before := len(decode[apitypes.PermissionRequestList](p.t, p.expect(200, "GET", "/agents/"+p.agent.ID.String()+"/permission-requests", nil)).Requests)
	out := make(chan executor.PermissionAnswer, 1)
	go func() {
		out <- p.svc.AskPermission(ctx, ask)
	}()
	for deadline := time.Now().Add(10 * time.Second); time.Now().Before(deadline); time.Sleep(10 * time.Millisecond) {
		list := decode[apitypes.PermissionRequestList](p.t, p.expect(200, "GET", "/agents/"+p.agent.ID.String()+"/permission-requests?state=pending", nil)).Requests
		if len(list) > before {
			return list[len(list)-1], out
		}
	}
	p.t.Fatal("the request did not appear")
	return apitypes.PermissionRequest{}, nil
}

// question is the Inbox question asking about a request.
func (p *permissionEnv) question(id uuid.UUID) apitypes.InboxMessageSummary {
	p.t.Helper()
	for deadline := time.Now().Add(10 * time.Second); time.Now().Before(deadline); time.Sleep(10 * time.Millisecond) {
		page := decode[struct {
			Messages []apitypes.InboxMessageSummary `json:"messages"`
		}](p.t, p.expect(200, "GET", "/inbox/messages", nil))
		for _, m := range page.Messages {
			if m.Question != nil && m.Question.PermissionRequestID != nil && *m.Question.PermissionRequestID == id {
				return m
			}
		}
	}
	p.t.Fatalf("no Inbox question about %s", id)
	return apitypes.InboxMessageSummary{}
}

func wait(t *testing.T, ch chan executor.PermissionAnswer) executor.PermissionAnswer {
	t.Helper()
	select {
	case a := <-ch:
		return a
	case <-time.After(10 * time.Second):
		t.Fatal("the runtime got no answer")
		return executor.PermissionAnswer{}
	}
}

// A request shows in the Agent's status and as an Inbox question of kind permission. Answered from the chat and from
// the Inbox at once, it is answered once: the other answer gets a conflict carrying the stored outcome, and the runtime
// gets that outcome. A typed Inbox reply rejects it with that reason, and does not remind the Agent.
func TestAnswerOnceFromChatOrInbox(t *testing.T) {
	p := newPermissionEnv(t)
	ctx := context.Background()
	req, answer := p.ask(ctx, "Run make deploy")
	if req.Kind != "command" || req.Title != "Run make deploy" || req.Detail == nil || *req.Detail != "make deploy" || req.RunID != p.run || req.State != "pending" || req.TaskID != nil {
		t.Fatalf("request: %+v", req)
	}
	status := decode[apitypes.AgentStatus](t, p.expect(200, "GET", "/agents/"+p.agent.ID.String()+"/status", nil))
	if len(status.PermissionRequests) != 1 || status.PermissionRequests[0].ID != req.ID {
		t.Fatalf("status: %+v", status.PermissionRequests)
	}
	q := p.question(req.ID)
	if q.Question.Kind != "permission" || len(q.Question.Options) != 2 || q.Question.State != "open" {
		t.Fatalf("question: %+v", q.Question)
	}
	var wg sync.WaitGroup
	codes := make([]int, 2)
	wg.Add(2)
	go func() {
		defer wg.Done()
		codes[0], _, _ = p.do("POST", "/permission-requests/"+req.ID.String()+"/answer", map[string]any{"decision": "approve"})
	}()
	go func() {
		defer wg.Done()
		codes[1], _, _ = p.do("POST", "/inbox/messages/"+q.ID.String()+"/reply", map[string]any{"optionId": "2", "text": "Reject", "whenBusy": "queue"})
	}()
	wg.Wait()
	if (codes[0] == http.StatusOK) == (codes[1] == http.StatusCreated) {
		t.Fatalf("answered once: chat %d, Inbox %d", codes[0], codes[1])
	}
	got := wait(t, answer)
	if got.Approved != (codes[0] == http.StatusOK) {
		t.Fatalf("the runtime got the winning answer: %+v (chat %d)", got, codes[0])
	}
	code, body, _ := p.do("POST", "/permission-requests/"+req.ID.String()+"/answer", map[string]any{"decision": "approve"})
	var conflict struct {
		Error struct {
			Code    string                                    `json:"code"`
			Details apitypes.PermissionRequestAnsweredDetails `json:"details"`
		} `json:"error"`
	}
	if err := json.Unmarshal(body, &conflict); err != nil || code != 409 || conflict.Error.Code != "permission_request_answered" || conflict.Error.Details.Request.ID != req.ID ||
		conflict.Error.Details.Request.State == "pending" || conflict.Error.Details.Request.AnsweredAt == nil {
		t.Fatalf("answering again: %d %s", code, body)
	}

	req, answer = p.ask(ctx, "Run make deploy again")
	q = p.question(req.ID)
	p.expect(201, "POST", "/inbox/messages/"+q.ID.String()+"/reply", map[string]any{"text": "use the staging target", "whenBusy": "queue"})
	if got := wait(t, answer); got.Approved || got.Reason != "use the staging target" {
		t.Fatalf("typed reply: %+v", got)
	}
	queued, err := p.st.ActiveRun(ctx, p.agent.ID)
	if err != nil || queued == nil || queued.ID != p.run {
		t.Fatalf("the reply goes on: %+v %v", queued, err)
	}
	if page := decode[apitypes.MessagePage](t, p.expect(200, "GET", "/agents/"+p.agent.ID.String()+"/messages", nil)); len(page.Messages) != 1 {
		t.Fatalf("the Inbox answer does not remind the Agent: %d messages", len(page.Messages))
	}
	if list := decode[apitypes.PermissionRequestList](t, p.expect(200, "GET", "/agents/"+p.agent.ID.String()+"/permission-requests", nil)); len(list.Requests) != 0 {
		t.Fatalf("nothing pending: %+v", list.Requests)
	}
}

// Stopping the reply cancels a pending request (reply_stopped): its Inbox question closes, and answering it is a
// conflict.
func TestStopCancelsPendingRequest(t *testing.T) {
	p := newPermissionEnv(t)
	ctx, cancel := context.WithCancelCause(context.Background())
	req, answer := p.ask(ctx, "Run rm -rf build")
	q := p.question(req.ID)
	cancel(executor.CancelReplyStopped)
	if got := wait(t, answer); got.Approved {
		t.Fatalf("a cancelled request is not approved: %+v", got)
	}
	code, body, _ := p.do("POST", "/permission-requests/"+req.ID.String()+"/answer", map[string]any{"decision": "approve"})
	if code != 409 {
		t.Fatalf("answering a cancelled request: %d %s", code, body)
	}
	var conflict struct {
		Error struct {
			Details apitypes.PermissionRequestAnsweredDetails `json:"details"`
		} `json:"error"`
	}
	_ = json.Unmarshal(body, &conflict)
	if r := conflict.Error.Details.Request; r.State != "cancelled" || r.Reason == nil || *r.Reason != "reply_stopped" {
		t.Fatalf("stored: %+v", r)
	}
	if q2 := p.question(req.ID); q2.Question.State != "expired" || q.ID != q2.ID {
		t.Fatalf("the question closes: %+v", q2.Question)
	}
	p.expect(404, "POST", "/permission-requests/"+uuid.NewString()+"/answer", map[string]any{"decision": "approve"})
}

func TestInboxPendingOnlyCountsOpenPermissionRequests(t *testing.T) {
	for _, action := range []string{"cancel", "answer"} {
		t.Run(action, func(t *testing.T) {
			e, _, d := taskEnv(t)
			ctx := t.Context()
			node := d.Nodes[0]
			turn := e.stepTurn(d, node)
			_, run, err := e.st.InsertMessageAndRun(ctx, store.NewRun{AgentID: node.AgentID, RunID: uuid.New(), Text: "deploy", Start: true, InstanceID: uuid.New()})
			if err != nil {
				t.Fatal(err)
			}
			svc := &permissions.Service{Store: e.st, Inbox: e.api.Inbox}
			pending := func() apitypes.InboxPending {
				t.Helper()
				return decode[apitypes.InboxPending](t, e.expect(200, "GET", "/inbox/pending", nil))
			}
			empty := apitypes.FromPending(nil, nil)
			requests := []store.PermissionRequest{
				{RunID: &run.ID, Kind: executor.PermissionCommand, Title: "Run make"},
				{TaskTurnID: &turn, TaskID: &d.Task.ID, NodeRunID: &node.ID, Kind: executor.PermissionQuestion, Title: "Which target?", Question: formRequest().Question},
			}
			for i := range requests {
				r := &requests[i]
				r.ID, r.AgentID, r.Runtime = uuid.New(), node.AgentID, "claude-code"
				if _, err := e.st.CreatePermissionRequest(ctx, *r); err != nil {
					t.Fatal(err)
				}
				from := store.AgentParty(node.AgentID)
				if r.TaskTurnID != nil {
					from.RuntimeID = node.RuntimeID
				}
				id, err := e.api.Inbox.AskPermission(ctx, from, r.ID, r.Title)
				if err != nil {
					t.Fatal(err)
				}
				r.QuestionID = &id
			}
			if p := pending(); len(p.Questions) != 2 || len(p.Unread) != 0 ||
				len(p.ByAgent) != 1 || p.ByAgent[0].AgentID != node.AgentID || p.ByAgent[0].Questions != 1 ||
				len(p.ByTask) != 1 || p.ByTask[0].TaskID != d.Task.ID || p.ByTask[0].Questions != 1 {
				t.Fatalf("open requests: %+v", p)
			}
			for _, r := range requests {
				wantState := "answered"
				if action == "cancel" {
					wantState = "expired"
					if _, changed, err := e.st.CancelPermissionRequest(ctx, r.ID, "reply_stopped"); err != nil || !changed {
						t.Fatalf("cancel: changed=%v, err=%v", changed, err)
					}
				} else {
					// Approve the command and skip the runtime question from the chat.
					approve := r.Kind == executor.PermissionCommand
					if _, err := svc.Answer(ctx, r.ID, approve, "", executor.AnsweredThisComputer); err != nil {
						t.Fatal(err)
					}
				}
				m, err := e.st.GetInboxMessage(ctx, *r.QuestionID, 100)
				if err != nil || m.Question == nil || m.Question.State != wantState || m.ReadAt == nil {
					t.Errorf("ended request: question=%+v, readAt=%v, err=%v", m.Question, m.ReadAt, err)
				}
			}
			if p := pending(); !reflect.DeepEqual(p, empty) {
				t.Errorf("ended requests still pending: %+v", p)
			}
			// Older databases can have expired or answered requests with no read time.
			if _, err := e.st.Pool.Exec(ctx, `UPDATE inbox_messages SET read_at = NULL WHERE id IN ($1, $2)`, *requests[0].QuestionID, *requests[1].QuestionID); err != nil {
				t.Fatal(err)
			}
			if p := pending(); !reflect.DeepEqual(p, empty) {
				t.Errorf("historical requests still pending: %+v", p)
			}
		})
	}
}

// The default mode for new Agents is Full access until someone changes it.
func TestPermissionSettings(t *testing.T) {
	e := newEnv(t)
	if s := decode[apitypes.PermissionSettings](t, e.expect(200, "GET", "/permission-settings", nil)); s.DefaultMode != "full" {
		t.Fatalf("initial: %+v", s)
	}
	if s := decode[apitypes.PermissionSettings](t, e.expect(200, "PUT", "/permission-settings", map[string]any{"defaultMode": "supervised"})); s.DefaultMode != "supervised" {
		t.Fatalf("changed: %+v", s)
	}
}

// The run's timeline lists its permission requests, with how each ended.
func TestRunTimelineShowsPermissionRequests(t *testing.T) {
	p := newPermissionEnv(t)
	req, answer := p.ask(context.Background(), "Run make deploy")
	p.expect(200, "POST", "/permission-requests/"+req.ID.String()+"/answer", map[string]any{"decision": "reject", "reason": "not today"})
	wait(t, answer)
	timeline := decode[struct {
		Entries []map[string]any `json:"entries"`
	}](t, p.expect(200, "GET", "/agents/"+p.agent.ID.String()+"/runs/"+p.run.String()+"/timeline", nil))
	for _, e := range timeline.Entries {
		if e["type"] == "permission_request" {
			if e["requestId"] != req.ID.String() || e["state"] != "rejected" || e["reason"] != "not today" || e["answeredAt"] == nil || e["kind"] != "command" {
				t.Fatalf("entry: %v", e)
			}
			return
		}
	}
	t.Fatalf("no permission entry: %v", timeline.Entries)
}

// Requests a stopped server left pending are cancelled when it starts again (process_exited): no runtime waits for them.
func TestLeftOverRequestsCancelledAtStart(t *testing.T) {
	p := newPermissionEnv(t)
	ctx := context.Background()
	run := p.run
	left, err := p.st.CreatePermissionRequest(ctx, store.PermissionRequest{ID: uuid.Must(uuid.NewV7()), AgentID: p.agent.ID, RunID: &run, Runtime: "codex", Kind: "command", Title: "Run x"})
	if err != nil {
		t.Fatal(err)
	}
	if err := p.svc.CancelLeftOver(ctx); err != nil {
		t.Fatal(err)
	}
	r, err := p.st.GetPermissionRequest(ctx, left.ID)
	if err != nil || r.State != "cancelled" || r.Reason == nil || *r.Reason != "process_exited" {
		t.Fatalf("left over: %+v %v", r, err)
	}
}

func formRequest() executor.PermissionAsk {
	return executor.PermissionAsk{Runtime: "antigravity", Kind: executor.PermissionQuestion, Question: &executor.RuntimeQuestion{Questions: []executor.RuntimeQuestionItem{
		{ID: "q1", Question: "Which target?", AllowOther: true, Options: []executor.RuntimeQuestionOption{{ID: "a", Label: "Aster"}, {ID: "b", Label: "Blue"}}},
		{ID: "q2", Question: "Which checks?", MultiSelect: true, Options: []executor.RuntimeQuestionOption{{ID: "u", Label: "Unit"}, {ID: "i", Label: "Integration"}}},
	}}}
}

func TestRuntimeQuestionAnswerAndSkip(t *testing.T) {
	p := newPermissionEnv(t)
	req, answer := p.askRequest(t.Context(), formRequest())
	q := p.question(req.ID)
	if req.Kind != "question" || req.Title != "Which target?" || req.QuestionAnswer != nil || !reflect.DeepEqual(req.Question, formRequest().Question) ||
		!strings.HasPrefix(q.Preview, "Permission request (in a reply, question): Which target?") {
		t.Fatalf("question: %+v, preview %q", req, q.Preview)
	}
	path := "/permission-requests/" + req.ID.String() + "/answer"
	p.expect(422, "POST", path, map[string]any{"decision": "approve_site"})
	p.expect(422, "POST", path, map[string]any{"decision": "approve"})
	for _, invalid := range [][]executor.RuntimeQuestionItemAnswer{
		{}, {{ID: "q1", Other: "  "}}, {{ID: "q3", Other: "unknown"}}, {{ID: "q1", Selected: []string{"u"}}},
		{{ID: "q1", Selected: []string{"a", "b"}}}, {{ID: "q2", Other: "text"}},
		{{ID: "q1", Other: "one"}, {ID: "q1", Other: "two"}},
	} {
		p.expect(422, "POST", path, map[string]any{"decision": "approve", "answers": invalid})
	}
	if p.question(req.ID).Question.State != "open" {
		t.Fatal("invalid answer closed the question")
	}
	items := []executor.RuntimeQuestionItemAnswer{{ID: "q1", Selected: []string{"b"}, Other: "  custom  "}, {ID: "q2", Selected: []string{"i", "u"}}}
	out := decode[apitypes.PermissionRequest](t, p.expect(200, "POST", path, map[string]any{"decision": "approve", "answers": items}))
	items[0].Other = "custom"
	want := &executor.RuntimeQuestionAnswer{Answers: items}
	got := wait(t, answer)
	if !got.Approved || got.Cancelled || !reflect.DeepEqual(got.QuestionAnswer, want) || !reflect.DeepEqual(out.QuestionAnswer, want) || out.State != "approved" ||
		out.AnsweredVia == nil || *out.AnsweredVia != executor.AnsweredThisComputer || p.question(req.ID).Question.State != "answered" {
		t.Fatalf("answer: %+v, runtime: %+v", out, got.QuestionAnswer)
	}
	p.expect(409, "POST", path, map[string]any{"decision": "reject"})
	req, answer = p.askRequest(t.Context(), formRequest())
	p.question(req.ID)
	out = decode[apitypes.PermissionRequest](t, p.expect(200, "POST", "/permission-requests/"+req.ID.String()+"/answer", map[string]any{"decision": "reject", "reason": "skip"}))
	got = wait(t, answer)
	if got.Approved || got.Cancelled || got.QuestionAnswer != nil || out.State != "rejected" || out.QuestionAnswer != nil || p.question(req.ID).Question.State != "answered" {
		t.Fatalf("skip: %+v, runtime: %+v", out, got)
	}
}

func TestRuntimeQuestionFirstAnswer(t *testing.T) {
	p := newPermissionEnv(t)
	for _, tc := range []struct {
		name            string
		inbox           bool
		body            map[string]string
		selected, other string
	}{
		{"number", true, map[string]string{"text": "2"}, "b", ""},
		{"label", true, map[string]string{"text": "Blue"}, "b", ""},
		{"custom", true, map[string]string{"text": "  Green "}, "", "Green"},
		{"first", true, map[string]string{"optionId": "1"}, "a", ""},
		{"skip", true, map[string]string{"optionId": "2", "text": "skip"}, "", ""},
		{"reason", false, map[string]string{"decision": "approve", "reason": "b"}, "b", ""},
		{"text", false, map[string]string{"decision": "approve", "reason": "Elsewhere"}, "", "Elsewhere"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			req, ch := p.askRequest(t.Context(), formRequest())
			q := p.question(req.ID)
			if tc.inbox {
				p.expect(201, "POST", "/inbox/messages/"+q.ID.String()+"/reply", tc.body)
			} else {
				p.expect(200, "POST", "/permission-requests/"+req.ID.String()+"/answer", tc.body)
			}
			got := wait(t, ch)
			if tc.selected == "" && tc.other == "" {
				if got.Approved || got.Cancelled || got.QuestionAnswer != nil {
					t.Fatalf("skip: %+v", got)
				}
				return
			}
			item := executor.RuntimeQuestionItemAnswer{ID: "q1", Other: tc.other}
			if tc.selected != "" {
				item.Selected = []string{tc.selected}
			}
			if !got.Approved || !reflect.DeepEqual(got.QuestionAnswer, &executor.RuntimeQuestionAnswer{Answers: []executor.RuntimeQuestionItemAnswer{item}}) {
				t.Fatalf("answer: %+v", got.QuestionAnswer)
			}
		})
	}
}

func TestRuntimeQuestionCancelled(t *testing.T) {
	p := newPermissionEnv(t)
	ctx, cancel := context.WithCancelCause(t.Context())
	req, ch := p.askRequest(ctx, formRequest())
	p.question(req.ID)
	cancel(executor.CancelReplyStopped)
	if got := wait(t, ch); !got.Cancelled || got.QuestionAnswer != nil || p.question(req.ID).Question.State != "expired" {
		t.Fatalf("cancel: %+v", got)
	}
}
