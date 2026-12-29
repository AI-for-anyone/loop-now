package drawings

import (
	"fmt"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"

	"loop-now/internal/server/coord"
)

// drawingNow returns the lists of Agents the drawing's stream had, each as the names in it.
func (e *env) drawingNow(id uuid.UUID) []string {
	e.t.Helper()
	var out []string
	for _, ev := range e.events(coord.DrawingStream(id.String())) {
		if ev.Type != EventAgentsDrawing {
			continue
		}
		var names []string
		for _, a := range data[AgentsDrawing](e.t, ev).Agents {
			names = append(names, *a.AgentName)
		}
		out = append(out, "["+strings.Join(names, " ")+"]")
	}
	return out
}

func TestTheWindowsHearWhichAgentsDraw(t *testing.T) {
	e := newEnv(t)
	e.s.drawingFor = 300 * time.Millisecond
	painter, helper := Agent(uuid.New(), "painter"), Agent(uuid.New(), "helper")
	d := e.create(Input{Name: "Plan"})
	want := func(what, lists string) {
		t.Helper()
		if got := strings.Join(e.drawingNow(d.ID), " "); got != lists {
			t.Errorf("%s: %s, want %s", what, got, lists)
		}
	}
	e.apply(d.ID, Person(), `{"id":"a","type":"rectangle","version":1}`)
	want("a person draws", "")
	e.apply(d.ID, painter, `{"id":"b","type":"rectangle","version":1}`)
	e.apply(d.ID, painter, `{"id":"b","type":"rectangle","version":2}`)
	e.apply(d.ID, helper, `{"id":"c","type":"rectangle","version":1}`)
	want("two Agents draw", "[painter] [painter helper]")
	if now := e.s.AgentsDrawing(d.ID); len(now) != 2 || *now[0].AgentName != "painter" {
		t.Errorf("now: %+v", now)
	}

	// One goes on, the other rests; then both do.
	for version := 3; version < 7; version++ {
		time.Sleep(100 * time.Millisecond)
		e.apply(d.ID, painter, fmt.Sprintf(`{"id":"b","type":"rectangle","version":%d}`, version))
	}
	deadline := time.Now().Add(5 * time.Second)
	for len(e.s.AgentsDrawing(d.ID)) > 0 && time.Now().Before(deadline) {
		time.Sleep(20 * time.Millisecond)
	}
	want("nobody draws any more", "[painter] [painter helper] [painter] []")
	e.apply(d.ID, helper, `{"id":"c","type":"rectangle","version":2}`)
	want("one begins again", "[painter] [painter helper] [painter] [] [helper]")

	// What changes nothing is no drawing, and one that an Agent makes is.
	quiet := e.create(Input{Name: "Quiet"})
	e.apply(quiet.ID, painter)
	if now := e.s.AgentsDrawing(quiet.ID); len(now) != 0 {
		t.Errorf("draws without a change: %+v", now)
	}
	made, err := e.s.Create(ctx, e.project, painter, Input{Name: "Made"})
	if err != nil {
		t.Fatal(err)
	}
	if now := e.s.AgentsDrawing(made.ID); len(now) != 1 {
		t.Errorf("one that was just made: %+v", now)
	}
}

// A change made from what the drawing held a moment ago is taken whole or not at all.
func TestAChangeFromWhatWasThere(t *testing.T) {
	e := newEnv(t)
	d := e.create(Input{Name: "Plan"})
	e.apply(d.ID, Person(), `{"id":"a","type":"rectangle","version":1,"versionNonce":5}`, `{"id":"b","type":"rectangle","version":1}`)
	seen := e.open(d.ID)
	mine := change(`{"id":"a","type":"rectangle","version":2,"versionNonce":1}`, `{"id":"new","type":"rectangle","version":1}`)
	mine.From = &seen

	// The same version, and the lower versionNonce would win: the person's change would be lost.
	e.apply(d.ID, Person(), `{"id":"a","type":"rectangle","version":2,"versionNonce":9}`)
	out, err := e.s.Apply(ctx, d.ID, Agent(uuid.New(), "painter"), mine)
	if err != nil || strings.Join(out.Outdated, " ") != "a" {
		t.Fatalf("applied: %+v %v", out, err)
	}
	if got := e.open(d.ID).states(); got != "a:2 b:1" {
		t.Errorf("holds %s", got)
	}

	// What others changed elsewhere does not matter.
	seen = e.open(d.ID)
	mine = change(`{"id":"a","type":"rectangle","version":3}`, `{"id":"new","type":"rectangle","version":1}`)
	mine.From = &seen
	e.apply(d.ID, Person(), `{"id":"b","type":"rectangle","version":2}`)
	if out, err = e.s.Apply(ctx, d.ID, Agent(uuid.New(), "painter"), mine); err != nil || len(out.Outdated) > 0 {
		t.Fatalf("applied: %+v %v", out, err)
	}
	if got := e.open(d.ID).states(); got != "a:3 b:2 new:1" {
		t.Errorf("holds %s", got)
	}

	// Somebody added an element of the same id meanwhile.
	seen = e.open(d.ID)
	mine = change(`{"id":"late","type":"rectangle","version":5}`)
	mine.From = &seen
	e.apply(d.ID, Person(), `{"id":"late","type":"ellipse","version":1}`)
	if out, err = e.s.Apply(ctx, d.ID, Agent(uuid.New(), "painter"), mine); err != nil || len(out.Outdated) != 1 {
		t.Fatalf("applied: %+v %v", out, err)
	}
}
