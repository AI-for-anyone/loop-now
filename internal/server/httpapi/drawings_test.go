package httpapi_test

import (
	"context"
	"encoding/json"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"

	"loop-now/internal/drawingtools"
	"loop-now/internal/server/apitypes"
	"loop-now/internal/server/coord"
	"loop-now/internal/server/drawings"
)

// There are no drawings: the lists are empty, and every request about one says so.
func TestDrawingRequestsWithoutDrawings(t *testing.T) {
	e := newEnv(t)
	for _, path := range []string{"/drawings", "/drawings?projectId=" + e.dc.Project.ID.String()} {
		if got := decode[drawings.ListSnapshot](t, e.expect(200, "GET", path, nil)); got.Drawings == nil || len(got.Drawings) != 0 {
			t.Fatalf("%s: %+v", path, got)
		}
	}
	e.expectError(404, "not_found", "GET", "/drawings?projectId="+uuid.NewString(), nil)
	e.expectError(404, "not_found", "POST", "/projects/"+uuid.NewString()+"/drawings", map[string]any{"name": "Plan"})
	if got := decode[apitypes.Context](t, e.expect(200, "GET", "/context", nil)); got.Limits.Drawing.MaxElements != drawings.MaxElements {
		t.Fatalf("limits: %+v", got.Limits.Drawing)
	}

	d := "/drawings/" + uuid.NewString()
	for _, r := range []struct {
		method, path string
		body         any
		headers      []string
	}{
		{"GET", d, nil, nil},
		{"PATCH", d, map[string]any{"name": "Plan"}, nil},
		{"DELETE", d, nil, nil},
		{"POST", d + "/undelete", nil, nil},
		{"POST", d + "/changes", map[string]any{"clientId": "window-1", "elements": []any{map[string]any{"id": "a", "type": "rectangle", "version": 1}}}, nil},
		{"GET", d + "/events", nil, nil},
		{"GET", d + "/picture.svg", nil, nil},
		{"GET", d + "/picture.svg?theme=dark", nil, nil},
		{"GET", d + "/files/f1", nil, nil},
		{"PUT", d + "/files/f1", []byte("\x89PNG"), []string{"Content-Type", "image/png"}},
		{"GET", d + "/versions", nil, nil},
		{"GET", d + "/versions/v1", nil, nil},
		{"POST", d + "/versions/v1/restore", nil, nil},
	} {
		e.expect(404, r.method, r.path, r.body, r.headers...)
	}

	// What is wrong with the request itself is said first.
	invalid := []string{"X-Contract-Invalid-Request", "1"}
	e.expect(422, "GET", "/drawings?projectId=none", nil, invalid...)
	e.expect(422, "POST", d+"/changes", map[string]any{"elements": []any{}}, invalid...)
	e.expect(422, "GET", d+"/picture.svg?theme=sepia", nil, invalid...)
	e.expect(413, "PUT", d+"/files/f1", make([]byte, drawings.MaxFileBytes+1), "Content-Type", "image/png")
}

