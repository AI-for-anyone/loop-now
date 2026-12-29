package drawings

import (
	"encoding/json"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"

	"loop-now/internal/server/apperr"
	"loop-now/internal/server/coord"
)

func (e *env) versions(id uuid.UUID) []Version {
	e.t.Helper()
	list, err := e.s.Versions(ctx, id)
	if err != nil {
		e.t.Fatal(err)
	}
	return list
}

func (e *env) version(id uuid.UUID, v Version) *scene {
	e.t.Helper()
	raw, err := e.s.Version(ctx, id, v.ID)
	if err != nil {
		e.t.Fatal(err)
	}
	sc, err := parseScene(raw, time.Now())
	if err != nil {
		e.t.Fatal(err)
	}
	return sc
}

// While one person draws, the state every five minutes is kept, and always the one before somebody else goes on.
func TestWhenAVersionIsKept(t *testing.T) {
	t.Parallel()
	e := newEnv(t)
	painter := Agent(uuid.New(), "painter")
	d := e.create(Input{Name: "Plan"})
	e.apply(d.ID, Person(), el("a", 1, ""))
	e.wait(3 * time.Minute)
	e.apply(d.ID, Person(), el("a", 2, ""))
	if got := e.versions(d.ID); len(got) != 0 {
		t.Fatalf("within five minutes: %+v", got)
	}
	e.wait(3 * time.Minute)
	e.apply(d.ID, Person(), el("a", 3, ""))
	e.wait(3 * time.Minute)
	e.apply(d.ID, Person(), el("a", 4, ""))
	if got := e.versions(d.ID); len(got) != 1 || e.version(d.ID, got[0]).states() != "a:2" || got[0].UpdatedBy.Kind != ActorPerson || got[0].ElementCount != 1 {
		t.Fatalf("after five minutes: %+v", got)
	}

	// Person, Agent, person: what each of them left is there.
	e.apply(d.ID, painter, el("b", 1, ""))
	e.wait(10 * time.Second)
	e.apply(d.ID, painter, el("b", 2, ""))
	e.wait(10 * time.Second)
	e.apply(d.ID, Person(), el("a", 5, ""))
	got := e.versions(d.ID)
	if len(got) != 3 || e.version(d.ID, got[0]).states() != "a:4 b:2" || *got[0].UpdatedBy.AgentName != "painter" || e.version(d.ID, got[1]).states() != "a:4" {
		t.Fatalf("somebody else went on: %+v", got)
	}
	// Both at the same time: not one version for every stroke.
	for i := range 6 {
		e.apply(d.ID, painter, el("b", 3+i, ""))
		e.apply(d.ID, Person(), el("a", 6+i, ""))
	}
	if n := len(e.versions(d.ID)); n != 4 {
		t.Errorf("both draw at the same time: %d versions, want one more", n)
	}
	// The file is somebody else too.
	e.wait(time.Minute)
	e.put("Plan", drawingFile(el("z", 1, "")))
	e.open(d.ID)
	if got := e.versions(d.ID); len(got) != 5 || e.version(d.ID, got[0]).states() != "a:11 b:8" {
		t.Errorf("the file was changed: %+v", got)
	}
}

// The newest 50 stay, and of what is kept on disk only what they need.
func TestFiftyVersions(t *testing.T) {
	t.Parallel()
	e := newEnv(t)
	d := e.create(Input{Name: "Plan"})
	for i := range 60 {
		picture := fmt.Sprintf("p%d", i)
		if err := e.s.PutFile(ctx, d.ID, File{ID: picture, MimeType: "image/png", Data: []byte(picture)}); err != nil {
			t.Fatal(err)
		}
		e.apply(d.ID, Person(), el("a", i+1, `"fileId":"`+picture+`"`))
		e.wait(6 * time.Minute)
	}
	e.wait(48 * time.Hour)
	e.apply(d.ID, Person(), el("a", 100, `"fileId":"p59"`))
	got := e.versions(d.ID)
	if len(got) != 50 {
		t.Fatalf("%d versions", len(got))
	}
	if newest, oldest := e.version(d.ID, got[0]), e.version(d.ID, got[49]); newest.states() != "a:60" || oldest.states() != "a:11" || oldest.pictures["p10"] == nil || len(oldest.pictures) != 1 {
		t.Errorf("the newest %s, the oldest %s with %d pictures", newest.states(), oldest.states(), len(oldest.pictures))
	}
	e.s.keepAll(ctx)
	for folder, most := range map[string]int{"versions": 50, "pictures": 51} {
		if files, err := os.ReadDir(filepath.Join(e.s.KeepDir, d.ID.String(), folder)); err != nil || len(files) > most || len(files) < 50 {
			t.Errorf("%s: %d files, %v", folder, len(files), err)
		}
	}
}

