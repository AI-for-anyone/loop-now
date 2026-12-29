package drawinghelper

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"image/png"
	"io/fs"
	"os"
	"os/exec"
	"slices"
	"strings"
	"testing"
	"time"

	"loop-now/internal/procgroup"
)

// newReal prepares the real program when LOOP_NOW_DRAWING_HELPER has its built entry file (npm run build in
// drawing-helper/, with --with-fonts unless LOOP_NOW_WEB_DIR has a console with the fonts), and skips otherwise.
func newReal(t *testing.T) *Helper {
	t.Helper()
	entry := os.Getenv("LOOP_NOW_DRAWING_HELPER")
	if entry == "" {
		t.Skip("LOOP_NOW_DRAWING_HELPER is not set")
	}
	node, err := exec.LookPath("node")
	if err != nil {
		t.Skip("node not found")
	}
	var console fs.FS
	if dir := os.Getenv("LOOP_NOW_WEB_DIR"); dir != "" {
		console = os.DirFS(dir)
	}
	h := New(Options{Command: Command(node, entry), Dir: t.TempDir(), Console: console})
	t.Cleanup(func() { _ = h.Stop(context.Background()) })
	return h
}

func raw(elements ...string) []json.RawMessage {
	var out []json.RawMessage
	for _, e := range elements {
		out = append(out, json.RawMessage(e))
	}
	return out
}

// with is the drawing after a change: the changed elements take the place of the old ones, the new ones come last.
func with(t *testing.T, drawing []json.RawMessage, c Change) []json.RawMessage {
	t.Helper()
	id := func(e json.RawMessage) string {
		var x struct{ ID string }
		if err := json.Unmarshal(e, &x); err != nil || x.ID == "" {
			t.Fatalf("an element without an id: %s", e)
		}
		return x.ID
	}
	out := slices.Clone(drawing)
	for _, e := range c.Changed {
		if i := slices.IndexFunc(out, func(o json.RawMessage) bool { return id(o) == id(e) }); i >= 0 {
			out[i] = e
		} else {
			out = append(out, e)
		}
	}
	return out
}

// What Go sends is what the program understands, and the other way round: every request once.
func TestRealHelperEveryRequest(t *testing.T) {
	h := newReal(t)
	ctx := context.Background()
	c, err := h.Add(ctx, nil, raw(
		`{"type":"rectangle","id":"a","x":0,"y":0,"label":"Start"}`,
		`{"type":"ellipse","id":"b","x":400,"y":0,"label":"End"}`,
		`{"type":"arrow","id":"ab","start":"a","end":"b"}`), "")
	if err != nil {
		t.Fatal(err)
	}
	drawing := with(t, nil, c)
	if !slices.Equal(c.IDs, []string{"a", "b", "ab"}) || len(drawing) != 5 || c.Bounds == nil {
		t.Fatalf("added %v: %d elements, want these 3 and 2 texts", c.IDs, len(drawing))
	}
	y := 500.0
	if c, err = h.Mermaid(ctx, drawing, "flowchart LR\n  x[One] --> y[Two]", nil, &y); err != nil {
		t.Fatal(err)
	}
	drawing = with(t, drawing, c)
	if len(c.IDs) == 0 || c.Bounds.Height < 500 {
		t.Fatalf("the diagram is not below: %v in %+v", c.IDs, c.Bounds)
	}
	if c, err = h.Update(ctx, drawing, raw(`{"id":"a","label":"Begin"}`)); err != nil {
		t.Fatal(err)
	}
	drawing = with(t, drawing, c)
	if c, err = h.Remove(ctx, drawing, []string{"b"}, false); err != nil {
		t.Fatal(err)
	}
	drawing = with(t, drawing, c)
	d, err := h.Describe(ctx, drawing, nil, []string{"a"})
	if err != nil {
		t.Fatal(err)
	}
	text, _ := json.Marshal(d.Elements)
	if !strings.Contains(string(text), "Begin") || strings.Contains(string(text), `"End"`) || !strings.Contains(string(text), `"changed":true`) || d.Bounds == nil {
		t.Fatalf("described as %s in %v", text, d.Bounds)
	}
	p, err := h.Picture(ctx, drawing, nil, nil, PictureOptions{PNG: true, MaxSize: 800})
	if err != nil {
		t.Fatal(err)
	}
	img, err := png.Decode(bytes.NewReader(p.Data))
	if err != nil || float64(img.Bounds().Dx()) != p.Width || float64(img.Bounds().Dy()) != p.Height || p.Width > 800 {
		t.Fatalf("a PNG of %v × %v: %v", p.Width, p.Height, err)
	}
	p, err = h.Picture(ctx, drawing, nil, nil, PictureOptions{Dark: true})
	if err != nil || !bytes.HasPrefix(p.Data, []byte("<svg")) {
		t.Fatalf("an SVG: %.40s %v", p.Data, err)
	}
	var refused *Refusal
	if _, err := h.Update(ctx, drawing, raw(`{"id":"nobody","x":1}`)); !errors.As(err, &refused) || !strings.Contains(refused.Msg, "nobody") {
		t.Fatalf("an id that is not there: %v", err)
	}
}

// The program killed in the middle of a large drawing starts again and the request is answered.
func TestRealHelperKilledInTheMiddle(t *testing.T) {
	h := newReal(t)
	ctx := context.Background()
	if _, err := h.Describe(ctx, nil, nil, nil); err != nil {
		t.Fatal(err)
	}
	pid := h.process.cmd.Process.Pid
	var many []string
	for i := range 2000 {
		n, _ := json.Marshal(i * 10)
		many = append(many, `{"type":"rectangle","x":`+string(n)+`,"y":0,"label":"box"}`)
	}
	type outcome struct {
		c   Change
		err error
	}
	done := make(chan outcome, 1)
	go func() {
		c, err := h.Add(ctx, nil, raw(many...), "")
		done <- outcome{c, err}
	}()
	time.Sleep(30 * time.Millisecond)
	if err := procgroup.Kill(pid); err != nil {
		t.Fatal(err)
	}
	if o := <-done; o.err != nil || len(o.c.IDs) != 2000 {
		t.Fatalf("after it was killed: %d elements, %v", len(o.c.IDs), o.err)
	}
	if h.process.cmd.Process.Pid == pid {
		t.Fatal("the same process answered")
	}
}
