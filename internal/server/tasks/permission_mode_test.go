package tasks

import (
	"context"
	"encoding/json"
	"testing"
	"time"

	"loop-now/internal/server/apitypes"
	"loop-now/internal/server/auth"
	"loop-now/internal/server/coord"
	"loop-now/internal/server/db"
	"loop-now/internal/server/executor"
	"loop-now/internal/server/inbox"
	"loop-now/internal/server/permissions"
	"loop-now/internal/server/prompts"
	"loop-now/internal/server/store"
	"loop-now/internal/server/taskruntime"
)

// A task step runs in the permission mode its Agent had when the task started: changing the Agent's mode later does
// not change the step's.
func TestTaskInstanceUsesAgentModeAtStart(t *testing.T) {
	svc, taskID, p := fixture(t, false)
	ctx := context.Background()
	supervised, full := "supervised", "full"
	agent, err := svc.Store.UpdateAgent(ctx, p.ID, store.AgentPatch{PermissionMode: &supervised})
	if err != nil {
		t.Fatal(err)
	}
	var captured taskruntime.Configuration
	err = svc.Store.Pool.InTx(ctx, func(tx *db.Tx) error {
		project := prompts.ProjectRules{ID: *agent.ProjectID}
		if err := tx.QueryRow(ctx, `SELECT prompt,prompt_version FROM projects WHERE id=$1`, project.ID).Scan(&project.Prompt, &project.Version); err != nil {
			return err
		}
		c, err := svc.Store.CaptureTaskAgent(ctx, tx, p.ID, p.RuntimeID, project)
		captured = c.Configuration
		return err
	})
	if err != nil || captured.PermissionMode != "supervised" {
		t.Fatalf("captured: %q %v", captured.PermissionMode, err)
	}
	scope, err := taskruntime.TaskScope(p.ID, taskID)
	if err != nil {
		t.Fatal(err)
	}
	snap, err := taskruntime.Capture(scope, p.RuntimeID, taskruntime.CaptureInput{Configuration: captured, Credentials: taskruntime.Credentials{CLI: map[string]taskruntime.CredentialPayload{}}})
	if err != nil {
		t.Fatal(err)
	}
	data, err := snap.Encode()
	if err != nil {
		t.Fatal(err)
	}
	if _, err := svc.Store.Pool.Exec(ctx, `UPDATE task_instances SET snapshot=$2 WHERE id=$1`, p.RuntimeID, data); err != nil {
		t.Fatal(err)
	}
	if _, err := svc.Store.UpdateAgent(ctx, p.ID, store.AgentPatch{PermissionMode: &full}); err != nil {
		t.Fatal(err)
	}
	got, err := (&Source{Store: svc.Store}).ExecutionSnapshot(ctx, p.RuntimeID)
	if err != nil || got.PermissionMode != "supervised" {
		t.Fatalf("the step's mode: %q %v", got.PermissionMode, err)
	}
}

