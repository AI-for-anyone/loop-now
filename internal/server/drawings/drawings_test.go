package drawings_test

import (
	"encoding/json"
	"testing"
	"time"

	"github.com/getkin/kin-openapi/openapi3"
	"github.com/google/uuid"

	"loop-now/internal/server/contracttest"
	"loop-now/internal/server/drawings"
)

// What the Service returns and the streams send has the fields of the contract's schemas, with everything in it and with
// as little as there can be.
func TestTypesMatchTheContract(t *testing.T) {
	schemas := contracttest.Load(t).Components.Schemas
	now := time.Now().UTC()
	window, version := "window-1", "v1"
	elements := []json.RawMessage{json.RawMessage(`{"id":"a","type":"rectangle","version":3,"versionNonce":7,"index":"a0","isDeleted":false,"x":1.5}`)}
	settings := drawings.AppState{"viewBackgroundColor": json.RawMessage(`"#ffffff"`), "gridSize": json.RawMessage(`null`)}
	d := drawings.Drawing{ID: uuid.New(), ProjectID: uuid.New(), Name: "Plan", Path: "drawings/Plan.excalidraw", CreatedAt: now, UpdatedAt: now,
		UpdatedBy: drawings.Person(), ElementCount: 1, Readable: true}
	byAgent := d
	byAgent.UpdatedBy = drawings.Agent(uuid.New(), "helper")
	for _, c := range []struct {
		schema string
		value  any
	}{
		{"Drawing", d},
		{"Drawing", byAgent},
		{"DrawingList", drawings.ListSnapshot{Drawings: []drawings.Drawing{}}},
		{"DrawingContent", drawings.Content{Drawing: d, Revision: 2, Elements: elements, DeletedElements: elements, AppState: settings, FileIDs: []string{"f"}}},
		{"DrawingContent", drawings.Content{Drawing: d, Elements: []json.RawMessage{}, DeletedElements: []json.RawMessage{}, AppState: drawings.AppState{}, FileIDs: []string{}}},
		{"DrawingChanges", drawings.Change{ClientID: window, Elements: elements, AppState: settings}},
		{"DrawingRevision", drawings.Applied{Revision: 2, Outdated: []string{"a"}}},
		{"DrawingVersion", drawings.Version{ID: version, UpdatedAt: now, UpdatedBy: drawings.Actor{Kind: drawings.ActorFile}, ElementCount: 1}},
		{"SseDrawingListSnapshot", drawings.ListSnapshot{Drawings: []drawings.Drawing{d, byAgent}}},
		{"SseDrawingCreated", drawings.Changed{Drawing: d}},
		{"SseDrawingChanged", drawings.Changed{Drawing: d}},
		{"SseDrawingRemoved", drawings.Removed{DrawingID: d.ID, ProjectID: d.ProjectID}},
		{"SseDrawingSnapshot", drawings.Snapshot{Drawing: d, Revision: 2}},
		{"SseDrawingSnapshot", drawings.Snapshot{Drawing: d, Revision: 2, AgentsDrawing: []drawings.Actor{byAgent.UpdatedBy}}},
		{"SseDrawingAgents", drawings.AgentsDrawing{Agents: []drawings.Actor{byAgent.UpdatedBy}}},
		{"SseDrawingAgents", drawings.AgentsDrawing{Agents: []drawings.Actor{}}},
		{"SseDrawingContentChanged", drawings.ContentChanged{Revision: 3, ClientID: &window, By: drawings.Person(), Elements: elements, AppState: settings}},
		{"SseDrawingContentChanged", drawings.ContentChanged{Revision: 3, By: byAgent.UpdatedBy, RestoredVersionID: &version}},
	} {
		data, err := json.Marshal(c.value)
		if err != nil {
			t.Fatal(err)
		}
		var value any
		if err := json.Unmarshal(data, &value); err != nil {
			t.Fatal(err)
		}
		if err := schemas[c.schema].Value.VisitJSON(value, openapi3.EnableJSONSchema2020()); err != nil {
			t.Errorf("%s: %v\n%s", c.schema, err, data)
		}
	}
}
