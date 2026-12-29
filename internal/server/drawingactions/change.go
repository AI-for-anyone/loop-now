package drawingactions

import (
	"context"
	"encoding/json"
	"fmt"
	"slices"
	"strings"
	"time"

	"loop-now/internal/drawingtools"
	"loop-now/internal/server/apitypes"
	"loop-now/internal/server/drawinghelper"
	"loop-now/internal/server/drawings"
)

// A change is drawn on what the drawing holds, which takes a moment. When somebody else changed one of the same elements
// meanwhile, for example a person who is moving the shape an arrow is attached to, it is drawn again on what is there
// then: at most this often and this long.
const (
	redraws   = 20
	redrawFor = 15 * time.Second
)

// create is create_drawing. What to draw in it is drawn first: when that cannot be done, there is no empty drawing left.
func (c *call) create(ctx context.Context) (apitypes.DrawingActionResult, error) {
	var made drawinghelper.Change
	var err error
	switch {
	case c.in.Mermaid != "":
		made, err = c.Program.Mermaid(ctx, nil, c.in.Mermaid, nil, nil)
	case len(c.in.Elements) > 0:
		made, err = c.Program.Add(ctx, nil, c.in.Elements, "")
	}
	if err != nil {
		return apitypes.DrawingActionResult{}, err
	}
	in := drawings.Input{Name: c.in.Name}
	if len(made.Changed) > 0 {
		if in.Scene, err = json.Marshal(map[string]any{"type": "excalidraw", "version": 2, "elements": made.Changed}); err != nil {
			return apitypes.DrawingActionResult{}, err
		}
	}
	d, err := c.Drawings.Create(ctx, c.project, c.by(), in)
	if err != nil {
		return apitypes.DrawingActionResult{}, err
	}
	c.is(d)
	c.changedAt(ctx, d, 1)
	ids, count := c.listed(made)
	c.about.Count = &count
	lines := []string{fmt.Sprintf("Made the drawing \"%s\" (id %s) with %s: %s.", d.Name, d.ID, elements(count), ids)}
	if count == 0 {
		lines[0] = fmt.Sprintf("Made the drawing \"%s\" (id %s). It is empty.", d.Name, d.ID)
	}
	if d.Name != strings.TrimSpace(c.in.Name) {
		lines = append(lines, "The project has a drawing of the name you gave already, so this one has a number.")
	}
	return said(append(lines, c.after(d, made)...)...), nil
}

// change is each tool that changes elements.
func (c *call) change(ctx context.Context, d drawings.Drawing, tool string) (apitypes.DrawingActionResult, error) {
	var what string
	var draw func(there []json.RawMessage) (drawinghelper.Change, error)
	switch tool {
	case drawingtools.AddElements:
		what = "Added %s to \"%s\""
		draw = func(there []json.RawMessage) (drawinghelper.Change, error) {
			return c.Program.Add(ctx, there, c.in.Elements, c.in.Layer)
		}
	case drawingtools.AddMermaid:
		what = "Added %s to \"%s\""
		draw = func(there []json.RawMessage) (drawinghelper.Change, error) {
			return c.Program.Mermaid(ctx, there, c.in.Mermaid, c.in.X, c.in.Y)
		}
	case drawingtools.UpdateElements:
		what = "Changed %s of \"%s\""
		draw = func(there []json.RawMessage) (drawinghelper.Change, error) {
			return c.Program.Update(ctx, there, c.in.Updates)
		}
	case drawingtools.DeleteElements:
		what = "Deleted %s of \"%s\""
		draw = func(there []json.RawMessage) (drawinghelper.Change, error) {
			return c.Program.Remove(ctx, there, c.in.IDs, c.in.All)
		}
	default:
		return apitypes.DrawingActionResult{}, fmt.Errorf("the tool %s is not there", tool)
	}
	made, err := c.apply(ctx, d, draw)
	if err != nil {
		return apitypes.DrawingActionResult{}, err
	}
	ids, count := c.listed(made)
	c.about.Count = &count
	line := fmt.Sprintf(what, elements(count), d.Name)
	if count > 0 && !c.in.All {
		line += ": " + ids
	}
	return said(append([]string{line + "."}, c.after(d, made)...)...), nil
}

// apply draws a change on what the drawing holds and saves it, whole or not at all.
func (c *call) apply(ctx context.Context, d drawings.Drawing, draw func(there []json.RawMessage) (drawinghelper.Change, error)) (drawinghelper.Change, error) {
	began := time.Now()
	for n := 0; n < redraws && time.Since(began) < redrawFor; n++ {
		content, err := c.Drawings.Open(ctx, d.ID)
		if err != nil {
			return drawinghelper.Change{}, err
		}
		// With the deleted ones: an element that gets the id of one has to be newer than it.
		made, err := draw(slices.Concat(content.Elements, content.DeletedElements))
		if err != nil {
			return drawinghelper.Change{}, err
		}
		applied, err := c.Drawings.Apply(ctx, d.ID, c.by(), drawings.Change{Elements: made.Changed, From: &content})
		if err != nil {
			return drawinghelper.Change{}, err
		}
		if len(applied.Outdated) == 0 {
			c.changedAt(ctx, d, applied.Revision)
			return made, nil
		}
	}
	return drawinghelper.Change{}, refusal("Nothing was changed: someone is changing the same elements at this moment. Try again shortly.")
}

