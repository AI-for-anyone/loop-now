package progress

import (
	"encoding/json"
	"fmt"
	"maps"
	"math"
	"math/rand/v2"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"

	"loop-now/internal/server/drawings"
)

// desk is a progress drawing without a server: the platform draws in it with look, and a person changes it.
type desk struct {
	t        testing.TB
	st       *state
	f        facts
	now      time.Time
	elements map[string]values
	by       map[string]string
	order    []string
	restored int64
	bent     []string // the arrows that had to be bent in the last look
}

func newDesk(t testing.TB) *desk {
	st, err := parseState(nil)
	if err != nil {
		t.Fatal(err)
	}
	return &desk{t: t, st: st, f: facts{Project: "notes-app"}, now: time.Date(2026, 12, 29, 11, 57, 0, 0, time.Local), elements: map[string]values{}, by: map[string]string{}}
}

func (d *desk) content() drawings.Content {
	c := drawings.Content{LastChanges: map[string]drawings.ElementChange{}, Restored: d.restored}
	for _, id := range d.order {
		raw := encode(d.elements[id])
		if gone, _ := d.elements[id]["isDeleted"].(bool); gone {
			c.DeletedElements = append(c.DeletedElements, raw)
		} else {
			c.Elements = append(c.Elements, raw)
		}
		c.LastChanges[id] = drawings.ElementChange{By: drawings.Actor{Kind: d.by[id]}}
	}
	return c
}

func (d *desk) put(raw json.RawMessage, by string) {
	d.t.Helper()
	var f values
	if err := json.Unmarshal(raw, &f); err != nil {
		d.t.Fatal(err)
	}
	id := f["id"].(string)
	if d.elements[id] == nil {
		d.order = append(d.order, id)
	}
	d.elements[id] = f
	if d.by[id] == "" || by != drawings.ActorPlatform { // as the store does it
		d.by[id] = by
	}
}

// draws lets the platform look at the drawing and returns what it would save; look saves it.
func (d *desk) draws() (*page, bool) {
	d.t.Helper()
	d.st.hear(d.f)
	p, err := readPage(d.content(), d.now)
	if err != nil {
		d.t.Fatal(err)
	}
	r := d.st.draw(d.f, p, d.restored > d.st.Revision)
	d.bent = r.bent
	return p, r.left
}

func (d *desk) look() []string {
	d.t.Helper()
	p, left := d.draws()
	if left {
		d.t.Fatal("the platform has left the drawing alone")
	}
	for _, raw := range p.take() {
		d.put(raw, drawings.ActorPlatform)
	}
	d.st = d.st.clone() // it is saved and read again
	d.st.Revision++
	d.now = d.now.Add(time.Minute)
	return p.changes
}

func (d *desk) quiet(what string) {
	d.t.Helper()
	if changed := d.look(); len(changed) > 0 {
		d.t.Errorf("%s: the platform changed %v", what, changed)
	}
}

// change is what the editor does when a person changes an element.
func (d *desk) change(id string, fields values) {
	d.t.Helper()
	f := maps.Clone(d.elements[id])
	if f == nil {
		d.t.Fatalf("there is no %s; there are %v", id, d.order)
	}
	maps.Copy(f, fields)
	f["version"], f["versionNonce"] = f["version"].(float64)+1, float64(rand.Int32())
	d.put(encode(f), drawings.ActorPerson)
}

func (d *desk) delete(ids ...string) {
	d.t.Helper()
	for _, id := range ids {
		d.change(id, values{"isDeleted": true})
	}
}

// drag moves a card as a person does: all of it.
func (d *desk) drag(key string, dx, dy float64) {
	d.t.Helper()
	for _, id := range []string{"progress-" + key, "progress-words-" + key, "progress-step-" + key} {
		if f := d.elements[id]; f != nil && f["isDeleted"] != true {
			d.change(id, values{"x": f["x"].(float64) + dx, "y": f["y"].(float64) + dy})
		}
	}
}

