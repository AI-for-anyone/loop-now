package e2e_test

import (
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"testing"
	"time"

	"loop-now/internal/server/auth"
	"loop-now/internal/server/taskmodel"
	"loop-now/internal/server/workflow"

	"github.com/google/uuid"
)

// testTaskClient issues a manual test token in the isolated test schema. It is not evidence of Pi running the CLI
// on its own.
func testTaskClient(t *testing.T, s *server, agentOrRuntime string) *loopctl {
	t.Helper()
	tok, err := auth.NewToken(auth.AgentPrefix)
	if err != nil {
		t.Fatal(err)
	}
	if err = s.a.Store.InsertAgentToken(context.Background(), tok.ID, uuid.MustParse(agentOrRuntime), s.a.InstanceID, tok.Hash); err != nil {
		t.Fatal(err)
	}
	return newLoopctl(t, map[string]string{"LOOPCTL_AGENT_URL": "http://" + s.a.Addr() + "/agent/v1", "LOOPCTL_AGENT_TOKEN": tok.Plain})
}

func taskCLIInput(t *testing.T, l *loopctl, input any, args ...string) map[string]any {
	t.Helper()
	b, err := json.Marshal(input)
	if err != nil {
		t.Fatal(err)
	}
	l.stdin = string(b)
	return l.run(append(args, "--from-file", "-")...).ok(t)
}

func waitCLITask(t *testing.T, s *server, id string, fn func(taskmodel.Detail) bool) taskmodel.Detail {
	t.Helper()
	for until := time.Now().Add(20 * time.Second); time.Now().Before(until); time.Sleep(20 * time.Millisecond) {
		r, err := s.a.Store.GetTask(context.Background(), uuid.MustParse(id))
		if err != nil {
			t.Fatal(err)
		}
		if fn(r.View) {
			return r.View
		}
		if r.View.Task.Status == "blocked" {
			reason := ""
			if r.View.Task.Reason != nil {
				reason = *r.View.Task.Reason
			}
			t.Fatalf("task blocked while awaiting execution: reason=%s", reason)
		}
	}
	t.Fatal("task condition timeout")
	return taskmodel.Detail{}
}

func taskCLIRequest(agent, description string) taskmodel.CreateInput {
	// Leave a space so fakepi recognizes !sleep as a separate token instead of joining it with "Node description:" (the
	// node prompt in tasks/service.go) into one token.
	return taskmodel.CreateInput{ActionID: uuid.New(), Title: "CLI general task", Request: map[string]any{}, Workflow: workflow.Definition{StartStepID: "work", Steps: []workflow.Step{{ID: "work", Title: "Run", Description: " " + description, AgentID: uuid.MustParse(agent), InputFields: []workflow.Field{}, OutputFields: []workflow.Field{{Name: "file", Type: "artifact", Required: true}}, Inputs: map[string]workflow.Source{}}}, Edges: []workflow.Edge{}}}
}

func TestTaskCLIWithFakePi(t *testing.T) {
	w := newWorld(t, false)
	s := w.start(nil)
	defer s.stop()
	agent := s.createAgent("Task Manager")
	s.console(200, "PUT", "/projects/"+s.defaultProject()+"/manager", map[string]any{"agentId": agent})
	manager := testTaskClient(t, s, agent)
	manager.run("task", "agents").ok(t)
	input := taskCLIRequest(agent, "!sleep=2s")
	created := taskCLIInput(t, manager, input, "task", "create")
	id := created["task"].(map[string]any)["id"].(string)
	// Resending the same action/body returns the same task instead of creating another one.
	replayed := taskCLIInput(t, manager, input, "task", "create")
	if replayed["task"].(map[string]any)["id"] != id {
		t.Fatal("duplicate creation")
	}
	page := manager.run("task", "list", "--limit", "1").ok(t)
	if len(page["tasks"].([]any)) != 1 {
		t.Fatal(page)
	}
	running := waitCLITask(t, s, id, func(d taskmodel.Detail) bool {
		return d.Task.Status == "running" && s.a.Executor.Process(d.Nodes[0].RuntimeID).State == "busy"
	})
	n := running.Nodes[0]
	node := testTaskClient(t, s, n.RuntimeID.String())
	current := node.run("task", "current").ok(t)
	if current["task"].(map[string]any)["id"] != id {
		t.Fatal(current)
	}
	file := filepath.Join(t.TempDir(), "result.txt")
	if err := os.WriteFile(file, []byte("retained CLI artifact"), 0o600); err != nil {
		t.Fatal(err)
	}
	artifact := node.run("task", "artifact", "put", id, n.ID.String(), "--action-id", uuid.NewString(), "--file", file).ok(t)
	submitted := taskCLIInput(t, node, map[string]any{"actionId": uuid.NewString(), "output": map[string]any{"file": map[string]any{"artifactId": artifact["id"]}}, "edgeId": nil}, "task", "submit", id, n.ID.String())
	if submitted["status"] != "submitted" {
		t.Fatal(submitted)
	}
	before := manager.run("task", "get", id).ok(t)
	if before["task"].(map[string]any)["status"] == "completed" {
		t.Fatal("advanced before fakepi round settled")
	}
	waitCLITask(t, s, id, func(d taskmodel.Detail) bool { return d.Task.Status == "completed" && d.Cleanup == "archived" })
	manager.run("task", "artifact", "list", id).ok(t)
	out := filepath.Join(t.TempDir(), "download.txt")
	manager.run("task", "artifact", "get", id, artifact["id"].(string), "--out", out).ok(t)
	b, err := os.ReadFile(out)
	if err != nil || string(b) != "retained CLI artifact" {
		t.Fatal("artifact did not survive directory cleanup", err)
	}
	node.run("task", "current").fails(t, "unauthenticated", 5)
}