// Going back is a change like any other: what is there now is kept, every window gets newer elements, and it can be
// undone by going back again.
func TestRestore(t *testing.T) {
	t.Parallel()
	e := newEnv(t)
	painter := Agent(uuid.New(), "painter")
	d := e.create(Input{Name: "Plan"})
	if err := e.s.PutFile(ctx, d.ID, File{ID: "p", MimeType: "image/png", Data: []byte("PNG")}); err != nil {
		t.Fatal(err)
	}
	e.apply(d.ID, Person(), el("a", 5, `"x":1`), el("b", 5, `"type":"image","fileId":"p"`), el("same", 1, ""))
	e.apply(d.ID, painter, el("a", 9, `"x":2`), gone("b", 6, time.Now()), el("c", 1, ""))
	if _, err := e.s.Apply(ctx, d.ID, painter, Change{AppState: AppState{"viewBackgroundColor": json.RawMessage(`"#000000"`)}}); err != nil {
		t.Fatal(err)
	}
	e.wait(25 * time.Hour) // b and its picture are gone from the drawing itself
	e.apply(d.ID, painter, el("d", 1, ""))
	first := e.versions(d.ID)
	old := first[len(first)-1]
	before := e.open(d.ID)
	if before.states() != "a:9 c:1 d:1 same:1" || len(before.FileIDs) != 0 {
		t.Fatalf("before: %s %q", before.states(), before.FileIDs)
	}

	was := e.inFile("Plan")
	out, err := e.s.Restore(ctx, d.ID, old.ID, Person())
	if err != nil || out.Revision != before.Revision+1 {
		t.Fatalf("%+v %v", out, err)
	}
	for id, now := range e.inFile("Plan").elements {
		if then := was.elements[id]; then != nil && then.version != now.version && then.nonce == now.nonce {
			t.Errorf("without a versionNonce of its own the editor cannot undo the new state: %s", now.raw)
		}
	}
	c := e.open(d.ID)
	if c.states() != "a:10 b:6 c:2x d:2x same:1" && c.states() != "a:10 b:5 c:2x d:2x same:1" {
		t.Errorf("after: %s", c.states())
	}
	if x := field(t, e.inFile("Plan").elements["a"], "x"); x != 1.0 {
		t.Errorf("a.x: %v", x)
	}
	if string(c.AppState["viewBackgroundColor"]) != `"#ffffff"` {
		t.Errorf("a setting the old version did not have: %s", c.AppState["viewBackgroundColor"])
	}
	if f, err := e.s.File(ctx, d.ID, "p"); err != nil || string(f.Data) != "PNG" {
		t.Errorf("its picture: %v", err)
	}
	evs := e.events(coord.DrawingStream(d.ID.String()))
	last := data[ContentChanged](t, evs[len(evs)-1])
	if last.RestoredVersionID == nil || *last.RestoredVersionID != old.ID || last.ClientID != nil || last.By.Kind != ActorPerson || strings.Contains(states(last.Elements), "same") {
		t.Errorf("told: %s", evs[len(evs)-1].Data)
	}
	after := e.versions(d.ID)
	if len(after) != len(first)+1 || e.version(d.ID, after[0]).states() != "a:9 c:1 d:1 same:1" {
		t.Fatalf("what was there is kept: %+v", after)
	}
	if _, err := e.s.Restore(ctx, d.ID, after[0].ID, Person()); err != nil {
		t.Fatal(err)
	}
	if c := e.open(d.ID); c.Drawing.ElementCount != 4 || order(c) != "a c d same" {
		t.Errorf("and back again: %s", c.states())
	}
	for _, id := range []string{"none", uuid.NewString()} {
		_, err := e.s.Restore(ctx, d.ID, id, Person())
		wantCode(t, "no such version", err, apperr.CodeNotFound)
		_, err = e.s.Version(ctx, d.ID, id)
		wantCode(t, "no such version", err, apperr.CodeNotFound)
	}
	other := e.create(Input{Name: "Other"})
	_, err = e.s.Version(ctx, other.ID, old.ID)
	wantCode(t, "a version of another drawing", err, apperr.CodeNotFound)
}

// An old version is an .excalidraw file anyone can open.
func TestAnOldVersionIsAFile(t *testing.T) {
	t.Parallel()
	e := newEnv(t)
	d := e.create(Input{Name: "Plan"})
	e.apply(d.ID, Person(), el("a", 1, ""), gone("b", 1, time.Now()))
	e.apply(d.ID, Agent(uuid.New(), "painter"), el("a", 2, ""))
	raw, err := e.s.Version(ctx, d.ID, e.versions(d.ID)[0].ID)
	if err != nil {
		t.Fatal(err)
	}
	var file map[string]json.RawMessage
	if err := json.Unmarshal(raw, &file); err != nil {
		t.Fatal(err)
	}
	if _, ok := file["deletedElements"]; ok || string(file["type"]) != `"excalidraw"` || !slices.Contains([]string{"2"}, string(file["version"])) || !strings.Contains(string(file["elements"]), `"a"`) {
		t.Errorf("%s", raw)
	}
}
