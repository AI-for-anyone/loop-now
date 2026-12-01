package app_test

import (
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"loop-now/internal/server/apitypes"
	"loop-now/internal/server/app"
	"loop-now/internal/server/auth"
	"loop-now/internal/server/config"
	"loop-now/internal/server/taskmodel"
	"loop-now/internal/server/workflow"
	"loop-now/internal/testutil/fakeacpbin"

	"github.com/google/uuid"
)

// A task step run by a Grok Agent that asks for its conversation: Grok cannot copy the regular session, so the task
// instance starts a new session whose first message carries the regular conversation (a handoff with reason task_start,
// on the turn's timeline). The task ends and its cleanup records the session Grok keeps.
func TestGrokTaskStartsWithTheConversation(t *testing.T) {
	first, s, task := runGrokTask(t, workflow.Step{WithConversation: true})
	if !strings.Contains(first, "<conversation-handoff>") || !strings.Contains(first, "silver otter") || !strings.Contains(first, "task instance") ||
		!strings.Contains(first, "fake:sleep 1s") || strings.Index(first, "<conversation-handoff>") > strings.Index(first, "fake:sleep 1s") {
		t.Fatalf("the instance's first message carries the regular conversation, before the step:\n%s", first)
	}
	var handoff map[string]any
	if err := s.a.Store.Pool.QueryRow(context.Background(), `SELECT data FROM lifecycle_events WHERE task_id=$1 AND type='context.handoff'`, task).Scan(&handoff); err != nil {
		t.Fatal("the turn records the handoff", err)
	}
	if handoff["reason"] != "task_start" || handoff["fromRuntime"] != "grok" || handoff["toRuntime"] != "grok" || handoff["includedMessages"] == float64(0) {
		t.Fatalf("handoff record: %+v", handoff)
	}
}

// By default a Grok task step starts from a clean conversation: its first message has the step's prompt in the
// standing instructions and the step, but nothing of the regular conversation, and no handoff is recorded.
func TestGrokTaskStartsClean(t *testing.T) {
	first, s, task := runGrokTask(t, workflow.Step{Prompt: "The step's word is quiet heron."})
	if strings.Contains(first, "<conversation-handoff>") || strings.Contains(first, "silver otter") || !strings.Contains(first, "quiet heron") ||
		!strings.Contains(first, "fake:sleep 1s") || strings.Index(first, "quiet heron") > strings.Index(first, "</loop-now-instructions>") {
		t.Fatalf("the instance's first message has the step's prompt and no regular conversation:\n%s", first)
	}
	var handoffs int
	if err := s.a.Store.Pool.QueryRow(context.Background(), `SELECT count(*) FROM lifecycle_events WHERE task_id=$1 AND type='context.handoff'`, task).Scan(&handoffs); err != nil || handoffs != 0 {
		t.Fatalf("a clean step records no handoff: %d %v", handoffs, err)
	}
}

