// Package drawingactionstest has a stand-in for the drawing program, for tests of what is around it.
package drawingactionstest

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"image"
	"image/png"
	"math/rand/v2"
	"slices"
	"strings"
	"time"

	"github.com/google/uuid"

	"loop-now/internal/server/drawinghelper"
)

type object = map[string]any

// Paper draws in the place of the drawing program: an element is as it was given, and gets a version. Nothing is laid
// out, measured or drawn.
type Paper struct {
	Meanwhile func() // what happens while it draws
	Fail      error
	Missing   []string

	Drawn []drawinghelper.PictureOptions // the pictures that were asked for
	Files map[string]json.RawMessage     // those in the last of them
}

// Read decodes elements.
func Read(list []json.RawMessage) []object {
	out := make([]object, len(list))
	for i, raw := range list {
		if err := json.Unmarshal(raw, &out[i]); err != nil {
			panic(err)
		}
	}
	return out
}

// touched is the next state of an element, as the editor makes it.
func touched(e object, version float64) object {
	e["version"], e["versionNonce"], e["updated"] = version+1, rand.Int32(), time.Now().UnixMilli()
	return e
}

// Number is a number of an element, 0 when it has none of that name.
func Number(e object, name string) float64 { n, _ := e[name].(float64); return n }

func (p *Paper) answer(changed []object, ids []string) (drawinghelper.Change, error) {
	if p.Meanwhile != nil {
		p.Meanwhile()
	}
	c := drawinghelper.Change{IDs: ids, Missing: p.Missing, Bounds: &drawinghelper.Bounds{X: -5, Y: 0, Width: 520.5, Height: 80}}
	for _, e := range changed {
		raw, _ := json.Marshal(e)
		c.Changed = append(c.Changed, raw)
	}
	return c, p.Fail
}

// Find returns the element with an id, nil when there is none.
func Find(elements []object, id string) object {
	for _, e := range elements {
		if e["id"] == id {
			return e
		}
	}
	return nil
}

func refuse(format string, a ...any) error {
	return &drawinghelper.Refusal{Msg: fmt.Sprintf(format, a...)}
}

func (p *Paper) Add(_ context.Context, elements, add []json.RawMessage, layer string) (drawinghelper.Change, error) {
	there := Read(elements)
	var made []object
	var ids []string
	for _, e := range Read(add) {
		if e["id"] == nil {
			e["id"] = uuid.NewString()
		}
		id, version := e["id"].(string), 0.0
		if old := Find(there, id); old != nil {
			if old["isDeleted"] != true {
				return drawinghelper.Change{}, refuse(`There is already an element with the id "%s".`, id)
			}
			version = Number(old, "version")
		}
		ids = append(ids, id)
		made = append(made, touched(e, version))
		if label, ok := e["label"]; ok {
			delete(e, "label")
			made = append(made, touched(object{"id": id + "-label", "type": "text", "text": label, "originalText": label, "containerId": id}, 0))
		}
		// An arrow changes what it is attached to.
		if start := Find(there, fmt.Sprint(e["start"])); start != nil {
			start["boundElements"] = append([]any{object{"id": id, "type": "arrow"}}, start["boundElements"])
			made = append(made, touched(start, Number(start, "version")))
		}
	}
	return p.answer(made, ids)
}

func (p *Paper) Mermaid(ctx context.Context, elements []json.RawMessage, source string, x, y *float64) (drawinghelper.Change, error) {
	if source == "pie" {
		return drawinghelper.Change{}, refuse("A Mermaid diagram of the kind pie cannot be drawn as shapes.")
	}
	var made []object
	var ids []string
	for i, word := range strings.Fields(source) {
		id := fmt.Sprintf("random%d", i)
		made = append(made, touched(object{"id": id, "type": "rectangle", "x": x, "y": y}, 0), touched(object{"id": id + "t", "type": "text", "text": word, "originalText": word, "containerId": id}, 0))
		ids = append(ids, id, id+"t")
	}
	return p.answer(made, ids)
}

func (p *Paper) Update(_ context.Context, elements, updates []json.RawMessage) (drawinghelper.Change, error) {
	there := Read(elements)
	var made []object
	var ids []string
	for _, u := range Read(updates) {
		e := Find(there, u["id"].(string))
		if e == nil || e["isDeleted"] == true {
			return drawinghelper.Change{}, refuse(`There is no element with the id "%s" in the drawing.`, u["id"])
		}
		for name, value := range u {
			e[name] = value
		}
		made, ids = append(made, touched(e, Number(e, "version"))), append(ids, u["id"].(string))
	}
	return p.answer(made, ids)
}

func (p *Paper) Remove(_ context.Context, elements []json.RawMessage, wanted []string, all bool) (drawinghelper.Change, error) {
	var made []object
	var ids []string
	for _, e := range Read(elements) {
		container, _ := e["containerId"].(string)
		if e["isDeleted"] != true && (all || slices.Contains(wanted, e["id"].(string)) || slices.Contains(wanted, container)) {
			e["isDeleted"] = true
			made, ids = append(made, touched(e, Number(e, "version"))), append(ids, e["id"].(string))
		}
	}
	c, err := p.answer(made, ids)
	if all {
		c.Bounds = nil
	}
	return c, err
}

func (p *Paper) Describe(_ context.Context, elements []json.RawMessage, ids, marked []string) (drawinghelper.Description, error) {
	d := drawinghelper.Description{Bounds: &drawinghelper.Bounds{Width: 10, Height: 10}}
	for _, e := range Read(elements) {
		said := object{"id": e["id"], "type": e["type"]}
		if slices.Contains(marked, e["id"].(string)) {
			said["changed"] = true
		}
		raw, _ := json.Marshal(said)
		d.Elements = append(d.Elements, raw)
	}
	return d, p.Fail
}

func (p *Paper) Picture(_ context.Context, elements []json.RawMessage, appState, files map[string]json.RawMessage, o drawinghelper.PictureOptions) (drawinghelper.Picture, error) {
	for _, id := range o.IDs {
		if Find(Read(elements), id) == nil {
			return drawinghelper.Picture{}, refuse(`There is no element with the id "%s" in the drawing.`, id)
		}
	}
	p.Drawn, p.Files = append(p.Drawn, o), files
	data := fmt.Appendf(nil, "<svg>%d dark %v</svg>", len(elements), o.Dark)
	if o.PNG {
		var b bytes.Buffer
		_ = png.Encode(&b, image.NewGray(image.Rect(0, 0, 3, 2)))
		data = b.Bytes()
	}
	return drawinghelper.Picture{Data: data, Width: 3, Height: 2, Missing: p.Missing}, p.Fail
}
