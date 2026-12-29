package drawings

import (
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"

	"loop-now/internal/server/coord"
)

// inPlace is another program that writes straight into a drawing's file: it opens the file, cuts it and writes. Between
// two of these steps Loop Now may replace the file; what the program writes then goes into a file without a name.
type inPlace struct {
	e *env
	f *os.File
	// read is what the drawing's file held when the program read it.
	read *scene
}

func (e *env) openInPlace(name string) *inPlace {
	e.t.Helper()
	probe := e.t.TempDir()
	write(e.t.(*testing.T), probe+"/x", "x")
	write(e.t.(*testing.T), probe+"/y", "y")
	if dir, err := os.Open(probe); err == nil {
		defer dir.Close()
		if errors.Is(exchange(dir, "x", "y"), errors.ErrUnsupported) {
			e.t.Skip("this file system cannot exchange two files")
		}
	}
	p := &inPlace{e: e, read: e.inFile(name)}
	var err error
	if p.f, err = os.OpenFile(e.path(name), os.O_WRONLY, 0); err != nil {
		e.t.Fatal(err)
	}
	e.t.Cleanup(func() { _ = p.f.Close() })
	return p
}

// with returns the file the program writes: what it read, with these elements and without those of the ids gone.
func (p *inPlace) with(elements []string, gone ...string) []byte {
	sc := p.read.clone()
	for _, raw := range elements {
		el, err := parseElement(json.RawMessage(raw))
		if err != nil {
			p.e.t.Fatal(err)
		}
		sc.elements[el.id] = el
	}
	for _, id := range gone {
		delete(sc.elements, id)
	}
	return sc.encode()
}

func (p *inPlace) write(data []byte) {
	p.e.t.Helper()
	if err := p.f.Truncate(0); err != nil {
		p.e.t.Fatal(err)
	}
	p.append(data, 0)
}

func (p *inPlace) append(data []byte, at int64) {
	p.e.t.Helper()
	if _, err := p.f.WriteAt(data, at); err != nil {
		p.e.t.Fatal(err)
	}
}

// formers is how many former files of a drawing are still open.
func (e *env) formers(id uuid.UUID) int {
	entry := e.s.lock(id)
	defer e.s.unlock(entry)
	return len(entry.formers)
}

// A program that had the file open when a stroke replaced it, and writes after that, loses nothing, and nor does the
// person: both are in the drawing at the next look, and in its file.
func TestAFileWrittenRightAfterItWasReplaced(t *testing.T) {
	t.Parallel()
	e := newEnv(t)
	d := e.create(Input{Name: "Plan"})
	e.apply(d.ID, Person(), el("old", 1, `"x":1`), el("moved", 1, `"x":1`), el("gone", 1, ""))
	e.wait(time.Minute) // the program has seen all this
	p := e.openInPlace("Plan")
	stroke := e.apply(d.ID, Person(), el("stroke", 1, ""), el("old", 2, `"x":2`))
	p.write(p.with([]string{el("outside", 1, ""), el("moved", 2, `"x":9`)}, "gone"))

	c := e.open(d.ID)
	if c.states() != "gone:2x moved:2 old:2 outside:1 stroke:1" {
		t.Fatalf("the drawing: %s", c.states())
	}
	if by := c.LastChanges["outside"]; by.By.Kind != ActorFile || c.LastChanges["stroke"].By.Kind != ActorPerson || c.Revision != stroke.Revision+1 {
		t.Errorf("changed by %+v, revision %d after %d", c.LastChanges, c.Revision, stroke.Revision)
	}
	if file := e.inFile("Plan"); file.states() != c.states() {
		t.Errorf("the file: %s", file.states())
	}
	evs := e.events(coord.DrawingStream(d.ID.String()))
	if told := data[ContentChanged](t, evs[len(evs)-1]); told.By.Kind != ActorFile || told.ClientID != nil || states(told.Elements) != "gone:2x moved:2 outside:1" {
		t.Errorf("the windows were told: %s", evs[len(evs)-1].Data)
	}
	// It writes once more into the file it still has open.
	p.write(p.with([]string{el("outside", 1, ""), el("moved", 2, `"x":9`), el("another", 1, "")}, "gone"))
	if c := e.open(d.ID); c.states() != "another:1 gone:2x moved:2 old:2 outside:1 stroke:1" {
		t.Errorf("written twice: %s", c.states())
	}
	n := len(e.events(coord.DrawingStream(d.ID.String())))
	if e.open(d.ID); len(e.events(coord.DrawingStream(d.ID.String()))) != n {
		t.Error("told again without a change")
	}
	onlyFiles(t, e.dir, "Plan"+fileExt)
}

