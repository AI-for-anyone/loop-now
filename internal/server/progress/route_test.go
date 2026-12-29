package progress

import (
	"math"
	"os"
	"os/exec"
	"testing"

	"loop-now/internal/server/drawinghelper"
)

// realHelper is the drawing program when LOOP_NOW_DRAWING_HELPER has its built entry file (npm run build in
// drawing-helper/, with --with-fonts).
func realHelper(t *testing.T) *drawinghelper.Helper {
	t.Helper()
	entry := os.Getenv("LOOP_NOW_DRAWING_HELPER")
	if entry == "" {
		t.Skip("LOOP_NOW_DRAWING_HELPER is not set")
	}
	node, err := exec.LookPath("node")
	if err != nil {
		t.Skip("node not found")
	}
	h := drawinghelper.New(drawinghelper.Options{Command: drawinghelper.Command(node, entry), Dir: t.TempDir()})
	t.Cleanup(func() { _ = h.Stop(ctx) })
	return h
}

// An arrow between two cards that go different ways ends at both of them again, and its words are on it.
func TestBendsWithTheHelper(t *testing.T) {
	h := realHelper(t)
	e := newEnv(t)
	e.s.Route = RouteWith(h)
	one := e.task("One")
	e.task("Two")
	e.task("Three")
	e.look()
	from, to := e.element("progress-task-1"), e.element("progress-task-3")
	binding := func(id string) values { return values{"elementId": id, "fixedPoint": []any{0.5, 0.5}, "mode": "orbit"} }
	x, top, bottom := from.number("x")+from.number("width"), from.number("y")+20, to.number("y")+20
	e.change("arrow", values{"type": "arrow", "x": x, "y": top, "width": 60, "height": bottom - top, "points": []any{[]any{0, 0}, []any{60, (bottom - top) / 2}, []any{0, bottom - top}},
		"startBinding": binding(from.id), "endBinding": binding(to.id), "endArrowhead": "arrow", "boundElements": []any{values{"id": "words", "type": "text"}}, "strokeWidth": 2, "roughness": 1, "angle": 0})
	e.change("words", values{"type": "text", "x": x + 30, "y": (top + bottom) / 2, "width": 50, "height": 25, "text": "first", "originalText": "first", "fontSize": 20, "fontFamily": 5, "lineHeight": 1.25, "textAlign": "center", "verticalAlign": "middle", "containerId": "arrow", "autoResize": true, "angle": 0})
	for _, id := range []string{from.id, to.id} {
		tied, _ := e.element(id).f["boundElements"].([]any)
		e.change(id, values{"boundElements": append(tied, values{"id": "arrow", "type": "arrow"})})
	}

	e.finish(one)
	e.look()
	from, to = e.element(from.id), e.element(to.id)
	if from.number("x") >= to.number("x") {
		t.Fatal("the finished card did not go to another column")
	}
	arrow, words := e.element("arrow"), e.element("words")
	points := arrow.points()
	near := func(what string, p [2]float64, card *element) {
		t.Helper()
		x, y := arrow.number("x")+p[0], arrow.number("y")+p[1]
		dx := max(card.number("x")-x, 0, x-card.number("x")-card.number("width"))
		dy := max(card.number("y")-y, 0, y-card.number("y")-card.number("height"))
		if away := math.Hypot(dx, dy); away > 20 {
			t.Errorf("the %s of the arrow is %.0f px away from its card", what, away)
		}
	}
	near("start", points[0], from)
	near("end", points[len(points)-1], to)
	// The editor puts the words of an arrow in the middle of it.
	middle := points[len(points)/2]
	dx := words.number("x") + words.number("width")/2 - arrow.number("x") - middle[0]
	dy := words.number("y") + words.number("height")/2 - arrow.number("y") - middle[1]
	if math.Hypot(dx, dy) > 5 {
		t.Errorf("the words are %.0f, %.0f away from the middle of their arrow", dx, dy)
	}
	revision := e.content().Revision
	e.look()
	if now := e.content().Revision; now != revision {
		t.Error("a second look changed the drawing again")
	}
}