// draw adds something of a person's.
func (d *desk) draw(id, kind string, b box, more values) {
	d.t.Helper()
	f := values{"id": id, "type": kind, "x": b.left, "y": b.top, "width": b.right - b.left, "height": b.bottom - b.top, "version": 1.0, "versionNonce": 7.0, "isDeleted": false, "groupIds": []any{}}
	if kind == "text" {
		f["text"], f["originalText"] = id, id
	}
	maps.Copy(f, more)
	d.put(encode(f), drawings.ActorPerson)
}

func (d *desk) arrow(id, from, to string, points ...[2]float64) {
	d.t.Helper()
	list, start, end := []any{}, any(nil), any(nil)
	for _, p := range points {
		list = append(list, []any{p[0] - points[0][0], p[1] - points[0][1]})
	}
	if from != "" {
		start = map[string]any{"elementId": from, "focus": 0.0, "gap": 1.0}
	}
	if to != "" {
		end = map[string]any{"elementId": to, "focus": 0.0, "gap": 1.0}
	}
	d.draw(id, "arrow", box{points[0][0], points[0][1], points[0][0], points[0][1]}, values{"points": list, "startBinding": start, "endBinding": end})
	for _, shape := range []string{from, to} {
		if shape == "" {
			continue
		}
		tied, _ := d.elements[shape]["boundElements"].([]any)
		d.change(shape, values{"boundElements": append(slices.Clone(tied), map[string]any{"id": id, "type": "arrow"})})
	}
}

func (d *desk) at(id string) box {
	d.t.Helper()
	if d.elements[id] == nil || d.elements[id]["isDeleted"] == true {
		d.t.Fatalf("%s is not in the drawing", id)
	}
	return (&element{id: id, f: d.elements[id]}).place()
}

func (d *desk) there(id string) bool {
	return d.elements[id] != nil && d.elements[id]["isDeleted"] != true
}

func (d *desk) says(id string) string {
	if !d.there(id) {
		return ""
	}
	s, _ := d.elements[id]["text"].(string)
	return s
}

func (d *desk) wantAt(id string, x, y float64) {
	d.t.Helper()
	if b := d.at(id); math.Abs(b.left-x) > 0.05 || math.Abs(b.top-y) > 0.05 {
		d.t.Errorf("%s is at %.1f, %.1f, want %.1f, %.1f", id, b.left, b.top, x, y)
	}
}

func (d *desk) wantSays(id, want string) {
	d.t.Helper()
	if got := d.says(id); got != want {
		d.t.Errorf("%s says %q, want %q", id, got, want)
	}
}

func (d *desk) want(id, field string, want any) {
	d.t.Helper()
	if got := d.elements[id][field]; !same(got, want) {
		d.t.Errorf("%s of %s is %v, want %v", field, id, got, want)
	}
}

// task adds a task under way, at the first of three steps.
func (d *desk) task(number int64, title string) *task {
	d.f.Tasks = append(d.f.Tasks, task{ID: uuid.MustParse(fmt.Sprintf("00000000-0000-7000-8000-%012d", number)), Number: number, Title: title, State: stateDoing, Steps: 3, At: []string{"Build"},
		Created: time.Date(2026, 12, 1, 0, 0, 0, 0, time.UTC).Add(time.Duration(number) * time.Minute)})
	return d.on(number)
}

func (d *desk) on(number int64) *task {
	i := slices.IndexFunc(d.f.Tasks, func(t task) bool { return t.Number == number })
	if i < 0 {
		d.t.Fatalf("no task #%d", number)
	}
	return &d.f.Tasks[i]
}

func (d *desk) finish(number int64) {
	t := d.on(number)
	t.State, t.Done, t.At, t.Ended = stateDone, t.Steps, nil, d.now
}

func rectOf(number int64) string { return "progress-" + taskKey(number) }

// cards are the cards that are in the drawing, by the ids of their boxes.
func (d *desk) cards() []string {
	var out []string
	for _, id := range d.order {
		if d.there(id) && (strings.HasPrefix(id, "progress-task-") || strings.HasPrefix(id, "progress-plan-")) {
			out = append(out, id)
		}
	}
	return out
}
