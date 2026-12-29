package progress

import (
	"encoding/json"
	"hash/fnv"
	"math"
	"math/rand/v2"
	"reflect"
	"strings"
	"time"

	"loop-now/internal/server/drawings"
)

// element is an element of the drawing as it is now.
type element struct {
	id      string
	f       values
	deleted bool
	who     drawings.Actor // who changed it last; without a kind when nobody knows
}

func (e *element) number(name string) float64 { v, _ := e.f[name].(float64); return v }
func (e *element) text(name string) string    { v, _ := e.f[name].(string); return v }
func (e *element) kind() string               { return e.text("type") }
func (e *element) is(state [2]float64) bool {
	return e.number("version") == state[0] && e.number("versionNonce") == state[1]
}

func (e *element) strings(name string) []string {
	list, _ := e.f[name].([]any)
	var out []string
	for _, v := range list {
		if s, ok := v.(string); ok {
			out = append(out, s)
		}
	}
	return out
}

// bound is the element an end of an arrow is tied to (name: startBinding or endBinding); empty for none.
func (e *element) bound(name string) string {
	b, _ := e.f[name].(map[string]any)
	id, _ := b["elementId"].(string)
	return id
}

func (e *element) points() [][2]float64 {
	list, _ := e.f["points"].([]any)
	var out [][2]float64
	for _, v := range list {
		if p, ok := v.([]any); ok && len(p) >= 2 {
			x, _ := p[0].(float64)
			y, _ := p[1].(float64)
			out = append(out, [2]float64{x, y})
		}
	}
	return out
}

// place is where the element is, turned as it is.
func (e *element) place() box {
	x, y, w, h := e.number("x"), e.number("y"), e.number("width"), e.number("height")
	b := box{x, y, x + w, y + h}
	if points := e.points(); len(points) > 0 {
		b = box{math.Inf(1), math.Inf(1), math.Inf(-1), math.Inf(-1)}
		for _, p := range points {
			b = b.with(box{x + p[0], y + p[1], x + p[0], y + p[1]})
		}
	}
	if angle := e.number("angle"); angle != 0 {
		cx, cy := (b.left+b.right)/2, (b.top+b.bottom)/2
		sin, cos := math.Abs(math.Sin(angle)), math.Abs(math.Cos(angle))
		w, h := (b.right-b.left)/2, (b.bottom-b.top)/2
		dx, dy := w*cos+h*sin, w*sin+h*cos
		b = box{cx - dx, cy - dy, cx + dx, cy + dy}
	}
	return b
}

// box is a place in the drawing.
type box struct{ left, top, right, bottom float64 }

func box4(x, y, w, h float64) box { return box{x, y, x + w, y + h} }

func (b box) with(o box) box {
	return box{min(b.left, o.left), min(b.top, o.top), max(b.right, o.right), max(b.bottom, o.bottom)}
}
func (b box) moved(dx, dy float64) box {
	return box{b.left + dx, b.top + dy, b.right + dx, b.bottom + dy}
}
func (b box) middle() (x, y float64) { return (b.left + b.right) / 2, (b.top + b.bottom) / 2 }

// near reports whether it is the same place, but for what rounding leaves.
func (b box) near(o box) bool {
	return max(math.Abs(b.left-o.left), math.Abs(b.top-o.top), math.Abs(b.right-o.right), math.Abs(b.bottom-o.bottom)) < 0.05
}

// gap is how far two boxes are apart, across or down, whichever is more; below 0 when one lies on the other.
func (b box) gap(o box) float64 {
	return max(b.left-o.right, o.left-b.right, b.top-o.bottom, o.top-b.bottom)
}

// page is the drawing as it is now, and what is to change in it.
type page struct {
	elements map[string]*element
	order    []string // back to front, the deleted ones last
	changed  map[string]bool
	changes  []string // in the order they were made
	now      time.Time
}

func readPage(c drawings.Content, now time.Time) (*page, error) {
	p := &page{elements: map[string]*element{}, changed: map[string]bool{}, now: now}
	for _, raw := range append(c.Elements[:len(c.Elements):len(c.Elements)], c.DeletedElements...) {
		var f values
		if err := json.Unmarshal(raw, &f); err != nil {
			return nil, err
		}
		e := &element{f: f}
		e.id = e.text("id")
		e.deleted, _ = f["isDeleted"].(bool)
		e.who = c.LastChanges[e.id].By
		p.elements[e.id] = e
		p.order = append(p.order, e.id)
	}
	return p, nil
}

// alive returns an element that is not deleted, or nil.
func (p *page) alive(id string) *element {
	if e := p.elements[id]; e != nil && !e.deleted {
		return e
	}
	return nil
}

// unit is the element that tells where another one is: the card for the words on it, the shape for its text.
func (p *page) unit(id string) string {
	if card := cardBox(id); p.alive(card) != nil {
		return card
	}
	if shape := p.elements[id].text("containerId"); p.alive(shape) != nil {
		return shape
	}
	return id
}

// set changes fields of an element, or makes it.
func (p *page) set(id string, fields values) {
	e := p.elements[id]
	if e == nil {
		h := fnv.New32a()
		_, _ = h.Write([]byte(id))
		e = &element{id: id, f: values{"id": id, "version": 0.0, "seed": float64(h.Sum32() >> 1)}}
		p.elements[id] = e
		p.order = append(p.order, id)
	}
	for name, v := range fields {
		e.f[name] = v
	}
	if !p.changed[id] {
		p.changed[id] = true
		p.changes = append(p.changes, id)
		// A state of its own: the editor's undo takes two with the same nonce for one.
		e.f["version"], e.f["versionNonce"] = e.number("version")+1, float64(rand.Int32())
	}
	e.f["updated"] = float64(p.now.UnixMilli())
	e.deleted, _ = e.f["isDeleted"].(bool)
}

func (p *page) move(e *element, dx, dy float64) {
	if dx != 0 || dy != 0 {
		p.set(e.id, values{"x": round(e.number("x") + dx), "y": round(e.number("y") + dy)})
	}
}

// take is what is to change, as elements to save.
func (p *page) take() []json.RawMessage {
	out := make([]json.RawMessage, len(p.changes))
	for i, id := range p.changes {
		out[i] = encode(p.elements[id].f)
	}
	return out
}

// all are the elements that are not deleted, back to front.
func (p *page) all() []json.RawMessage {
	var out []json.RawMessage
	for _, id := range p.order {
		if e := p.alive(id); e != nil {
			out = append(out, encode(e.f))
		}
	}
	return out
}

func encode(f values) json.RawMessage {
	var b strings.Builder
	enc := json.NewEncoder(&b)
	enc.SetEscapeHTML(false)
	if err := enc.Encode(f); err != nil {
		panic(err) // what was JSON, numbers and strings
	}
	return json.RawMessage(strings.TrimSpace(b.String()))
}

func round(v float64) float64 { return math.Round(v*100) / 100 }

// same compares two values of a field; numbers may differ by what rounding leaves.
func same(a, b any) bool {
	if x, ok := a.(float64); ok {
		y, ok := b.(float64)
		return ok && math.Abs(x-y) < 0.02
	}
	return reflect.DeepEqual(a, b)
}

// isOurs reports whether an id is one of the platform's elements.
func isOurs(id string) bool { return strings.HasPrefix(id, "progress-") }