// The person draws on, quickly, while the program is busy with something else between opening the file and writing it.
func TestAFormerFileWrittenManyStrokesLater(t *testing.T) {
	t.Parallel()
	e := newEnv(t)
	d := e.create(Input{Name: "Plan"})
	e.apply(d.ID, Person(), el("old", 1, ""), el("gone", 1, ""))
	e.wait(time.Minute) // the program has seen all this
	const strokes = 60
	want := []string{"gone:2x", "old:1", "outside:1", fmt.Sprintf("shared:%d", strokes)}
	stroke := func(i int) {
		e.apply(d.ID, Person(), el(fmt.Sprintf("s%02d", i), 1, ""), el("shared", i+1, ""))
		want = append(want, fmt.Sprintf("s%02d:1", i))
	}
	for i := range strokes / 4 { // it opens the file in the middle of all this, and has read it a few strokes before
		stroke(i)
	}
	read := e.inFile("Plan")
	for i := strokes / 4; i < strokes/2; i++ {
		stroke(i)
	}
	p := e.openInPlace("Plan")
	p.read = read
	for i := strokes / 2; i < strokes; i++ {
		stroke(i)
	}
	p.write(p.with([]string{el("outside", 1, "")}, "gone"))
	slices.Sort(want)
	if c := e.open(d.ID); c.states() != strings.Join(want, " ") {
		t.Errorf("the drawing: %s\nwant         %s", c.states(), strings.Join(want, " "))
	}
}

// The windows are told by themselves, also when nobody draws any more.
func TestAFormerFileIsWatched(t *testing.T) {
	t.Parallel()
	e := newEnv(t)
	d := e.create(Input{Name: "Plan"})
	defer e.s.Watch(d.ID)()
	p := e.openInPlace("Plan")
	e.apply(d.ID, Person(), el("stroke", 1, ""))
	p.write(p.with([]string{el("outside", 1, "")}))
	eventually(t, "the windows are told", func() bool {
		evs := e.events(coord.DrawingStream(d.ID.String()))
		return strings.Contains(string(evs[len(evs)-1].Data), `"outside"`)
	})
	if got := e.inFile("Plan").states(); got != "outside:1 stroke:1" {
		t.Errorf("the file: %s", got)
	}
}

// While the program is still writing, what it has written so far is not taken for a drawing, and nobody waits for it.
func TestAFormerFileHalfWritten(t *testing.T) {
	t.Parallel()
	e := newEnv(t)
	d := e.create(Input{Name: "Plan"})
	e.apply(d.ID, Person(), el("old", 1, ""))
	p := e.openInPlace("Plan")
	e.apply(d.ID, Person(), el("stroke", 1, ""))
	whole := p.with([]string{el("outside", 1, "")})
	// Written in parts, each looked at anew. The fastest look counts: a busy computer may be slow once, waiting is each time.
	const parts = 5
	fastest := time.Hour
	for part := 1; part <= parts; part++ {
		p.write(whole[:len(whole)*part/(parts+1)])
		start := time.Now()
		e.apply(d.ID, Person(), el("next", part, ""))
		if c := e.open(d.ID); c.states() != fmt.Sprintf("next:%d old:1 stroke:1", part) || !c.Drawing.Readable {
			t.Fatalf("part %d written: %s", part, c.states())
		}
		fastest = min(fastest, time.Since(start))
	}
	if fastest > settling {
		t.Errorf("it waited %s for the other program", fastest)
	}
	p.write(whole)
	if c := e.open(d.ID); c.states() != fmt.Sprintf("next:%d old:1 outside:1 stroke:1", parts) {
		t.Errorf("written to the end: %s", c.states())
	}
}