// runGrokTask has a Grok Manager chat once in its regular conversation ("the password is silver otter"), then runs a
// one-step task with the step's prompt and withConversation from extra, to its end and cleanup. It returns the first
// message of the instance's Grok session.
func runGrokTask(t *testing.T, extra workflow.Step) (string, *server, uuid.UUID) {
	t.Helper()
	w := newWorld(t)
	realHome := t.TempDir() // the "real" home: fake Grok keeps its sessions and login under .fakeacp there
	w.options = func(o *app.Options) {
		o.GrokBin = fakeacpbin.Path(t)
		o.RealHome = func() (string, error) { return realHome, nil }
	}
	s := w.start(func(c *config.Config) { c.CodexModelsRefresh = time.Hour })
	t.Cleanup(s.stop)
	ctx := context.Background()
	s.must(200, "GET", "/runtimes?refresh=true", nil) // read the local CLIs' models now
	path, agent := s.createAgent("grok Manager")
	s.must(200, "PATCH", path, map[string]any{"model": map[string]string{"provider": "grok-cli", "modelId": "fake-1"}})
	dc := decode[apitypes.Context](t, s.must(200, "GET", "/context", nil))
	s.must(200, "PUT", "/projects/"+dc.Project.ID.String()+"/manager", map[string]any{"agentId": agent.ID})
	s.must(202, "POST", path+"/messages", map[string]any{"text": "the password is silver otter"})
	s.waitIdle(path)
	if r := s.replies(path); r[len(r)-1].Run.Status != "completed" || !r[len(r)-1].Run.UsageReported || r[len(r)-1].Run.Usage.Input == 0 {
		t.Fatalf("the regular conversation runs on Grok, which reports its usage: %+v", r[len(r)-1].Run)
	}

	body, err := s.a.Tasks.Create(ctx, auth.Principal{Kind: auth.KindAgent, ID: agent.ID}, taskmodel.CreateInput{ActionID: uuid.New(), Title: "grok task", Request: map[string]any{},
		Workflow: workflow.Definition{StartStepID: "work", Steps: []workflow.Step{{ID: "work", Title: "run", Description: " fake:sleep 1s", AgentID: agent.ID,
			InputFields: []workflow.Field{}, OutputFields: []workflow.Field{{Name: "file", Type: "artifact", Required: true}}, Inputs: map[string]workflow.Source{},
			Prompt: extra.Prompt, WithConversation: extra.WithConversation}}, Edges: []workflow.Edge{}}})
	if err != nil {
		t.Fatal(err)
	}
	var created taskmodel.Detail
	if err = json.Unmarshal(body, &created); err != nil {
		t.Fatal(err)
	}
	running := taskWait(t, s, created.Task.ID, func(d taskmodel.Detail) bool {
		return d.Task.Status == "running" && len(d.Nodes[0].RunIDs) > 0 && s.a.Executor.Process(d.Nodes[0].RuntimeID).State == "busy"
	})
	node := running.Nodes[0]
	principal := auth.Principal{Kind: auth.KindAgent, ID: agent.ID, TaskID: created.Task.ID, RuntimeID: node.RuntimeID}
	published, err := s.a.Tasks.Publish(ctx, principal, created.Task.ID, node.ID, uuid.New(), "result.txt", "text/plain", []byte("grok artifact"))
	if err != nil {
		t.Fatal(err)
	}
	var artifact taskmodel.Artifact
	if err = json.Unmarshal(published, &artifact); err != nil {
		t.Fatal(err)
	}
	if _, err = s.a.Tasks.Submit(ctx, principal, created.Task.ID, node.ID, taskmodel.SubmitInput{ActionID: uuid.New(),
		Output: map[string]any{"file": map[string]any{"artifactId": artifact.ID.String()}}}); err != nil {
		t.Fatal(err)
	}
	taskWait(t, s, created.Task.ID, func(d taskmodel.Detail) bool { return d.Task.Status == "completed" && d.Cleanup == "archived" })

	var sha string
	if err = s.a.Store.Pool.QueryRow(ctx, `SELECT blob_sha256 FROM task_archives WHERE runtime_id=$1`, node.RuntimeID).Scan(&sha); err != nil {
		t.Fatal("task archive missing", err)
	}
	data, err := s.a.Store.ReadBlob(ctx, sha)
	if err != nil {
		t.Fatal(err)
	}
	var archive struct {
		Runtime    string `json:"runtime"`
		SessionRef string `json:"sessionRef"`
	}
	if err = json.Unmarshal(data, &archive); err != nil || archive.Runtime != "grok" || archive.SessionRef == "" {
		t.Fatalf("the archive records the Grok session: %s %v", data, err)
	}
	b, err := os.ReadFile(filepath.Join(realHome, ".fakeacp", "sessions", archive.SessionRef+".json"))
	if err != nil {
		t.Fatal(err)
	}
	var session struct {
		Prompts []string `json:"prompts"`
	}
	if err = json.Unmarshal(b, &session); err != nil || len(session.Prompts) == 0 {
		t.Fatalf("the instance's session: %s %v", b, err)
	}
	var calls int
	if err = s.a.Store.Pool.QueryRow(ctx, `SELECT count(*) FROM usage_records WHERE task_id=$1 AND provider='grok-cli' AND input > 0`, created.Task.ID).Scan(&calls); err != nil || calls == 0 {
		t.Fatalf("the task's turn records the usage Grok reports: %d %v", calls, err)
	}
	return session.Prompts[0], s, created.Task.ID
}