// Every Agent of a project can call every drawing tool, and is told that they cannot draw yet. A tool or an input that
// the list of tools does not have is refused before that, and so is an Agent of the platform.
func TestDrawingToolsOverTheAgentAPI(t *testing.T) {
	e := newEnv(t)
	agent, _ := e.newAgent("painter")
	painter := e.agentCaller(agent.ID)
	const actions = "/drawings/actions"
	inputs := map[string]map[string]any{
		drawingtools.ListDrawings:   {},
		drawingtools.CreateDrawing:  {"name": "Login"},
		drawingtools.GetDrawing:     {"drawing": "Login"},
		drawingtools.AddElements:    {"drawing": "Login", "elements": []any{map[string]any{"type": "rectangle", "label": "API"}}},
		drawingtools.AddMermaid:     {"drawing": "Login", "mermaid": "flowchart LR\n a --> b"},
		drawingtools.UpdateElements: {"drawing": "Login", "updates": []any{map[string]any{"id": "a", "x": 1}}},
		drawingtools.DeleteElements: {"drawing": "Login", "ids": []string{"a"}},
		drawingtools.GetImage:       {"drawing": "Login"},
		drawingtools.RenameDrawing:  {"drawing": "Login", "name": "Sign in"},
		drawingtools.SavePicture:    {"drawing": "Login"},
	}
	for _, tool := range drawingtools.List() {
		out := decode[apitypes.DrawingActionResult](t, painter.expect(200, "POST", actions, map[string]any{"tool": tool.Name, "input": inputs[tool.Name], "toolCallId": "call-1"}))
		if !out.IsError || len(out.Content) != 1 || out.Content[0].Type != "text" || !strings.Contains(out.Content[0].Text, "yet") {
			t.Errorf("%s: %+v", tool.Name, out)
		}
	}

	invalid := []string{"X-Contract-Invalid-Request", "1"}
	painter.expect(422, "POST", actions, map[string]any{"tool": "delete_drawing", "input": map[string]any{"drawing": "Login"}}, invalid...)
	// What the input lacks is said in words the Agent can act on.
	wrong := painter.expect(422, "POST", actions, map[string]any{"tool": "get_drawing", "input": map[string]any{}})
	if !strings.Contains(string(wrong), "'drawing'") {
		t.Fatalf("a missing drawing: %s", wrong)
	}
	painter.expect(413, "POST", actions, map[string]any{"tool": "add_mermaid", "input": map[string]any{"drawing": "Login", "mermaid": strings.Repeat("x", 4<<20)}})

	platform := e.agentCaller(e.platformAgent("inspector").ID)
	platform.expectError(403, "forbidden", "POST", actions, map[string]any{"tool": "list_drawings", "input": map[string]any{}})
}

// A chat message can say which drawing is shown beside the conversation. One that is not there does not hold it up.
func TestMessageWithTheShownDrawing(t *testing.T) {
	e := newEnv(t)
	_, a := e.newAgent("painter")
	e.expect(202, "POST", a+"/messages", map[string]any{"text": "What did I write on it?", "shownDrawingId": uuid.NewString()})
	e.expect(422, "POST", a+"/messages", map[string]any{"text": "What did I write on it?", "shownDrawingId": "Plan"}, "X-Contract-Invalid-Request", "1")
}

// The two streams come over GET /events: the list with its snapshot and every kind of event, and a drawing's that cannot
// be opened because there is no such drawing.
func TestDrawingStreams(t *testing.T) {
	e := newEnv(t)
	missing := "drawing:" + uuid.NewString()
	read, stop := openMux(t, e, "", "drawings", missing)
	defer stop()
	var snapshot, refused bool
	for !snapshot || !refused {
		switch ev := read(); {
		case ev.kind == "stream.error" && ev.Stream == missing && ev.Error.Code == "not_found":
			refused = true
		case ev.Stream == "drawings" && ev.Event == drawings.EventSnapshot && string(ev.Data) == `{"drawings":[]}`:
			snapshot = true
		default:
			t.Fatalf("unexpected %+v", ev)
		}
	}
	e.expectError(422, "validation_failed", "GET", "/events?stream=drawing:none", nil)

	d := drawings.Drawing{ID: uuid.New(), ProjectID: e.dc.Project.ID, Name: "Plan", Path: "drawings/Plan.excalidraw", CreatedAt: time.Now().UTC(), UpdatedAt: time.Now().UTC(),
		UpdatedBy: drawings.Person(), Readable: true}
	send := func(event string, v any) {
		data, _ := json.Marshal(v)
		if _, err := e.co.AppendEvent(context.Background(), coord.DrawingListStream, event, data); err != nil {
			t.Fatal(err)
		}
	}
	send(drawings.EventCreated, drawings.Changed{Drawing: d})
	send(drawings.EventChanged, drawings.Changed{Drawing: d})
	send(drawings.EventRemoved, drawings.Removed{DrawingID: d.ID, ProjectID: d.ProjectID})
	first := read()
	if first.Event != drawings.EventCreated || read().Event != drawings.EventChanged || read().Event != drawings.EventRemoved {
		t.Fatalf("the events in their order, first %+v", first)
	}
	stop()

	// A reader that comes back goes on after its last event.
	again, stopAgain := openMux(t, e, first.sseID, "drawings")
	defer stopAgain()
	if ev := again(); ev.Event != drawings.EventChanged {
		t.Fatalf("resumes after the created one: %+v", ev)
	}
}
