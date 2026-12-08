package commands_test

import (
	"bytes"
	"encoding/json"
	"net/url"
	"strings"
	"testing"

	"loop-now/internal/loopctl/clitest"
	"loop-now/internal/loopctl/commands"
	"loop-now/internal/loopctl/output"
)

// sentAction returns the actionId of the last request: from its JSON body, or from its query (artifact put sends the file as the
// body).
func sentAction(t *testing.T, s *clitest.Stub) string {
	t.Helper()
	r := lastReq(t, s)
	if q, _ := url.ParseQuery(r.RawQuery); q.Get("actionId") != "" {
		return q.Get("actionId")
	}
	id, _ := lastBody(t, s)["actionId"].(string)
	return id
}

// A write that leaves its actionId out gets one made by loopctl: the request carries it and the output prints it as meta.actionId,
// so the same action can be resent with it. Each call makes a new one.
func TestActionIDMadeWhenLeftOut(t *testing.T) {
	s, e := withTaskSamples(t)
	file := writeFile(t, "artifact.txt", "abc")
	withID := func(input map[string]any, id any) string {
		input["actionId"] = id
		b, _ := json.Marshal(input)
		return string(b)
	}
	withoutID := func(input map[string]any) string {
		delete(input, "actionId")
		b, _ := json.Marshal(input)
		return string(b)
	}
	cases := []struct {
		name  string
		stdin string
		args  []string
	}{
		{"task create", withoutID(taskCreateInput()), []string{"task", "create", "--from-file", "-"}},
		{"task create, actionId null", withID(taskCreateInput(), nil), []string{"task", "create", "--from-file", "-"}},
		{"task create, actionId empty", withID(taskCreateInput(), ""), []string{"task", "create", "--from-file", "-"}},
		{"task submit", `{"output":{},"edgeId":null}`, []string{"task", "submit", taskUUID, nodeUUID, "--from-file", "-"}},
		{"task fail", "It cannot be done", []string{"task", "fail", taskUUID, nodeUUID, "--reason-file", "-"}},
		{"task retry", "", []string{"task", "retry", taskUUID, "--expected-node-run", nodeUUID, "--yes"}},
		{"task cancel", "", []string{"task", "cancel", taskUUID, "--yes"}},
		{"task artifact put", "", []string{"task", "artifact", "put", taskUUID, nodeUUID, "--file", file}},
	}
	seen := map[string]bool{}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			e.stdin = tc.stdin
			r := e.run(tc.args...)
			r.ok(t)
			id := sentAction(t, s)
			// A UUID version 7 of the RFC 9562 variant.
			if !commands.IsUUID(id) || id[14] != '7' || !strings.ContainsRune("89ab", rune(id[19])) {
				t.Fatalf("no UUID v7 actionId was made: %q", id)
			}
			if r.Env.Meta.ActionID != id {
				t.Fatalf("meta.actionId %q is not the one sent (%q): %s", r.Env.Meta.ActionID, id, r.Stdout)
			}
			if seen[id] {
				t.Fatalf("actionId %s was made twice", id)
			}
			seen[id] = true
		})
	}
	// The rest of the input goes to the server as written: a number keeps its precision.
	e.stdin = withoutID(taskCreateInput())
	e.run("task", "create", "--from-file", "-").ok(t)
	if !bytes.Contains(lastReq(t, s).Body, []byte("9007199254740993")) {
		t.Fatal("JSON number lost precision")
	}
	if lastBody(t, s)["title"] != "General task" {
		t.Fatal(lastBody(t, s))
	}
}

// A write that gives its actionId sends it unchanged and prints it too.
func TestActionIDGivenIsSentAndPrinted(t *testing.T) {
	s, e := withTaskSamples(t)
	b, _ := json.Marshal(taskCreateInput())
	e.stdin = string(b)
	r := e.run("task", "create", "--from-file", "-")
	r.ok(t)
	if !bytes.Equal(lastReq(t, s).Body, b) || r.Env.Meta.ActionID != actionUUID {
		t.Fatalf("given actionId: body rewritten or not printed: %s", r.Stdout)
	}
	r = e.run("task", "cancel", taskUUID, "--action-id", actionUUID, "--yes")
	r.ok(t)
	if sentAction(t, s) != actionUUID || r.Env.Meta.ActionID != actionUUID {
		t.Fatal(r.Stdout)
	}
	// Reads have no action.
	if r := e.run("task", "get", taskUUID); r.Env.Meta.ActionID != "" {
		t.Fatal(r.Stdout)
	}
}

// A refused write prints the actionId it sent, and one whose outcome is unknown says how to resend that same action.
func TestActionIDInErrors(t *testing.T) {
	s, e := withTaskSamples(t)
	s.On("POST /tasks", clitest.Sample{Status: 409, Body: apiError("task_conflict", "conflict")})
	input := taskCreateInput()
	delete(input, "actionId")
	b, _ := json.Marshal(input)
	e.stdin = string(b)
	r := e.run("task", "create", "--from-file", "-")
	r.fails(t, "task_conflict", 8)
	if id := sentAction(t, s); !commands.IsUUID(id) || r.Env.Meta.ActionID != id {
		t.Fatalf("refused write did not print its actionId: %s", r.Stdout)
	}

	unreachable := newEnv(t).agent("http://127.0.0.1:1")
	unreachable.block = true
	unreachable.stdin = `{"output":{},"edgeId":null}`
	r = unreachable.run("task", "submit", taskUUID, nodeUUID, "--from-file", "-")
	r.fails(t, output.CodeConnectionFailed, 4)
	if !commands.IsUUID(r.Env.Meta.ActionID) || !strings.Contains(r.Env.Error.Message, r.Env.Meta.ActionID) {
		t.Fatalf("unknown outcome: the message does not give the actionId to resend with: %s", r.Stdout)
	}
	r = unreachable.run("task", "cancel", taskUUID, "--yes")
	r.fails(t, output.CodeConnectionFailed, 4)
	if !commands.IsUUID(r.Env.Meta.ActionID) || !strings.Contains(r.Env.Error.Message, r.Env.Meta.ActionID) {
		t.Fatalf("unknown outcome: the message does not give the actionId to resend with: %s", r.Stdout)
	}
	// A wrong one is still refused before anything is sent.
	r = unreachable.run("task", "cancel", taskUUID, "--action-id", "not-a-uuid", "--yes")
	r.fails(t, output.CodeInvalidArgument, 2)
	if unreachable.dialCount() != 2 {
		t.Fatalf("dials: %d", unreachable.dialCount())
	}
}

// sleep makes its actionId too when it is left out.
func TestSleepActionIDMadeWhenLeftOut(t *testing.T) {
	s, e := agentStub(t)
	s.On("POST /sleep", clitest.Sample{Status: 202, Body: map[string]any{"sleep": sleepRecord("requested", false), "endTurn": true}})
	r := e.run("sleep", "--run", agentUUID, "--seconds", "120")
	r.ok(t)
	if id := sentAction(t, s); !commands.IsUUID(id) || r.Env.Meta.ActionID != id {
		t.Fatalf("sleep without --action-id: %s", r.Stdout)
	}
	unreachable := newEnv(t).agent("http://127.0.0.1:1")
	unreachable.block = true
	r = unreachable.run("sleep", "--run", agentUUID, "--seconds", "120")
	r.fails(t, output.CodeConnectionFailed, 4)
	if !commands.IsUUID(r.Env.Meta.ActionID) || !strings.Contains(r.Env.Error.Message, r.Env.Meta.ActionID) {
		t.Fatalf("sleep, unknown outcome: %s", r.Stdout)
	}
}