// What is no drawing in the end is let go, and the drawing stays as it is.
func TestAFormerFileThatIsNoDrawing(t *testing.T) {
	t.Parallel()
	e := newEnv(t)
	d := e.create(Input{Name: "Plan"})
	p := e.openInPlace("Plan")
	e.apply(d.ID, Person(), el("stroke", 1, ""))
	p.write([]byte("something else"))
	e.open(d.ID)
	e.wait(time.Minute)
	eventually(t, "the former file is let go", func() bool { return e.formers(d.ID) == 0 })
	if c := e.open(d.ID); c.states() != "stroke:1" || !c.Drawing.Readable {
		t.Errorf("the drawing: %s", c.states())
	}
}

// The program goes on from the file that is there now, in which its last stroke is missing, before anyone has looked:
// both its strokes stay, whichever is found first.
func TestAFormerFileAndTheFileWritten(t *testing.T) {
	t.Parallel()
	for name, first := range map[string]func(e *env, id uuid.UUID){
		"found together":        func(*env, uuid.UUID) {},
		"the former one before": func(e *env, id uuid.UUID) { e.open(id) },
	} {
		t.Run(name, func(t *testing.T) {
			e := newEnv(t)
			d := e.create(Input{Name: "Plan"})
			e.apply(d.ID, Person(), el("old", 1, ""))
			p := e.openInPlace("Plan")
			e.apply(d.ID, Person(), el("stroke", 1, ""))
			next := e.inFile("Plan") // what it reads for its second stroke
			p.write(p.with([]string{el("outside", 1, "")}))
			first(e, d.ID)
			second, _ := parseElement(json.RawMessage(el("second", 1, "")))
			next.elements[second.id] = second
			e.put("Plan", next.encode())
			if c := e.open(d.ID); c.states() != "old:1 outside:1 second:1 stroke:1" {
				t.Errorf("the drawing: %s", c.states())
			}
			if got := e.inFile("Plan").states(); got != "old:1 outside:1 second:1 stroke:1" {
				t.Errorf("the file: %s", got)
			}
		})
	}
}

// The program writes its first stroke in the moment before the file is replaced, and what it reads for its second one is
// the new file, in which the first is missing. Both stay, whether it writes the second at once or after the first was
// found.
func TestAProgramReadsTheNewFileInTheMomentItIsReplaced(t *testing.T) {
	for name, atOnce := range map[string]bool{"writes at once": true, "writes later": false} {
		for how, save := range map[string]func(e *env, data []byte){
			"in place": func(e *env, data []byte) { e.put("Plan", data) },
			"by renaming": func(e *env, data []byte) {
				write(e.t.(*testing.T), e.path("Plan")+".new", string(data))
				if err := os.Rename(e.path("Plan")+".new", e.path("Plan")); err != nil {
					e.t.Fatal(err)
				}
			},
		} {
			t.Run(name+", "+how, func(t *testing.T) {
				e := newEnv(t)
				d := e.create(Input{Name: "Plan"})
				e.apply(d.ID, Person(), el("old", 1, ""), el("gone", 1, ""))
				e.wait(time.Minute) // the program has seen all this
				p := e.openInPlace("Plan")
				var second []byte
				beforeReplace = func() {
					beforeReplace = nil
					save(e, p.with([]string{el("first", 1, "")}, "gone"))
				}
				afterReplace = func() {
					afterReplace = nil
					p.read = e.inFile("Plan")
					second = p.with([]string{el("second", 1, "")})
					if atOnce {
						save(e, second)
					}
				}
				defer func() { beforeReplace, afterReplace = nil, nil }()
				e.apply(d.ID, Person(), el("stroke", 1, ""))
				if !atOnce {
					save(e, second)
				}
				if c := e.open(d.ID); c.states() != "first:1 gone:2x old:1 second:1 stroke:1" || e.inFile("Plan").states() != c.states() {
					t.Errorf("the drawing: %s\nthe file:    %s", c.states(), e.inFile("Plan").states())
				}
				onlyFiles(t, e.dir, "Plan"+fileExt)
			})
		}
	}
}

