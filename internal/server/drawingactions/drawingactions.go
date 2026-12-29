// Package drawingactions runs the tools Agents draw with (internal/drawingtools) for the instance that calls them, on the
// drawings of its Agent's project (internal/server/drawings), and makes the pictures of drawings the console shows.
package drawingactions

import (
	"context"
	"encoding/json"
	"errors"
	"log/slog"
	"strings"

	"github.com/google/uuid"

	"loop-now/internal/drawingtools"
	"loop-now/internal/server/apitypes"
	"loop-now/internal/server/apperr"
	"loop-now/internal/server/drawinghelper"
	"loop-now/internal/server/drawings"
	"loop-now/internal/server/store"
)

// Who is the identity of a call: the instance (the Agent itself for its chat, the task instance for a task step) and
// the Agent it runs.
type Who struct {
	Instance uuid.UUID
	Agent    uuid.UUID
	// ToolCallID is the CLI's id of this call when it gave one; what the call did is kept with it in the run record.
	ToolCallID string
}

// Program draws: *drawinghelper.Helper.
type Program interface {
	Add(ctx context.Context, elements, add []json.RawMessage, layer string) (drawinghelper.Change, error)
	Mermaid(ctx context.Context, elements []json.RawMessage, source string, x, y *float64) (drawinghelper.Change, error)
	Update(ctx context.Context, elements, updates []json.RawMessage) (drawinghelper.Change, error)
	Remove(ctx context.Context, elements []json.RawMessage, ids []string, all bool) (drawinghelper.Change, error)
	Describe(ctx context.Context, elements []json.RawMessage, ids, marked []string) (drawinghelper.Description, error)
	Picture(ctx context.Context, elements []json.RawMessage, appState, files map[string]json.RawMessage, o drawinghelper.PictureOptions) (drawinghelper.Picture, error)
}

// Service runs the tools.
type Service struct {
	Store      *store.Store
	Drawings   *drawings.Service
	Program    Program
	Callers    Callers // whose reply a call belongs to; nil: nothing is recorded
	ContextDir string  // the folder of the context folders (folders.ContextFolder), for the pictures that are saved
	Log        *slog.Logger
}

// call is one call of a tool while it runs.
type call struct {
	*Service
	who     Who
	agent   store.Agent
	project uuid.UUID
	in      drawingtools.Input
	reply   Caller // RunID is zero when the instance gives no reply

	about apitypes.ToolDrawing // for the run record
}

// Run runs one tool. What goes wrong with a drawing is a result with IsError, for the Agent to read; an error is
// returned only for a tool or an input the list of tools does not have, for an Agent that has no project, and when the
// caller has gone.
func (s *Service) Run(ctx context.Context, who Who, tool string, input json.RawMessage) (apitypes.DrawingActionResult, error) {
	agent, err := s.Store.GetAgent(ctx, who.Agent)
	if err != nil {
		return apitypes.DrawingActionResult{}, err
	}
	if agent.ProjectID == nil {
		return apitypes.DrawingActionResult{}, apperr.Forbidden("Drawings belong to projects, and an Agent of the platform has no project.")
	}
	_, in, err := drawingtools.Parse(tool, input)
	if err != nil {
		var wrong *drawingtools.InputError
		if errors.As(err, &wrong) {
			return apitypes.DrawingActionResult{}, apperr.Invalid("input", wrong.Msg)
		}
		return apitypes.DrawingActionResult{}, err
	}
	c := &call{Service: s, who: who, agent: agent, project: *agent.ProjectID, in: in, about: apitypes.ToolDrawing{Tool: tool}}
	if s.Callers != nil {
		if reply, ok := s.Callers.DrawingCaller(who.Instance); ok {
			c.reply = reply
		}
	}
	out, err := c.run(ctx, tool)
	if err != nil {
		if ctx.Err() != nil {
			return apitypes.DrawingActionResult{}, ctx.Err()
		}
		out, c.about.Count = failed(c.sentence(tool, err)), nil
	}
	c.record()
	return out, nil
}

func (c *call) run(ctx context.Context, tool string) (apitypes.DrawingActionResult, error) {
	switch tool {
	case drawingtools.ListDrawings:
		return c.list(ctx)
	case drawingtools.CreateDrawing:
		return c.create(ctx)
	}
	d, err := c.find(ctx, c.in.Drawing)
	if err != nil {
		return apitypes.DrawingActionResult{}, err
	}
	c.is(d)
	switch tool {
	case drawingtools.GetDrawing:
		return c.get(ctx, d)
	case drawingtools.GetImage:
		return c.image(ctx, d)
	case drawingtools.RenameDrawing:
		return c.rename(ctx, d)
	case drawingtools.SavePicture:
		return c.save(ctx, d)
	}
	return c.change(ctx, d, tool)
}

