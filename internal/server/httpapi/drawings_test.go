package httpapi_test

import (
	"context"
	"encoding/json"
	"testing"
	"time"

	"github.com/google/uuid"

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
	e.expect(413, "PUT", d+"/files/f1", make([]byte, drawings.MaxFileBytes+1), "Content-Type", "image/png")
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