// A setting and a picture the program adds come along.
func TestAFormerFileWithASettingAndAPicture(t *testing.T) {
	t.Parallel()
	e := newEnv(t)
	d := e.create(Input{Name: "Plan"})
	p := e.openInPlace("Plan")
	e.apply(d.ID, Person(), el("stroke", 1, ""))
	p.write([]byte(`{"type":"excalidraw","elements":[` + el("shows", 1, `"type":"image","fileId":"p"`) + `],"appState":{"viewBackgroundColor":"#ff0000"},` +
		`"files":{"p":{"id":"p","mimeType":"image/png","created":1,"dataURL":"data:image/png;base64,iVBORw0KGgo="}}}`))
	c := e.open(d.ID)
	if c.states() != "shows:1 stroke:1" || string(c.AppState["viewBackgroundColor"]) != `"#ff0000"` || strings.Join(c.FileIDs, " ") != "p" {
		t.Errorf("%s, settings %s, pictures %q", c.states(), c.AppState, c.FileIDs)
	}
	if file := e.inFile("Plan"); file.pictures["p"] == nil || file.states() != "shows:1 stroke:1" {
		t.Errorf("the file: %s, %d pictures", file.states(), len(file.pictures))
	}
}

// Large former files do not fill the disk: only the last ones stay open.
func TestLargeFormerFiles(t *testing.T) {
	t.Parallel()
	e := newEnv(t)
	picture := strings.Repeat("A", 12<<20)
	d := e.create(Input{Name: "Plan", Scene: []byte(`{"elements":[` + el("a", 1, `"type":"image","fileId":"p"`) + `],"files":{"p":{"id":"p","mimeType":"image/png","created":1,"dataURL":"data:image/png;base64,` + picture + `"}}}`)})
	for i := range 8 {
		e.apply(d.ID, Person(), el("stroke", i+1, ""))
	}
	if n := e.formers(d.ID); n < 2 || n > formersBytes/len(picture) {
		t.Errorf("%d former files of %d bytes are open", n, len(picture))
	}
}

// Former files are open for a moment only, not more than a few of a drawing at a time, and what is written into one just
// before the server ends is not lost.
func TestFormerFilesAreLetGo(t *testing.T) {
	t.Parallel()
	e := newEnv(t)
	d := e.create(Input{Name: "Plan"})
	p := e.openInPlace("Plan")
	for i := range formersMost + 10 {
		e.apply(d.ID, Person(), el("stroke", i+1, ""))
	}
	if n := e.formers(d.ID); n < 2 || n > formersMost {
		t.Errorf("%d former files are open, want at most %d", n, formersMost)
	}
	onlyFiles(t, e.dir, "Plan"+fileExt)
	e.wait(time.Minute)
	eventually(t, "all are closed", func() bool { return e.formers(d.ID) == 0 })

	p = e.openInPlace("Plan")
	e.apply(d.ID, Person(), el("last", 1, ""))
	p.write(p.with([]string{el("outside", 1, "")}))
	e.s.Close(ctx)
	if got := e.inFile("Plan").states(); !strings.Contains(got, "outside:1") || !strings.Contains(got, "last:1") {
		t.Errorf("after the end of the server: %s", got)
	}
	if n := e.formers(d.ID); n != 0 {
		t.Errorf("%d former files are open after the end", n)
	}
}