// changedAt remembers up to where the Agent knows the drawing: what others change after that is marked when it reads it.
func (c *call) changedAt(ctx context.Context, d drawings.Drawing, revision int64) {
	if err := c.Store.SetDrawingSeen(context.WithoutCancel(ctx), d.ID, c.agent.ID, revision); err != nil && c.Log != nil {
		c.Log.Warn("could not remember when an Agent changed a drawing", "drawingId", d.ID, "agentId", c.agent.ID, "err", err)
	}
}

// after says how the drawing is after a change, and how to show it.
func (c *call) after(d drawings.Drawing, made drawinghelper.Change) []string {
	var where string
	switch {
	case made.Bounds != nil:
		where = "All of it is now at " + place(*made.Bounds) + "."
	case len(made.IDs) > 0:
		where = "It is empty now."
	}
	return []string{where, missing(made.Missing), "To show it in your reply, on a line of its own: " + shown(d)}
}

// shown is the line that shows a drawing in a reply.
func shown(d drawings.Drawing) string {
	name := strings.NewReplacer(`\`, `\\`, "[", `\[`, "]", `\]`).Replace(d.Name)
	return "![" + name + "](/drawings/" + d.ID.String() + ")"
}

func missing(characters []string) string {
	if len(characters) == 0 {
		return ""
	}
	return "No font here has these characters, each is drawn as an empty box: " + strings.Join(characters, " ")
}

func place(b drawinghelper.Bounds) string {
	return fmt.Sprintf("x %v, y %v, width %v, height %v", b.X, b.Y, b.Width, b.Height)
}

func elements(n int) string {
	if n == 1 {
		return "1 element"
	}
	return fmt.Sprintf("%d elements", n)
}

// maxListed is how many bytes of ids are said.
const maxListed = 4 << 10

// listed says which elements a change was about and counts them; a label is one with its shape. An id the Agent did not
// give itself is said with the text in the element, so it can tell which is which.
func (c *call) listed(made drawinghelper.Change) (string, int) {
	given := map[string]bool{}
	for _, id := range c.in.IDs {
		given[id] = true
	}
	for _, raw := range slices.Concat(c.in.Elements, c.in.Updates) {
		given[labelled(raw).ID] = true
	}
	return list(made.Changed, made.IDs, func(id string) bool { return !given[id] })
}

// labelledElement is what is needed of an element to say which one it is.
type labelledElement struct {
	ID           string `json:"id"`
	Type         string `json:"type"`
	ContainerID  string `json:"containerId"`
	Text         string `json:"text"`
	OriginalText string `json:"originalText"`
	Name         string `json:"name"` // of a frame
}

func labelled(raw json.RawMessage) labelledElement {
	var e labelledElement
	_ = json.Unmarshal(raw, &e) // the elements were read before
	return e
}

// list names those of the elements with these ids, without the labels of others among them, and counts them. withText
// says of which the text is said too.
func list(all []json.RawMessage, ids []string, withText func(id string) bool) (string, int) {
	about, text := map[string]bool{}, map[string]string{}
	for _, id := range ids {
		about[id] = true
	}
	label := map[string]bool{}
	for _, raw := range all {
		e := labelled(raw)
		words := e.OriginalText
		if words == "" {
			words = e.Text
		}
		switch {
		case e.Type == "text" && e.ContainerID != "":
			text[e.ContainerID] = words
			label[e.ID] = about[e.ContainerID]
			if !label[e.ID] {
				text[e.ID] = words
			}
		case e.Type == "text":
			text[e.ID] = words
		case e.Name != "":
			text[e.ID] = e.Name
		}
	}
	var out strings.Builder
	count, more := 0, 0
	for _, id := range ids {
		if label[id] {
			continue
		}
		count++
		item := id
		if words := text[id]; words != "" && withText(id) {
			item += " \"" + short(words) + "\""
		}
		if out.Len()+len(item) > maxListed {
			more++
			continue
		}
		if out.Len() > 0 {
			out.WriteString(", ")
		}
		out.WriteString(item)
	}
	if more > 0 {
		fmt.Fprintf(&out, " and %d more", more)
	}
	return out.String(), count
}

// short is a text on one line, cut when it is long.
func short(text string) string {
	words := []rune(strings.Join(strings.Fields(text), " "))
	if len(words) > 40 {
		return string(words[:39]) + "…"
	}
	return string(words)
}