// is notes for the run record which drawing the call is about.
func (c *call) is(d drawings.Drawing) { c.about.DrawingID, c.about.Name = &d.ID, &d.Name }

// record keeps what the call did with its tool call in the run record (TimelineTool.drawing).
func (c *call) record() {
	if id := c.toolCall(); id != "" && c.reply.Record != nil {
		c.reply.Record(EventTool, toolEvent(id, c.about))
	}
}

// toolCall is the CLI's id of this call: the one it said, else that of the reply's one open call of the tool.
func (c *call) toolCall() string {
	if c.who.ToolCallID == "" && c.reply.OpenToolCall != nil {
		c.who.ToolCallID = c.reply.OpenToolCall(c.about.Tool)
	}
	return c.who.ToolCallID
}

func (c *call) by() drawings.Actor { return drawings.Agent(c.agent.ID, c.agent.Name) }

// refusal is why a call does not do what was asked, as a sentence for the Agent.
type refusal string

func (r refusal) Error() string { return string(r) }

// find returns the drawing of the Agent's project with this id or name. One of another project is like none.
func (c *call) find(ctx context.Context, wanted string) (drawings.Drawing, error) {
	wanted = strings.TrimPrefix(strings.TrimSpace(wanted), "/drawings/")
	if id, err := uuid.Parse(wanted); err == nil {
		d, _, err := c.Drawings.Get(ctx, id)
		if err == nil && d.ProjectID == c.project {
			return d, nil
		}
		if err != nil && !apperr.Is(err, apperr.CodeNotFound) {
			return drawings.Drawing{}, err
		}
	}
	list, err := c.Drawings.List(ctx, &c.project)
	if err != nil {
		return drawings.Drawing{}, err
	}
	name := strings.TrimSuffix(wanted, ".excalidraw")
	var alike []drawings.Drawing
	for _, d := range list {
		if d.Name == wanted || d.Name == name {
			return d, nil
		}
		if strings.EqualFold(d.Name, name) {
			alike = append(alike, d)
		}
	}
	if len(alike) == 1 {
		return alike[0], nil
	}
	return drawings.Drawing{}, refusal("This project has no drawing \"" + wanted + "\". list_drawings has their names and ids.")
}

// sentence says for the Agent what went wrong.
func (c *call) sentence(tool string, err error) string {
	var why refusal
	var refused *drawinghelper.Refusal
	var known *apperr.Error
	switch {
	case errors.As(err, &why):
		return string(why)
	case errors.As(err, &refused):
		return refused.Msg
	case errors.As(err, &known) && known.Status < 500:
		var said []string
		for _, f := range known.Fields {
			said = append(said, "The "+f.Field+" "+f.Message+".")
		}
		if len(said) > 0 {
			return strings.Join(said, " ")
		}
		return known.Message
	}
	if c.Log != nil {
		c.Log.Warn("a drawing tool failed", "tool", tool, "agentId", c.agent.ID, "drawingId", c.about.DrawingID, "err", err)
	}
	line, _, _ := strings.Cut(err.Error(), "\n")
	return "That did not work: " + line
}

// failed is the result of a call that did not do what was asked.
func failed(why string) apitypes.DrawingActionResult {
	return apitypes.DrawingActionResult{IsError: true, Content: []apitypes.DrawingActionContent{{Type: "text", Text: why}}}
}

// said is the result of a call that did, in lines; empty ones are left out.
func said(lines ...string) apitypes.DrawingActionResult {
	var text []string
	for _, line := range lines {
		if line != "" {
			text = append(text, line)
		}
	}
	return apitypes.DrawingActionResult{Content: []apitypes.DrawingActionContent{{Type: "text", Text: strings.Join(text, "\n")}}}
}

// ShownNote is the line that tells an Agent which drawing the person has open beside their conversation; "" when it is
// none the Agent's tools have.
func (s *Service) ShownNote(ctx context.Context, agent, drawing uuid.UUID) string {
	a, err := s.Store.GetAgent(ctx, agent)
	if err != nil || a.ProjectID == nil {
		return ""
	}
	d, _, err := s.Drawings.Get(ctx, drawing)
	if err != nil || d.ProjectID != *a.ProjectID {
		return ""
	}
	return "The person has the drawing \"" + d.Name + "\" (/drawings/" + d.ID.String() + ") open beside this conversation."
}