// A Grok task step whose session is gone (the case seen with Antigravity: session/load finds nothing after the server
// restarted) blocks saying its session was lost, and retrying it starts the step in a new session: the node message
// comes again with a note that the earlier session was lost and, since the step asked for its Agent's conversation,
// the same copy of that conversation; the step then completes in the new session.
func TestGrokTaskStepWhoseSessionWasLostRunsAgainInANewSession(t *testing.T) {
	w := newWorld(t)
	realHome := t.TempDir()
	w.options = func(o *app.Options) {
		o.GrokBin = fakeacpbin.Path(t)
		o.RealHome = func() (string, error) { return realHome, nil }
	}
	cfg := func(c *config.Config) { c.CodexModelsRefresh = time.Hour }
	s := w.start(cfg)
	ctx := context.Background()
	s.must(200, "GET", "/runtimes?refresh=true", nil)
	path, agent := s.createAgent("grok Manager")
	s.must(200, "PATCH", path, map[string]any{"model": map[string]string{"provider": "grok-cli", "modelId": "fake-1"}})
	dc := decode[apitypes.Context](t, s.must(200, "GET", "/context", nil))
	s.must(200, "PUT", "/projects/"+dc.Project.ID.String()+"/manager", map[string]any{"agentId": agent.ID})
	s.must(202, "POST", path+"/messages", map[string]any{"text": "the password is silver otter"})
	s.waitIdle(path)

	body, err := s.a.Tasks.Create(ctx, auth.Principal{Kind: auth.KindAgent, ID: agent.ID}, taskmodel.CreateInput{ActionID: uuid.New(), Title: "lost session", Request: map[string]any{},
		Workflow: workflow.Definition{StartStepID: "work", Steps: []workflow.Step{{ID: "work", Title: "run", Description: " fake:sleep 1s", AgentID: agent.ID,
			InputFields: []workflow.Field{}, OutputFields: []workflow.Field{}, Inputs: map[string]workflow.Source{}, WithConversation: true}}, Edges: []workflow.Edge{}}})
	if err != nil {
		s.stop()
		t.Fatal(err)
	}
	created := decode[taskmodel.Detail](t, body)
	id := created.Task.ID
	// The first turn ends without a result, so the node blocks with the session the instance started.
	first := taskWait(t, s, id, func(d taskmodel.Detail) bool { return d.Task.Status == "blocked" })
	inst, err := s.a.Store.TaskInstance(ctx, first.Nodes[0].RuntimeID)
	if err != nil || inst.SessionFile == nil || inst.SessionState != "active" || first.Nodes[0].SessionLost {
		s.stop()
		t.Fatal("the first turn records the instance's session", err)
	}
	lost := *inst.SessionFile
	s.stop()
	if err = os.Remove(filepath.Join(realHome, ".fakeacp", "sessions", lost+".json")); err != nil {
		t.Fatal(err)
	}

	s = w.start(cfg)
	defer s.stop()
	if _, err = s.a.Tasks.Retry(ctx, auth.Console(), id, taskmodel.RetryInput{ActionID: uuid.New(), ExpectedNodeRunID: first.Nodes[0].ID}); err != nil {
		t.Fatal(err)
	}
	blocked := taskWait(t, s, id, func(d taskmodel.Detail) bool { return d.Task.Status == "blocked" && len(d.Nodes) == 2 })
	node := blocked.Nodes[1]
	if !node.SessionLost || node.Reason == nil || !strings.Contains(*node.Reason, "session was lost") || blocked.Task.Reason == nil || *blocked.Task.Reason != *node.Reason {
		t.Fatalf("the node blocks saying its session was lost: lost=%v reason=%v", node.SessionLost, node.Reason)
	}
	inst, err = s.a.Store.TaskInstance(ctx, node.RuntimeID)
	if err != nil || inst.SessionState != "missing" {
		t.Fatalf("the instance's session is marked missing: %q %v", inst.SessionState, err)
	}

	if _, err = s.a.Tasks.Retry(ctx, auth.Console(), id, taskmodel.RetryInput{ActionID: uuid.New(), ExpectedNodeRunID: node.ID, Note: "go on"}); err != nil {
		t.Fatal(err)
	}
	running := taskWait(t, s, id, func(d taskmodel.Detail) bool {
		return len(d.Nodes) == 3 && d.Task.Status == "running" && s.a.Executor.Process(d.Nodes[2].RuntimeID).State == "busy"
	})
	again := running.Nodes[2]
	if !again.NewSession || again.SessionLost {
		t.Fatalf("the retried node runs in a new session: %+v", again)
	}
	principal := auth.Principal{Kind: auth.KindAgent, ID: agent.ID, TaskID: id, RuntimeID: again.RuntimeID}
	if _, err = s.a.Tasks.Submit(ctx, principal, id, again.ID, taskmodel.SubmitInput{ActionID: uuid.New(), Output: map[string]any{}}); err != nil {
		t.Fatal(err)
	}
	taskWait(t, s, id, func(d taskmodel.Detail) bool { return d.Task.Status == "completed" })
	inst, err = s.a.Store.TaskInstance(ctx, again.RuntimeID)
	if err != nil || inst.SessionFile == nil || *inst.SessionFile == lost || inst.SessionState != "active" {
		t.Fatalf("the step ran in a new session: %v %v", inst.SessionFile, err)
	}
	b, err := os.ReadFile(filepath.Join(realHome, ".fakeacp", "sessions", *inst.SessionFile+".json"))
	if err != nil {
		t.Fatal(err)
	}
	var session struct {
		Prompts []string `json:"prompts"`
	}
	if err = json.Unmarshal(b, &session); err != nil || len(session.Prompts) == 0 {
		t.Fatalf("the new session: %s %v", b, err)
	}
	msg := session.Prompts[0]
	if !strings.Contains(msg, "earlier session of this step was lost") || !strings.Contains(msg, "Retry note: go on") || !strings.Contains(msg, "fake:sleep 1s") ||
		!strings.Contains(msg, "<conversation-handoff>") || !strings.Contains(msg, "silver otter") {
		t.Fatalf("the new session starts with the conversation copy and the node message with the session note:\n%s", msg)
	}
}
