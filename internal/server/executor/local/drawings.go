package local

import (
	"strings"

	"github.com/google/uuid"

	"loop-now/internal/drawingtools"
	"loop-now/internal/server/agentconfig"
	"loop-now/internal/server/drawingactions"
)

// drawingPrompt is the platform prompt's Drawings section for an Agent given the drawing tools ("" for any other). Every
// Agent of a project pays for it on every turn, so it says only when to draw and what no tool says by itself; the tools
// are named because some CLIs find an MCP server's tools only when told their names.
func (e *Executor) drawingPrompt(snap agentconfig.Snapshot) string {
	if !e.hasToolServer(snap, drawingtools.ServerName) {
		return ""
	}
	names := make([]string, 0, len(drawingtools.List()))
	for _, t := range drawingtools.List() {
		names = append(names, t.Name)
	}
	return "## Drawings\n\n" +
		"- This project has drawings, which people edit by hand and you change with Loop Now's drawing tools (the MCP server " + drawingtools.ServerName + ": " +
		strings.Join(names, ", ") + "; your CLI may show them with the server's name in front). The person sees each change at once.\n" +
		"- When a picture explains it better (a flow, a structure, a plan) or the person asks for one, make a drawing instead of ASCII art or a Mermaid block in your reply. " +
		"When they mean a drawing that is already there, change that one.\n" +
		"- After you draw, look at it with get_image and correct what overlaps or is cut off. Then show it in your reply with the line the tools give you, on a line of its own: ![name](/drawings/<id>).\n"
}

// DrawingCaller implements drawingactions.Callers: the reply an instance's live process is giving; false when it gives
// none.
func (e *Executor) DrawingCaller(instance uuid.UUID) (drawingactions.Caller, bool) {
	e.mu.Lock()
	p := e.procs[instance]
	e.mu.Unlock()
	if p == nil {
		return drawingactions.Caller{}, false
	}
	cur := p.curRun.Load()
	if cur == nil {
		return drawingactions.Caller{}, false
	}
	run := *cur
	return drawingactions.Caller{RunID: run,
		OpenToolCall: func(tool string) string { return p.openTools.find(drawingtools.ServerName, tool) },
		Record:       func(typ string, data map[string]any) { e.event(p.agentID, &run, typ, data) }}, true
}
