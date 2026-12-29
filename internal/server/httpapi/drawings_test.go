package httpapi_test

import (
	"context"
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"

	"loop-now/internal/drawingtools"
	"loop-now/internal/server/apitypes"
	"loop-now/internal/server/coord"
	"loop-now/internal/server/drawings"
	"loop-now/internal/server/folders"
	"loop-now/internal/server/httpapi"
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

// Every Agent of a project can call every drawing tool. A tool or an input that the list of tools does not have is
// refused, and so is an Agent of the platform.
func TestDrawingToolsOverTheAgentAPI(t *testing.T) {
	e := newEnv(t)
	agent, _ := e.newAgent("painter")
	painter := e.agentCaller(agent.ID)
	const actions = "/drawings/actions"
	inputs := map[string]map[string]any{
		drawingtools.ListDrawings:   {},
		drawingtools.CreateDrawing:  {"name": "Login"},
		drawingtools.GetDrawing:     {"drawing": "Login"},
		drawingtools.AddElements:    {"drawing": "Login", "elements": []any{map[string]any{"type": "rectangle", "id": "a", "label": "API"}, map[string]any{"type": "rectangle", "id": "b"}}},
		drawingtools.AddMermaid:     {"drawing": "Login", "mermaid": "flowchart LR\n a --> b"},
		drawingtools.UpdateElements: {"drawing": "Login", "updates": []any{map[string]any{"id": "b", "x": 1}}},
		drawingtools.DeleteElements: {"drawing": "Login", "ids": []string{"a"}},
		drawingtools.GetImage:       {"drawing": "Login"},
		drawingtools.RenameDrawing:  {"drawing": "Login", "name": "Sign in"},
		drawingtools.SavePicture:    {"drawing": "Sign in"},
	}
	for _, tool := range drawingtools.List() {
		out := decode[apitypes.DrawingActionResult](t, painter.expect(200, "POST", actions, map[string]any{"tool": tool.Name, "input": inputs[tool.Name], "toolCallId": "call-1"}))
		if out.IsError || len(out.Content) == 0 || out.Content[0].Type != "text" || out.Content[0].Text == "" {
			t.Errorf("%s: %+v", tool.Name, out)
		}
		if picture := len(out.Content) == 2 && out.Content[1].Type == "image"; picture != (tool.Name == drawingtools.GetImage) {
			t.Errorf("%s: a picture is %v", tool.Name, picture)
		}
	}
	list := decode[drawings.ListSnapshot](t, e.expect(200, "GET", "/drawings", nil)).Drawings
	if len(list) != 1 || list[0].Name != "Sign in" || list[0].ElementCount == 0 || *list[0].UpdatedBy.AgentName != "painter" {
		t.Fatalf("made %+v", list)
	}

	// Who opens it now sees that the Agent is drawing.
	read, stop := openMux(t, e, "", "drawing:"+list[0].ID.String())
	defer stop()
	first := read()
	var snapshot drawings.Snapshot
	if err := json.Unmarshal(first.Data, &snapshot); err != nil || first.Event != drawings.EventSnapshot || len(snapshot.AgentsDrawing) != 1 || *snapshot.AgentsDrawing[0].AgentID != agent.ID {
		t.Errorf("the first event: %s %s", first.Event, first.Data)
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

func rectangle(id string, version int, deleted bool) map[string]any {
	return map[string]any{"id": id, "type": "rectangle", "version": version, "versionNonce": 7, "index": "a" + id, "isDeleted": deleted, "updated": time.Now().UnixMilli()}
}

func elementIDs(t *testing.T, list []json.RawMessage) string {
	t.Helper()
	var out []string
	for _, raw := range list {
		var e struct{ ID string }
		if err := json.Unmarshal(raw, &e); err != nil {
			t.Fatal(err)
		}
		out = append(out, e.ID)
	}
	return strings.Join(out, " ")
}

// A drawing from its making to its end, every request and answer as the contract says.
func TestADrawingOverHTTP(t *testing.T) {
	e := newEnv(t)
	all := "/projects/" + e.dc.Project.ID.String() + "/drawings"
	d := decode[drawings.Drawing](t, e.expect(201, "POST", all, map[string]any{"name": "Plan"}))
	path := "/drawings/" + d.ID.String()
	changes := func(status int, elements ...any) []byte {
		t.Helper()
		return e.expect(status, "POST", path+"/changes", map[string]any{"clientId": "window-1", "elements": elements})
	}
	first := decode[drawings.Applied](t, changes(200, rectangle("1", 1, false), rectangle("2", 1, false)))

	svg := `<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>`
	e.expect(204, "PUT", path+"/files/picture-1", []byte(svg), "Content-Type", "image/svg+xml")
	status, body, header := e.do("GET", path+"/files/picture-1", nil)
	if status != 200 || string(body) != svg || header.Get("Content-Type") != "image/svg+xml" || header.Get("Content-Security-Policy") != httpapi.DrawingFilePolicy || header.Get("X-Content-Type-Options") != "nosniff" {
		t.Errorf("the picture: %d %s %v", status, body, header)
	}
	e.expect(404, "GET", path+"/files/picture-2", nil)
	e.expect(422, "PUT", path+"/files/picture-1", []byte("x"), "Content-Type", "image/tiff")

	picture := rectangle("3", 1, false)
	picture["type"], picture["fileId"] = "image", "picture-1"
	second := decode[drawings.Applied](t, changes(200, picture, rectangle("1", 2, true)))
	e.expect(200, "POST", path+"/changes", map[string]any{"clientId": "window-1", "appState": map[string]any{"viewBackgroundColor": "#fafafa", "gridSize": nil}})
	c := decode[drawings.Content](t, e.expect(200, "GET", path, nil))
	if second.Revision != first.Revision+1 || c.Revision != second.Revision+1 || elementIDs(t, c.Elements) != "2 3" || elementIDs(t, c.DeletedElements) != "1" || len(c.AppState) != 2 || len(c.FileIDs) != 1 || c.Drawing.ElementCount != 2 {
		t.Errorf("%+v", c)
	}
	list := decode[drawings.ListSnapshot](t, e.expect(200, "GET", "/drawings", nil))
	if len(list.Drawings) != 1 || list.Drawings[0].ID != d.ID || list.Drawings[0].ElementCount != 2 {
		t.Errorf("%+v", list)
	}
	e.expectError(413, "payload_too_large", "POST", path+"/changes", map[string]any{"clientId": "w", "elements": []any{map[string]any{"id": "x", "type": "text", "version": 1, "text": strings.Repeat("x", int(drawings.MaxBytes))}}})

	// Someone else goes on with it: an old version, and back to it.
	if _, err := e.api.Drawings.Apply(context.Background(), d.ID, drawings.Agent(uuid.New(), "painter"), drawings.Change{Elements: []json.RawMessage{json.RawMessage(`{"id":"4","type":"text","version":1}`)}}); err != nil {
		t.Fatal(err)
	}
	versions := decode[struct{ Versions []drawings.Version }](t, e.expect(200, "GET", path+"/versions", nil)).Versions
	if len(versions) != 1 || versions[0].ElementCount != 2 {
		t.Fatalf("%+v", versions)
	}
	old := path + "/versions/" + versions[0].ID
	if file := string(e.expect(200, "GET", old, nil)); !strings.Contains(file, "picture-1") || !strings.Contains(file, "dataURL") {
		t.Errorf("an old version: %s", file)
	}
	restored := decode[drawings.Applied](t, e.expect(200, "POST", old+"/restore", nil))
	if c := decode[drawings.Content](t, e.expect(200, "GET", path, nil)); c.Revision != restored.Revision || elementIDs(t, c.Elements) != "2 3" {
		t.Errorf("restored: %+v", c)
	}

	copied := decode[drawings.Drawing](t, e.expect(201, "POST", all, map[string]any{"copyOf": d.ID}))
	if copied.Name != "Plan 2" {
		t.Errorf("a copy: %+v", copied)
	}
	e.expectError(409, "name_conflict", "PATCH", path, map[string]any{"name": "PLAN 2"})
	e.expectError(422, "validation_failed", "PATCH", path, map[string]any{"name": "a/b"})
	if got := decode[drawings.Drawing](t, e.expect(200, "PATCH", path, map[string]any{"name": "Map"})); got.Path != "drawings/Map.excalidraw" {
		t.Errorf("renamed: %+v", got)
	}
	e.expect(204, "DELETE", path, nil)
	e.expect(404, "GET", path, nil)
	if back := decode[drawings.Drawing](t, e.expect(200, "POST", path+"/undelete", nil)); back.ID != d.ID || back.Name != "Map" {
		t.Errorf("back: %+v", back)
	}

	// A file that is no drawing.
	file := filepath.Join(folders.ContextFolder(e.api.Drawings.ContextDir, &e.dc.Project.ID), "drawings", "Map.excalidraw")
	if err := os.WriteFile(file, []byte(`{"elements":[`), 0o644); err != nil {
		t.Fatal(err)
	}
	e.expectError(409, "drawing_unreadable", "GET", path, nil)
	if body := string(changes(409, rectangle("9", 1, false))); !strings.Contains(body, "drawing_unreadable") {
		t.Errorf("%s", body)
	}
	e.expect(409, "GET", path+"/files/picture-1", nil)
	e.expectError(409, "drawing_unreadable", "POST", all, map[string]any{"copyOf": d.ID})
	if err := os.WriteFile(file, make([]byte, drawings.MaxBytes+1), 0o644); err != nil {
		t.Fatal(err)
	}
	e.expectError(413, "payload_too_large", "GET", path, nil)
}

// Every change is on the two streams, also one of the file, of a whole project, and what happens while a window is away.
func TestDrawingEvents(t *testing.T) {
	e := newEnv(t)
	project, err := e.st.CreateProject(context.Background(), e.dc.Organization.ID, "Other")
	if err != nil {
		t.Fatal(err)
	}
	d := decode[drawings.Drawing](t, e.expect(201, "POST", "/projects/"+project.ID.String()+"/drawings", map[string]any{"name": "Plan"}))
	path, own := "/drawings/"+d.ID.String(), "drawing:"+d.ID.String()
	read, stop := openMux(t, e, "", "drawings", own)
	defer stop()
	snapshots := 0
	for snapshots < 2 {
		ev := read()
		if ev.Event != drawings.EventSnapshot {
			t.Fatalf("each stream begins with its snapshot: %+v", ev)
		}
		if ev.Stream == own && decode[drawings.Snapshot](t, ev.Data).Revision != 1 {
			t.Errorf("%s", ev.Data)
		}
		snapshots++
	}
	change := func(id string) {
		t.Helper()
		e.expect(200, "POST", path+"/changes", map[string]any{"clientId": "window-1", "elements": []any{rectangle(id, 1, false)}})
	}
	change("1")
	got := until(t, read, own, drawings.EventContentChanged)
	if c := decode[drawings.ContentChanged](t, got[len(got)-1].Data); c.Revision != 2 || *c.ClientID != "window-1" || elementIDs(t, c.Elements) != "1" || c.By.Kind != "person" {
		t.Errorf("%s", got[len(got)-1].Data)
	}
	cursor := got[len(got)-1].sseID

	// The file, by itself.
	file := filepath.Join(folders.ContextFolder(e.api.Drawings.ContextDir, &project.ID), "drawings", "Plan.excalidraw")
	if err := os.WriteFile(file, []byte(`{"elements":[{"id":"1","type":"rectangle","version":1,"index":"a1","x":5},{"id":"2","type":"text","version":1}]}`), 0o644); err != nil {
		t.Fatal(err)
	}
	got = until(t, read, own, drawings.EventContentChanged)
	if c := decode[drawings.ContentChanged](t, got[len(got)-1].Data); c.Revision != 3 || c.By.Kind != "file" || c.ClientID != nil {
		t.Errorf("%s", got[len(got)-1].Data)
	}
	stop()

	// A window that was away gets what it missed.
	change("3")
	e.expect(200, "PATCH", path, map[string]any{"name": "Map"})
	again, stopAgain := openMux(t, e, cursor, "drawings", own)
	defer stopAgain()
	missed := until(t, again, own, drawings.EventChanged)
	var kinds []string
	for _, ev := range missed {
		kinds = append(kinds, ev.Event)
	}
	if fmt.Sprint(kinds) != "[content.changed content.changed drawing.changed]" {
		t.Errorf("missed: %v", kinds)
	}

	// The project is deleted: both streams say so, whichever comes first.
	e.expect(204, "DELETE", "/projects/"+project.ID.String(), nil)
	for gone := map[string]bool{}; !gone[own] || !gone["drawings"]; {
		ev := again()
		if ev.Event != drawings.EventRemoved {
			continue
		}
		if r := decode[drawings.Removed](t, ev.Data); r.DrawingID != d.ID || r.ProjectID != project.ID {
			t.Errorf("%s: %+v", ev.Stream, r)
		}
		gone[ev.Stream] = true
	}
	e.expect(404, "GET", path, nil)
}

// Drawing sends a change three times a second: these are not written into the audit, the others are.
func TestDrawingIsNotAudited(t *testing.T) {
	e := newEnv(t)
	d := decode[drawings.Drawing](t, e.expect(201, "POST", "/projects/"+e.dc.Project.ID.String()+"/drawings", map[string]any{"name": "Plan"}))
	path := "/drawings/" + d.ID.String()
	e.expect(200, "POST", path+"/changes", map[string]any{"clientId": "w", "elements": []any{rectangle("1", 1, false)}})
	e.expect(204, "PUT", path+"/files/p", []byte("PNG"), "Content-Type", "image/png")
	e.expect(200, "PATCH", path, map[string]any{"name": "Map"})
	e.expect(204, "DELETE", path, nil)
	rows, err := e.st.ListAudit(context.Background(), 20)
	if err != nil {
		t.Fatal(err)
	}
	var operations []string
	for _, row := range rows {
		operations = append(operations, row.Operation)
	}
	if got := strings.Join(operations, " "); got != "deleteDrawing renameDrawing createDrawing" {
		t.Errorf("audited: %s", got)
	}
}

// Each stream has watched what it is about, without the other: a drawing its file, the list the folders.
func TestADrawingStreamAlone(t *testing.T) {
	e := newEnv(t)
	d := decode[drawings.Drawing](t, e.expect(201, "POST", "/projects/"+e.dc.Project.ID.String()+"/drawings", map[string]any{"name": "Plan"}))
	dir := filepath.Join(folders.ContextFolder(e.api.Drawings.ContextDir, &e.dc.Project.ID), "drawings")
	write := func(name string) {
		t.Helper()
		if err := os.WriteFile(filepath.Join(dir, name), []byte(`{"elements":[{"id":"1","type":"text","version":1}]}`), 0o644); err != nil {
			t.Fatal(err)
		}
	}
	own := "drawing:" + d.ID.String()
	read, stop := openMux(t, e, "", own)
	until(t, read, own, drawings.EventSnapshot)
	write("Plan.excalidraw")
	until(t, read, own, drawings.EventContentChanged)
	stop()

	read, stop = openMux(t, e, "", "drawings")
	defer stop()
	until(t, read, "drawings", drawings.EventSnapshot)
	write("New.excalidraw")
	until(t, read, "drawings", drawings.EventCreated)
}
