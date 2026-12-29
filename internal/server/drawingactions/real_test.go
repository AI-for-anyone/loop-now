package drawingactions_test

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"image/png"
	"io/fs"
	"os"
	"os/exec"
	"strings"
	"sync"
	"testing"

	"loop-now/internal/server/drawinghelper"
)

// The tools with the real drawing program, when LOOP_NOW_DRAWING_HELPER has its built entry file (as the tests of
// drawinghelper): what one makes the other takes.
func TestRealHelperBehindTheTools(t *testing.T) {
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
	e := newEnv(t)
	h := drawinghelper.New(drawinghelper.Options{Command: drawinghelper.Command(node, entry), Dir: t.TempDir(), Console: console})
	t.Cleanup(func() { _ = h.Stop(context.Background()) })
	e.s.Program = h

	has(t, e.does("create_drawing", `{"name":"Login","elements":[{"type":"rectangle","id":"form","x":0,"y":0,"label":"Sign in"},{"type":"ellipse","id":"db","x":400,"y":0,"label":"Users"},
		{"type":"arrow","id":"ask","start":"form","end":"db","label":"SQL"}]}`), "3 elements: form, db, ask.")
	d := e.list(e.project)[0]
	has(t, e.does("add_mermaid", `{"drawing":"Login","mermaid":"flowchart LR\n  x[One] --> y[Two]"}`), "Added 3 elements", `"One"`, `"Two"`)

	// The person writes on it with the editor: a text, and the label of a shape.
	content, elements := e.content(d.ID)
	for _, el := range elements {
		if el["containerId"] == "form" {
			el["text"], el["originalText"], el["version"], el["versionNonce"] = "Log in", "Log in", number(el, "version")+1, 7
			raw, _ := json.Marshal(el)
			e.person(d.ID, string(raw), `{"id":"note","type":"text","x":0,"y":200,"width":90,"height":25,"text":"faster?","originalText":"faster?","fontSize":20,"fontFamily":5,"version":1,"versionNonce":3}`)
		}
	}
	text := e.does("get_drawing", `{"drawing":"Login"}`)
	marked := 0
	for line := range strings.SplitSeq(text, "\n") {
		if strings.Contains(line, `"changed":true`) {
			marked++
			if !strings.Contains(line, `"label":"Log in"`) && !strings.Contains(line, `"text":"faster?"`) {
				t.Errorf("marked: %s", line)
			}
		}
	}
	if marked != 2 || !strings.Contains(text, `"start":"form"`) {
		t.Errorf("%d marked in\n%s", marked, text)
	}

	has(t, e.does("update_elements", `{"drawing":"Login","updates":[{"id":"form","x":-100,"backgroundColor":"#a5d8ff"}]}`), "Changed 1 element")
	after, elements := e.content(d.ID)
	if after.Revision != content.Revision+2 || number(find(elements, "form"), "x") != -100 || number(find(elements, "ask"), "x") >= 100 {
		t.Errorf("after moving the shape: %v and the arrow %v", find(elements, "form"), find(elements, "ask"))
	}
	out := e.as(e.agent, "get_image", `{"drawing":"Login"}`)
	if out.IsError || len(out.Content) != 2 {
		t.Fatalf("%+v", out)
	}
	data, _ := base64.StdEncoding.DecodeString(out.Content[1].Data)
	if img, err := png.Decode(bytes.NewReader(data)); err != nil || img.Bounds().Dx() < 800 || img.Bounds().Dx() > 1568 {
		t.Errorf("the picture: %v", err)
	}
	svg, revision, err := e.s.SVG(ctx, d.ID, true)
	if err != nil || revision != after.Revision || !bytes.HasPrefix(svg, []byte("<svg")) {
		t.Errorf("%.60s at %d: %v", svg, revision, err)
	}
	has(t, e.does("delete_elements", `{"drawing":"Login","ids":["form"]}`), "Deleted 1 element")

	// Several at once: every one of them is there.
	var all sync.WaitGroup
	for i := range 10 {
		all.Go(func() {
			e.does("add_elements", fmt.Sprintf(`{"drawing":"Login","elements":[{"type":"rectangle","id":"at-once-%d","x":%d,"y":500,"label":"%d"},{"type":"arrow","start":"db","end":"at-once-%d"}]}`, i, i*150, i, i))
		})
	}
	all.Wait()
	if _, elements = e.content(d.ID); len(find(elements, "db")["boundElements"].([]any)) != 12 { // its label, the first arrow and these ten
		t.Errorf("attached to it: %v", find(elements, "db")["boundElements"])
	}
}
