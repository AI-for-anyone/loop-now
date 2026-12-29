package commands_test

import (
	"encoding/json"
	"os"
	"path/filepath"
	"reflect"
	"testing"

	"loop-now/internal/loopctl/clitest"
	"loop-now/internal/loopctl/output"
)

const drawingUUID = "0192f1a2-0000-7000-8000-0000000000d1"

func progressDrawing() map[string]any {
	return map[string]any{"id": drawingUUID, "name": "Progress", "address": "/drawings/" + drawingUUID}
}

func progressSamples() map[string]clitest.Sample {
	person := map[string]any{"kind": "person", "agentId": nil, "agentName": nil}
	return map[string]clitest.Sample{
		"GET /progress": {Status: 200, Body: map[string]any{
			"drawing": progressDrawing(), "title": "notes-app progress", "note": "", "language": "en",
			"columns": []any{map[string]any{"id": "done", "title": "Done"}, map[string]any{"id": "doing", "title": "In progress"}, map[string]any{"id": "next", "title": "Next"}},
			"rows":    []any{map[string]any{"id": "a", "title": "Left side"}},
			"cards": []any{
				map[string]any{"id": nil, "task": 1, "taskId": taskUUID, "state": "doing", "text": "Night mode", "row": "a", "column": "doing", "moved": false, "deleted": false, "hidden": false},
				map[string]any{"id": "later", "task": nil, "taskId": nil, "state": "planned", "text": "Search", "row": nil, "column": "next", "moved": true, "deleted": false, "hidden": false}},
			"notes": []any{map[string]any{"text": "This one first", "by": person, "card": "later", "task": nil, "row": nil, "column": "next"}}}},
		"PATCH /progress": {Status: 200, Body: map[string]any{"drawing": progressDrawing()}},
	}
}

func progressStub(t *testing.T) (*clitest.Stub, *env) {
	t.Helper()
	s := clitest.NewAgent(t)
	for op, sample := range progressSamples() {
		s.On(op, sample)
	}
	return s, newEnv(t).agent(s.Server.URL)
}

func TestProgressGet(t *testing.T) {
	_, e := progressStub(t)
	got := e.run("progress", "get").ok(t)
	notes := got["notes"].([]any)
	if got["drawing"].(map[string]any)["address"] != "/drawings/"+drawingUUID || notes[0].(map[string]any)["text"] != "This one first" {
		t.Fatal(got)
	}
}

// The change goes to the server as it was written, once.
func TestProgressSet(t *testing.T) {
	const change = `{"rows":[{"id":"a","title":"Left side"}],"cards":[{"task":1,"text":"Night mode","row":"a"}]}`
	file := filepath.Join(t.TempDir(), "change.json")
	if err := os.WriteFile(file, []byte(change), 0o600); err != nil {
		t.Fatal(err)
	}
	for _, from := range []string{"-", file} {
		s, e := progressStub(t)
		e.stdin = change
		if got := e.run("progress", "set", "--from-file", from).ok(t); got["drawing"].(map[string]any)["id"] != drawingUUID {
			t.Fatal(got)
		}
		requests := s.Requests()
		var sent, want any
		_ = json.Unmarshal([]byte(change), &want)
		if len(requests) != 1 || requests[0].Method != "PATCH" || json.Unmarshal(requests[0].Body, &sent) != nil || !reflect.DeepEqual(sent, want) {
			t.Fatalf("%s: sent %+v", from, requests)
		}
	}
	for _, wrong := range []string{"", "[]", "null", "{", "\xff"} {
		s, e := progressStub(t)
		e.stdin = wrong
		e.run("progress", "set", "--from-file", "-").fails(t, output.CodeInvalidArgument, 2)
		if len(s.Requests()) != 0 {
			t.Errorf("%q was sent", wrong)
		}
	}
}