// A task step's permission request belongs to its task turn and node, with the Agent the instance runs: the node's
// pending list shows it and goes to the task's event stream on every change; answering it gives the step the answer.
func TestTaskStepPermissionRequestOnNode(t *testing.T) {
	s, id, p := fixture(t, false)
	ctx := context.Background()
	tt := turn(t, s, id)
	svc := &permissions.Service{Store: s.Store, Poll: 10 * time.Millisecond, Changed: func(r store.PermissionRequest) {
		if err := EmitNodePermissionRequests(ctx, s.Store, *r.TaskTurnID); err != nil {
			t.Error(err)
		}
	}}
	answer := make(chan executor.PermissionAnswer, 1)
	go func() {
		answer <- svc.AskPermission(ctx, executor.PermissionAsk{AgentID: p.RuntimeID, RunID: tt.ID, Runtime: "claude-code", Kind: "command", Title: "Run make deploy"})
	}()
	// The request is in the database before its event is on the stream (Changed runs after it is saved), so wait for
	// the event, as the console does, before answering: answering earlier makes that event carry an empty list.
	nodeEvents := func() []int {
		t.Helper()
		events, err := s.Store.TaskEvents(ctx, &id, nil, 0, 1000)
		if err != nil {
			t.Fatal(err)
		}
		var sizes []int
		for _, e := range events {
			if e.Type == EventNodePermissionRequests {
				var v apitypes.TaskNodePermissionRequests
				if err := json.Unmarshal(e.Data, &v); err != nil {
					t.Fatal(err)
				}
				sizes = append(sizes, len(v.Requests))
			}
		}
		return sizes
	}
	for deadline := time.Now().Add(5 * time.Second); len(nodeEvents()) == 0 && time.Now().Before(deadline); {
		time.Sleep(10 * time.Millisecond)
	}
	list, err := s.NodePermissionRequests(ctx, auth.Principal{Kind: auth.KindConsole}, id, tt.NodeRunID)
	if err != nil {
		t.Fatal(err)
	}
	if len(list.Requests) != 1 || list.RuntimeID != p.RuntimeID {
		t.Fatalf("node list: %+v", list)
	}
	r := list.Requests[0]
	if r.AgentID != p.ID || r.RunID != tt.ID || r.TaskID == nil || *r.TaskID != id || r.NodeRunID == nil || *r.NodeRunID != tt.NodeRunID {
		t.Fatalf("request: %+v", r)
	}
	if _, err := svc.Answer(ctx, r.ID, true, "", "this_computer"); err != nil {
		t.Fatal(err)
	}
	select {
	case a := <-answer:
		if !a.Approved {
			t.Fatalf("answer: %+v", a)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("the step got no answer")
	}
	// The answer's event is on the stream before the step gets the answer (Changed runs before AskPermission returns).
	sizes := nodeEvents()
	if len(sizes) < 2 || sizes[0] != 1 || sizes[len(sizes)-1] != 0 {
		t.Fatalf("node events: %v", sizes)
	}
	if _, err := s.NodePermissionRequests(ctx, auth.Principal{Kind: auth.KindAgent, ID: p.ID}, id, tt.NodeRunID); err == nil {
		t.Fatal("only the console reads a node's requests")
	}
}

// A task step's permission request asks the console in the Inbox as the task instance: the question belongs to the task and
// its node (so "Needs you" links to the card on the task page, not to the Agent's own chat), names the Agent it runs, and is
// not the node's own question (a step may still ask one). Answering it in the Inbox gives the step the answer.
func TestTaskStepPermissionQuestionBelongsToTheTask(t *testing.T) {
	s, id, p := fixture(t, false)
	ctx := context.Background()
	tt := turn(t, s, id)
	in := &inbox.Service{St: s.Store, Tasks: s, Co: coord.New(coord.Options{StreamMaxLen: 100}), O: inbox.Options{MaxMessage: 65536, PreviewChars: 100}}
	svc := &permissions.Service{Store: s.Store, Inbox: in, Poll: 10 * time.Millisecond}
	answer := make(chan executor.PermissionAnswer, 1)
	go func() {
		answer <- svc.AskPermission(ctx, executor.PermissionAsk{AgentID: p.RuntimeID, RunID: tt.ID, Runtime: "claude-code", Kind: "file_change", Title: "Write index.html"})
	}()
	var questions []store.InboxMessage
	for deadline := time.Now().Add(5 * time.Second); len(questions) == 0 && time.Now().Before(deadline); time.Sleep(10 * time.Millisecond) {
		var err error
		if questions, _, err = in.Pending(ctx); err != nil {
			t.Fatal(err)
		}
	}
	if len(questions) != 1 {
		t.Fatalf("pending questions: %+v", questions)
	}
	q := questions[0]
	if q.Question == nil || q.Question.Kind != "permission" {
		t.Fatalf("not a permission question: %+v", q.Question)
	}
	if q.Task == nil || q.Task.TaskID != id || q.Task.RuntimeID != p.RuntimeID || q.Task.NodeRunID == nil || *q.Task.NodeRunID != tt.NodeRunID {
		t.Fatalf("the question does not belong to the task's node: %+v", q.Task)
	}
	if q.From.Kind != "agent" || q.From.ID != p.ID {
		t.Fatalf("the question is not from the Agent the instance runs: %+v", q.From)
	}
	record := current(t, s, id)
	if node := record.Current(); node.Question != nil {
		t.Fatalf("the permission question became the node's own question: %+v", node.Question)
	}
	if err := in.AnswerPermission(ctx, q.ID, store.PermissionReply{Approve: true, Via: executor.AnsweredInbox}); err != nil {
		t.Fatal(err)
	}
	select {
	case a := <-answer:
		if !a.Approved {
			t.Fatalf("answer: %+v", a)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("the step got no answer")
	}
}
