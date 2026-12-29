package drawingactions

import (
	"github.com/google/uuid"

	"loop-now/internal/drawingtools"
	"loop-now/internal/server/apitypes"
)

// Caller is the running process a drawing tool's call comes from, as the executor knows it.
type Caller struct {
	RunID uuid.UUID // the run, or the task turn, it is replying in
	// OpenToolCall is the id of the reply's one open call of a drawing tool, for a CLI that gives the MCP server no id of
	// its own (Antigravity, Grok); "" when there is none or more than one.
	OpenToolCall func(tool string) string
	// Record keeps an event in that reply's record.
	Record func(typ string, data map[string]any)
}

// Callers finds the live process of a running instance (an Agent's chat, or a task step instance) while it replies.
type Callers interface {
	DrawingCaller(instance uuid.UUID) (Caller, bool)
}

// EventTool is the event that keeps what a call of a drawing tool did (TimelineTool.drawing), by the CLI's id of the call.
const EventTool = "tool.drawing"

// toolEvent is the data of an EventTool.
func toolEvent(toolCallID string, d apitypes.ToolDrawing) map[string]any {
	data := map[string]any{"toolCallId": toolCallID, "tool": d.Tool}
	if d.DrawingID != nil {
		data["drawingId"] = d.DrawingID.String()
	}
	if d.Name != nil {
		data["name"] = *d.Name
	}
	if d.Count != nil {
		data["count"] = *d.Count
	}
	return data
}

// ToolDrawingOf reads the data of an EventTool as it comes back from the database (or as it was given); false when it
// names no drawing tool.
func ToolDrawingOf(data map[string]any) (apitypes.ToolDrawing, bool) {
	tool, _ := data["tool"].(string)
	if _, ok := drawingtools.Lookup(tool); !ok {
		return apitypes.ToolDrawing{}, false
	}
	d := apitypes.ToolDrawing{Tool: tool}
	if s, ok := data["drawingId"].(string); ok {
		if id, err := uuid.Parse(s); err == nil {
			d.DrawingID = &id
		}
	}
	if name, ok := data["name"].(string); ok {
		d.Name = &name
	}
	switch n := data["count"].(type) {
	case float64:
		count := int(n)
		d.Count = &count
	case int:
		d.Count = &n
	}
	return d, true
}
