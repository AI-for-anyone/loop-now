package drawingactions

import (
	"context"
	"encoding/json"
	"fmt"
	"maps"
	"slices"
	"strings"

	"loop-now/internal/server/apitypes"
	"loop-now/internal/server/drawings"
)

const (
	// maxDrawings is how many drawings list_drawings names, maxDescribed how many bytes of elements get_drawing gives.
	// More would only crowd out what the model has to think about; the CLIs cut a longer answer anywhere.
	maxDrawings  = 200
	maxDescribed = 64 << 10
)

// list is list_drawings.
func (c *call) list(ctx context.Context) (apitypes.DrawingActionResult, error) {
	all, err := c.Drawings.List(ctx, &c.project)
	if err != nil {
		return apitypes.DrawingActionResult{}, err
	}
	if len(all) == 0 {
		return said("This project has no drawings yet."), nil
	}
	open, err := c.Store.ShownDrawing(ctx, c.agent.ID, c.who.Instance)
	if err != nil {
		return apitypes.DrawingActionResult{}, err
	}
	lines := []string{"The project's drawings, last changed first:"}
	for i, d := range all {
		isOpen := open != nil && d.ID == *open
		if i >= maxDrawings && !isOpen {
			continue
		}
		line := fmt.Sprintf("- \"%s\" (id %s): %s, changed %s by %s", d.Name, d.ID, elements(d.ElementCount), d.UpdatedAt.UTC().Format("2006-01-02 15:04 UTC"), c.whoIs(d.UpdatedBy))
		if !d.Readable {
			line += "; its file cannot be read as a drawing now"
		}
		if isOpen {
			line += "; the person has it open beside this conversation"
		}
		lines = append(lines, line)
	}
	if n := len(all) + 1 - len(lines); n > 0 {
		lines = append(lines, fmt.Sprintf("and %d older ones.", n))
	}
	return said(lines...), nil
}

// whoIs names who changed something, for the Agent of this call.
func (c *call) whoIs(a drawings.Actor) string {
	switch {
	case c.isMine(a):
		return "you"
	case a.Kind == drawings.ActorAgent && a.AgentName != nil:
		return "the Agent " + *a.AgentName
	case a.Kind == drawings.ActorFile:
		return "another program"
	case a.Kind == drawings.ActorPlatform:
		return "Loop Now"
	}
	return "the person"
}

func (c *call) isMine(a drawings.Actor) bool { return a.AgentID != nil && *a.AgentID == c.agent.ID }

// get is get_drawing: the elements, one on a line, with a mark on those that others changed since this Agent last changed
// the drawing. Of a drawing it never changed nothing is marked, and what Loop Now itself changes is no news.
func (c *call) get(ctx context.Context, d drawings.Drawing) (apitypes.DrawingActionResult, error) {
	content, err := c.Drawings.Open(ctx, d.ID)
	if err != nil {
		return apitypes.DrawingActionResult{}, err
	}
	since, err := c.Store.DrawingSeen(ctx, d.ID, c.agent.ID)
	if err != nil {
		return apitypes.DrawingActionResult{}, err
	}
	changed, by := []string{}, map[string]bool{}
	for id, change := range content.LastChanges {
		if since > 0 && change.Revision > since && !c.isMine(change.By) && change.By.Kind != drawings.ActorPlatform {
			changed = append(changed, id)
			by[c.whoIs(change.By)] = true
		}
	}
	slices.Sort(changed)
	described, err := c.Program.Describe(ctx, content.Elements, nil, changed)
	if err != nil {
		return apitypes.DrawingActionResult{}, err
	}
	head := fmt.Sprintf("\"%s\" (id %s) is empty.", d.Name, d.ID)
	if described.Bounds != nil && len(described.Elements) > 0 {
		head = fmt.Sprintf("\"%s\" (id %s): %s, back to front, at %s.", d.Name, d.ID, elements(len(described.Elements)), place(*described.Bounds))
	}
	text, marked, left := lines(described.Elements)
	lines := []string{head}
	if marked > 0 {
		lines = append(lines, fmt.Sprintf("Since you last changed it, %s changed what has \"changed\": %s.", people(by), elements(marked)))
	}
	if deleted, n := list(content.DeletedElements, gone(content.DeletedElements, changed), func(string) bool { return true }); n > 0 {
		lines = append(lines, fmt.Sprintf("Deleted since then: %s.", deleted))
	}
	if left > 0 {
		lines = append(lines, fmt.Sprintf("%s more are not listed: the drawing is too large. get_image shows all of it.", elements(left)))
	}
	return said(append(lines, text)...), nil
}

// gone returns the deleted elements among those that were changed, which are sorted.
func gone(deleted []json.RawMessage, changed []string) []string {
	var out []string
	for _, raw := range deleted {
		id := labelled(raw).ID
		if _, there := slices.BinarySearch(changed, id); there {
			out = append(out, id)
		}
	}
	return out
}

func people(by map[string]bool) string {
	return strings.Join(slices.Sorted(maps.Keys(by)), " and ")
}

// lines writes described elements, one on a line, at most maxDescribed of them: the marked ones first of all. left counts
// those that did not fit.
func lines(described []json.RawMessage) (text string, marked, left int) {
	take, size := make([]bool, len(described)), 0
	for _, wanted := range []bool{true, false} {
		for i, raw := range described {
			var e struct {
				Changed bool `json:"changed"`
			}
			_ = json.Unmarshal(raw, &e) // just written by the program
			if e.Changed != wanted {
				continue
			}
			if e.Changed {
				marked++
			}
			if size += len(raw) + 1; size <= maxDescribed {
				take[i] = true
			} else {
				left++
			}
		}
	}
	var out []string
	for i, raw := range described {
		if take[i] {
			out = append(out, string(raw))
		}
	}
	return strings.Join(out, "\n"), marked, left
}
