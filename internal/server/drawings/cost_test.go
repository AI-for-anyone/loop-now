package drawings

import (
	"encoding/base64"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// manyDrawings makes 200 drawings of 50 elements in 20 projects, all of them known already.
func manyDrawings(tb testing.TB) *env {
	e := newEnv(tb)
	for p := range 20 {
		id := e.project
		if p > 0 {
			project, err := e.st.CreateProject(ctx, e.orgID, fmt.Sprintf("Project %d", p))
			if err != nil {
				tb.Fatal(err)
			}
			id = project.ID
		}
		dir := e.s.folderPath(id)
		if err := os.MkdirAll(dir, 0o755); err != nil {
			tb.Fatal(err)
		}
		for i := range 10 {
			if err := os.WriteFile(filepath.Join(dir, fmt.Sprintf("Drawing %d.excalidraw", i)), manyElements(50), 0o644); err != nil {
				tb.Fatal(err)
			}
		}
	}
	if list, err := e.s.List(ctx, nil); err != nil || len(list) != 200 {
		tb.Fatal(len(list), err)
	}
	for _, p := range e.s.projects {
		p.unsettled = false // the files were not written just now
	}
	return e
}

// Drawings nobody has open are not in memory and nothing of theirs is read: the watching sees only the folders' times.
func TestNobodyHasThemOpen(t *testing.T) {
	t.Parallel()
	e := manyDrawings(t)
	e.s.mu.Lock()
	entries := len(e.s.entries)
	e.s.mu.Unlock()
	if entries != 0 {
		t.Errorf("%d of them are in memory", entries)
	}
	release := e.s.WatchList()
	defer release()
	for id := range e.s.projects {
		dir := e.s.folderPath(id)
		if err := os.Chmod(dir, 0o300); err != nil { // its time can be seen, what is in it cannot
			t.Fatal(err)
		}
		defer os.Chmod(dir, 0o755)
	}
	e.s.watchOnce(ctx, true)
	for _, p := range e.s.projects {
		if p.problem != "" {
			t.Fatalf("a folder was looked through: %s", p.problem)
		}
	}
}

// One look of the watching, every two seconds while a console is open.
func BenchmarkLookAt200DrawingsNobodyHasOpen(b *testing.B) {
	e := manyDrawings(b)
	e.s.mu.Lock()
	e.s.listWatchers = 1 // without the loop
	e.s.mu.Unlock()
	for b.Loop() {
		e.s.watchOnce(ctx, true)
	}
}

// One look at one open drawing, every second.
func BenchmarkLookAtAnOpenDrawing(b *testing.B) {
	e := newEnv(b)
	d := e.create(Input{Name: "Plan", Scene: manyElements(1000)})
	defer e.s.Watch(d.ID)()
	e.s.keepAll(ctx)
	for b.Loop() {
		e.s.tend(ctx, d.ID)
	}
}

// What the console asks when it opens its list.
func BenchmarkList200Drawings(b *testing.B) {
	e := manyDrawings(b)
	for b.Loop() {
		if _, err := e.s.List(ctx, nil); err != nil {
			b.Fatal(err)
		}
	}
}

// One change of one element, in drawings of different sizes.
func BenchmarkApply(b *testing.B) {
	picture := func(i int) string {
		return fmt.Sprintf(`"p%d":{"id":"p%d","mimeType":"image/png","created":1,"dataURL":"data:image/png;base64,%s"}`, i, i, base64.StdEncoding.EncodeToString(make([]byte, 3<<20)))
	}
	images := make([]string, 4)
	for i := range images {
		images[i] = picture(i)
	}
	withPictures := []byte(`{"elements":[` + el("a", 1, `"type":"image","fileId":"p0"`) + `,` + el("b", 1, `"type":"image","fileId":"p1"`) + `,` + el("c", 1, `"type":"image","fileId":"p2"`) + `,` +
		el("d", 1, `"type":"image","fileId":"p3"`) + `],"files":{` + strings.Join(images, ",") + `}}`)
	for name, file := range map[string][]byte{"100 elements": manyElements(100), "1000 elements": manyElements(1000), "10000 elements": manyElements(MaxElements - 1), "16 MB of pictures": withPictures} {
		b.Run(name, func(b *testing.B) {
			e := newEnv(b)
			d := e.create(Input{Name: "Plan", Scene: file})
			b.ReportMetric(float64(len(text(b, e.path("Plan"))))/1e6, "MB")
			for v := 2; b.Loop(); v++ {
				e.apply(d.ID, Person(), el("stroke", v, ""))
			}
		})
	}
}

// Opening a drawing that is not in memory.
func BenchmarkOpen(b *testing.B) {
	for _, n := range []int{100, MaxElements} {
		b.Run(fmt.Sprint(n), func(b *testing.B) {
			e := newEnv(b)
			d := e.create(Input{Name: "Plan", Scene: manyElements(n)})
			for b.Loop() {
				entry := e.s.lock(d.ID)
				entry.empty()
				e.s.unlock(entry)
				e.open(d.ID)
			}
		})
	}
}
