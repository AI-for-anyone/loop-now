package api_test

import (
	"strings"
	"testing"
	"time"

	"github.com/getkin/kin-openapi/openapi3"
	"github.com/google/uuid"
	"loop-now/internal/server/apitypes"
	"loop-now/internal/server/contracttest"
)

func TestTimelineToolCommandContract(t *testing.T) {
	for _, file := range []string{"openapi.yaml", "agent-openapi.yaml"} {
		t.Run(file, func(t *testing.T) {
			doc := contracttest.LoadFile(t, file)
			schema := doc.Components.Schemas["TimelineTool"].Value
			entry := apitypes.TimelineToolEntry{TimelineBase: apitypes.TimelineBase{Type: "tool", At: time.Now().UTC()}, ToolCallID: "actual-call", ToolName: "bash", State: "started"}
			for _, command := range []*string{nil, ptrCommand("git status --short")} {
				entry.Command = command
				if err := schema.VisitJSON(jsonValue(t, entry), openapi3.EnableJSONSchema2020()); err != nil {
					t.Fatal(err)
				}
			}
			for _, command := range []any{nil, 123, strings.Repeat("x", 4097)} {
				bad := jsonValue(t, entry).(map[string]any)
				bad["command"] = command
				if err := schema.VisitJSON(bad, openapi3.EnableJSONSchema2020()); err == nil {
					t.Fatal("invalid command accepted")
				}
			}
			entry.Command = nil
			read := apitypes.TimelineToolEntry{TimelineBase: entry.TimelineBase, ToolCallID: "read-call", ToolName: "Read", State: "succeeded", Target: ptrCommand("internal/app/app.go")}
			if err := schema.VisitJSON(jsonValue(t, read), openapi3.EnableJSONSchema2020()); err != nil {
				t.Fatal(err)
			}
			for _, target := range []any{nil, 123, strings.Repeat("x", 513)} {
				bad := jsonValue(t, read).(map[string]any)
				bad["target"] = target
				if err := schema.VisitJSON(bad, openapi3.EnableJSONSchema2020()); err == nil {
					t.Fatal("invalid target accepted")
				}
			}
			drawing, count := uuid.New(), 8
			for _, did := range []apitypes.ToolDrawing{
				{Tool: "add_elements", DrawingID: &drawing, Name: ptrCommand("Login"), Count: &count},
				{Tool: "get_image", DrawingID: &drawing, Name: ptrCommand("Login")},
				{Tool: "list_drawings"},
			} {
				drew := apitypes.TimelineToolEntry{TimelineBase: entry.TimelineBase, ToolCallID: "drawing-call", ToolName: "mcp__loop-now-drawings__" + did.Tool, State: "succeeded", Drawing: &did}
				if err := schema.VisitJSON(jsonValue(t, drew), openapi3.EnableJSONSchema2020()); err != nil {
					t.Fatal(err)
				}
			}
		})
	}
}

func ptrCommand(s string) *string { return &s }