// A Manager that leaves actionId out gets one made by loopctl and printed as meta.actionId; resending with that one is the same
// action (the same task, not a second one), and a submit without one works too.
func TestTaskCLIMadeActionID(t *testing.T) {
	w := newWorld(t, false)
	s := w.start(nil)
	defer s.stop()
	agent := s.createAgent("Action Manager")
	s.console(200, "PUT", "/projects/"+s.defaultProject()+"/manager", map[string]any{"agentId": agent})
	manager := testTaskClient(t, s, agent)
	input := taskCLIRequest(agent, "!sleep=2s")
	b, err := json.Marshal(input)
	if err != nil {
		t.Fatal(err)
	}
	var withoutID map[string]any
	json.Unmarshal(b, &withoutID)
	delete(withoutID, "actionId")
	b, _ = json.Marshal(withoutID)
	manager.stdin = string(b)
	first := manager.run("task", "create", "--from-file", "-")
	created := first.ok(t)
	made := first.Meta.ActionID
	if _, err := uuid.Parse(made); err != nil {
		t.Fatalf("no actionId printed: %s", first.Stdout)
	}
	id := created["task"].(map[string]any)["id"].(string)
	withoutID["actionId"] = made
	b, _ = json.Marshal(withoutID)
	manager.stdin = string(b)
	again := manager.run("task", "create", "--from-file", "-")
	if again.ok(t)["task"].(map[string]any)["id"] != id || again.Meta.ActionID != made {
		t.Fatalf("resending with the printed actionId created another task: %s", again.Stdout)
	}
	if page := manager.run("task", "list", "--limit", "5").ok(t); len(page["tasks"].([]any)) != 1 {
		t.Fatal(page)
	}
	running := waitCLITask(t, s, id, func(d taskmodel.Detail) bool {
		return d.Task.Status == "running" && s.a.Executor.Process(d.Nodes[0].RuntimeID).State == "busy"
	})
	n := running.Nodes[0]
	node := testTaskClient(t, s, n.RuntimeID.String())
	file := filepath.Join(t.TempDir(), "result.txt")
	if err := os.WriteFile(file, []byte("made action IDs"), 0o600); err != nil {
		t.Fatal(err)
	}
	artifact := node.run("task", "artifact", "put", id, n.ID.String(), "--file", file).ok(t)
	node.stdin = `{"output":{"file":{"artifactId":"` + artifact["id"].(string) + `"}},"edgeId":null}`
	submitted := node.run("task", "submit", id, n.ID.String(), "--from-file", "-")
	if submitted.ok(t)["status"] != "submitted" || submitted.Meta.ActionID == "" {
		t.Fatal(submitted.Stdout)
	}
	waitCLITask(t, s, id, func(d taskmodel.Detail) bool { return d.Task.Status == "completed" })
}

func TestTaskCLIBlockRetryCancel(t *testing.T) {
	w := newWorld(t, false)
	s := w.start(nil)
	defer s.stop()
	agent := s.createAgent("Retry Manager")
	s.console(200, "PUT", "/projects/"+s.defaultProject()+"/manager", map[string]any{"agentId": agent})
	manager := testTaskClient(t, s, agent)
	created := taskCLIInput(t, manager, taskCLIRequest(agent, "!sleep=5s"), "task", "create")
	id := created["task"].(map[string]any)["id"].(string)
	running := waitCLITask(t, s, id, func(d taskmodel.Detail) bool {
		return d.Task.Status == "running" && s.a.Executor.Process(d.Nodes[0].RuntimeID).State == "busy"
	})
	n := running.Nodes[0]
	node := testTaskClient(t, s, n.RuntimeID.String())
	node.stdin = "Needs a retry"
	node.run("task", "fail", id, n.ID.String(), "--action-id", uuid.NewString(), "--reason-file", "-").ok(t)
	note := filepath.Join(t.TempDir(), "note")
	os.WriteFile(note, []byte("Continue the original session"), 0o600)
	d := manager.run("task", "retry", id, "--action-id", uuid.NewString(), "--expected-node-run", n.ID.String(), "--note-file", note, "--yes").ok(t)
	nextID := d["task"].(map[string]any)["currentNodeRunId"].(string)
	if nextID == n.ID.String() {
		t.Fatal("retry reused node run ID")
	}
	// A new submit for the old node must be rejected; it must not silently apply to the new node that was just
	// retried.
	node.stdin = `{"actionId":"` + uuid.NewString() + `","output":{},"edgeId":null}`
	r := node.run("task", "submit", id, n.ID.String(), "--from-file", "-")
	if r.Code != 8 && r.Code != 5 {
		t.Fatalf("old node accepted: %s", r.Stdout)
	}
	manager.run("task", "cancel", id, "--action-id", uuid.NewString(), "--yes").ok(t)
	waitCLITask(t, s, id, func(d taskmodel.Detail) bool { return d.Task.Status == "cancelled" && d.Cleanup == "archived" })
}
