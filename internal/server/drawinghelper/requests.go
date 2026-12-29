package drawinghelper

import (
	"context"
	"encoding/json"
)

// Bounds are where a drawing is, in its own pixels.
type Bounds struct {
	X      float64 `json:"x"`
	Y      float64 `json:"y"`
	Width  float64 `json:"width"`
	Height float64 `json:"height"`
}

// Change is what a change of a drawing made of it.
type Change struct {
	// Changed are the elements to save, whole, deleted ones among them (isDeleted).
	Changed []json.RawMessage `json:"changed"`
	// IDs are those the change was about: the added ones in the order given, or the deleted ones with their labels.
	IDs []string `json:"ids"`
	// Bounds are those of the whole drawing, nil when it is empty.
	Bounds *Bounds `json:"bounds"`
	// Missing are the characters no font here has. They are drawn as an empty box, by the editor too unless the person's
	// computer has a font for them.
	Missing []string `json:"missing"`
}

// Description is what is in a drawing, for an Agent.
type Description struct {
	Elements []json.RawMessage `json:"elements"`
	Bounds   *Bounds           `json:"bounds"`
}

// Picture is a picture of a drawing: an SVG that needs no fonts and nothing from elsewhere, or a PNG.
type Picture struct {
	Data          []byte
	Width, Height float64
	Missing       []string // as in Change
}

// PictureOptions say what the picture is like.
type PictureOptions struct {
	PNG         bool     // an SVG otherwise
	IDs         []string // only these elements, with what is in them; all when empty
	Dark        bool     // as in the editor's dark theme
	Transparent bool     // without the drawing's background
	// Of a PNG: its size against the drawing's (1 when zero), and what its longer side has at most (no limit when zero;
	// the program has one of its own, 8192).
	Scale   float64
	MaxSize int
}

type change struct {
	Elements []json.RawMessage `json:"elements"`
	Add      []json.RawMessage `json:"add,omitempty"`
	Layer    string            `json:"layer,omitempty"`
	Mermaid  string            `json:"mermaid,omitempty"`
	X        *float64          `json:"x,omitempty"`
	Y        *float64          `json:"y,omitempty"`
	Updates  []json.RawMessage `json:"updates,omitempty"`
	IDs      []string          `json:"ids,omitempty"`
	All      bool              `json:"all,omitempty"`
}

func (h *Helper) change(ctx context.Context, do string, c change) (Change, error) {
	c.Elements = list(c.Elements)
	var out Change
	err := h.ask(ctx, do, c, &out)
	return out, err
}

// list is the same list, but never null: the program takes none for a mistake.
func list(elements []json.RawMessage) []json.RawMessage {
	if elements == nil {
		return []json.RawMessage{}
	}
	return elements
}

// Add adds elements as add_elements describes them (internal/drawingtools), above what is there, or below it with layer
// "bottom".
func (h *Helper) Add(ctx context.Context, elements, add []json.RawMessage, layer string) (Change, error) {
	return h.change(ctx, "add", change{Elements: elements, Add: add, Layer: layer})
}

// Mermaid adds a Mermaid diagram as elements, at the right of what is there unless x or y say otherwise.
func (h *Helper) Mermaid(ctx context.Context, elements []json.RawMessage, source string, x, y *float64) (Change, error) {
	return h.change(ctx, "mermaid", change{Elements: elements, Mermaid: source, X: x, Y: y})
}

// Update changes elements as update_elements describes it.
func (h *Helper) Update(ctx context.Context, elements, updates []json.RawMessage) (Change, error) {
	return h.change(ctx, "update", change{Elements: elements, Updates: updates})
}

// Remove deletes elements with their labels, or all of them.
func (h *Helper) Remove(ctx context.Context, elements []json.RawMessage, ids []string, all bool) (Change, error) {
	return h.change(ctx, "remove", change{Elements: elements, IDs: ids, All: all})
}

// Describe says what is in a drawing: all of it, or these ids. The marked elements get "changed": true, a shape also for
// its label.
func (h *Helper) Describe(ctx context.Context, elements []json.RawMessage, ids, marked []string) (Description, error) {
	var out Description
	err := h.ask(ctx, "describe", struct {
		Elements []json.RawMessage `json:"elements"`
		IDs      []string          `json:"ids,omitempty"`
		Marked   []string          `json:"marked,omitempty"`
	}{list(elements), ids, marked}, &out)
	return out, err
}

// Picture makes a picture of a drawing. appState are its settings (its background), files the pictures in it by their
// ids, as the editor saves both.
func (h *Helper) Picture(ctx context.Context, elements []json.RawMessage, appState, files map[string]json.RawMessage, o PictureOptions) (Picture, error) {
	format := "svg"
	if o.PNG {
		format = "png"
	}
	var out struct {
		Data    json.RawMessage `json:"data"`
		Width   float64         `json:"width"`
		Height  float64         `json:"height"`
		Missing []string        `json:"missing"`
	}
	err := h.ask(ctx, "picture", struct {
		Elements    []json.RawMessage          `json:"elements"`
		AppState    map[string]json.RawMessage `json:"appState,omitempty"`
		Files       map[string]json.RawMessage `json:"files,omitempty"`
		Format      string                     `json:"format"`
		IDs         []string                   `json:"ids,omitempty"`
		Dark        bool                       `json:"dark,omitempty"`
		Transparent bool                       `json:"transparent,omitempty"`
		Scale       float64                    `json:"scale,omitempty"`
		MaxSize     int                        `json:"maxSize,omitempty"`
	}{list(elements), appState, files, format, o.IDs, o.Dark, o.Transparent, o.Scale, o.MaxSize}, &out)
	if err != nil {
		return Picture{}, err
	}
	p := Picture{Width: out.Width, Height: out.Height, Missing: out.Missing}
	if o.PNG {
		err = json.Unmarshal(out.Data, &p.Data) // base64
		return p, err
	}
	var svg string
	err = json.Unmarshal(out.Data, &svg)
	p.Data = []byte(svg)
	return p, err
}
