package drawings

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"log/slog"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync/atomic"
	"testing"
	"time"

	"github.com/google/uuid"

	"loop-now/internal/server/apperr"
	"loop-now/internal/server/coord"
	"loop-now/internal/server/store"
	"loop-now/internal/testutil/sqlitetest"
)

var ctx = context.Background()

// env is a service with a project, its own folders and a clock that can be put forward.
type env struct {
	t       testing.TB
	s       *Service
	st      *store.Store
	project uuid.UUID
	orgID   uuid.UUID
	dir     string // the project's folder of drawings
	ahead   atomic.Int64
}

func newEnv(t testing.TB) *env {
	t.Helper()
	st := sqlitetest.NewStore(t)
	dc, err := st.EnsureDefaults(ctx, "Default org", "Default project")
	if err != nil {
		t.Fatal(err)
	}
	base := t.TempDir()
	e := &env{t: t, st: st, project: dc.Project.ID, orgID: dc.Organization.ID, dir: filepath.Join(base, "context", "projects", dc.Project.ID.String(), "drawings")}
	e.s = &Service{Store: st, Events: coord.New(coord.Options{Prefix: "test:", StreamMaxLen: 5000}), ContextDir: filepath.Join(base, "context"), KeepDir: filepath.Join(base, "platform", "drawings"),
		Log: slog.New(slog.NewTextHandler(io.Discard, nil)), Now: func() time.Time { return time.Now().Add(time.Duration(e.ahead.Load())) }}
	t.Cleanup(func() { e.s.Close(ctx) })
	return e
}

// wait puts the clock forward.
func (e *env) wait(d time.Duration) { e.ahead.Add(int64(d)) }

func (e *env) path(name string) string { return filepath.Join(e.dir, name+fileExt) }

// put writes a file as another program does.
func (e *env) put(name string, data []byte) {
	e.t.Helper()
	if err := os.MkdirAll(e.dir, 0o755); err != nil {
		e.t.Fatal(err)
	}
	if err := os.WriteFile(e.path(name), data, 0o644); err != nil {
		e.t.Fatal(err)
	}
}

func (e *env) create(in Input) Drawing {
	e.t.Helper()
	d, err := e.s.Create(ctx, e.project, Person(), in)
	if err != nil {
		e.t.Fatal(err)
	}
	return d
}

func (e *env) apply(id uuid.UUID, by Actor, elements ...string) Applied {
	e.t.Helper()
	out, err := e.s.Apply(ctx, id, by, change(elements...))
	if err != nil {
		e.t.Fatal(err)
	}
	return out
}

func change(elements ...string) Change {
	c := Change{ClientID: "window-1"}
	for _, raw := range elements {
		c.Elements = append(c.Elements, json.RawMessage(raw))
	}
	return c
}

func (e *env) open(id uuid.UUID) Content {
	e.t.Helper()
	c, err := e.s.Open(ctx, id)
	if err != nil {
		e.t.Fatal(err)
	}
	return c
}

func (e *env) list() []Drawing {
	e.t.Helper()
	list, err := e.s.List(ctx, &e.project)
	if err != nil {
		e.t.Fatal(err)
	}
	return list
}

func (e *env) names() []string {
	var out []string
	for _, d := range e.list() {
		out = append(out, d.Name)
	}
	slices.Sort(out)
	return out
}

func (e *env) wantNames(what string, want ...string) {
	e.t.Helper()
	if got := e.names(); !slices.Equal(got, want) {
		e.t.Errorf("%s: %q, want %q", what, got, want)
	}
}

func wantCode(t testing.TB, what string, err error, code string) {
	t.Helper()
	if !apperr.Is(err, code) {
		t.Errorf("%s: %v, want %s", what, err, code)
	}
}

// inFile reads the drawing's file as another program would.
func (e *env) inFile(name string) *scene {
	e.t.Helper()
	data, err := os.ReadFile(e.path(name))
	if err != nil {
		e.t.Fatal(err)
	}
	sc, err := parseScene(data, time.Now())
	if err != nil {
		e.t.Fatal(err)
	}
	return sc
}

// states writes elements as "id:version", with a cross for a deleted one, by id.
func states(lists ...[]json.RawMessage) string {
	var out []string
	for _, list := range lists {
		for _, raw := range list {
			e, err := parseElement(raw)
			if err != nil {
				out = append(out, err.Error())
				continue
			}
			s := fmt.Sprintf("%s:%d", e.id, e.version)
			if e.deleted {
				s += "x"
			}
			out = append(out, s)
		}
	}
	slices.Sort(out)
	return strings.Join(out, " ")
}

func (c Content) states() string { return states(c.Elements, c.DeletedElements) }

func (sc *scene) states() string { return states(raws(sc.sorted(false)), raws(sc.sorted(true))) }

// events returns the events of a stream so far.
func (e *env) events(stream string) []coord.Event {
	e.t.Helper()
	list, err := e.s.Events.ReadEvents(ctx, stream, "0-0", 0, 0)
	if err != nil {
		e.t.Fatal(err)
	}
	return list
}

func kinds(list []coord.Event) string {
	var out []string
	for _, ev := range list {
		out = append(out, ev.Type)
	}
	return strings.Join(out, " ")
}

func data[T any](t testing.TB, ev coord.Event) T {
	t.Helper()
	var v T
	if err := json.Unmarshal(ev.Data, &v); err != nil {
		t.Fatal(err)
	}
	return v
}

// A new drawing is a file anyone can read, listed with who made it, and says so on the list's stream.
func TestCreate(t *testing.T) {
	t.Parallel()
	e := newEnv(t)
	d := e.create(Input{Name: "  Plan "})
	if d.Name != "Plan" || d.Path != "drawings/Plan.excalidraw" || d.ProjectID != e.project || !d.Readable || d.ElementCount != 0 || d.UpdatedBy.Kind != ActorPerson {
		t.Fatalf("%+v", d)
	}
	if text(t, e.path("Plan")) == "" {
		t.Error("the file")
	}
	c := e.open(d.ID)
	if c.Elements == nil || c.DeletedElements == nil || c.FileIDs == nil || c.AppState == nil || c.Revision < 1 || c.Drawing.ID != d.ID {
		t.Errorf("its content: %+v", c)
	}
	if list := e.list(); len(list) != 1 || list[0].ID != d.ID {
		t.Errorf("listed: %+v", list)
	}
	if evs := e.events(coord.DrawingListStream); kinds(evs) != EventCreated || data[Changed](t, evs[0]).Drawing.ID != d.ID {
		t.Errorf("told: %s", kinds(evs))
	}

	// Names that are taken get a number, also in other letters, and next to a file nobody has looked at yet.
	for _, want := range []string{"plan 2", "plan 3"} {
		if got := e.create(Input{Name: "plan"}); got.Name != want {
			t.Errorf("%q, want %q", got.Name, want)
		}
	}
	e.put("PLAN 4", drawingFile())
	if got := e.create(Input{Name: "plan"}); got.Name != "plan 5" {
		t.Errorf("beside a new file: %q", got.Name)
	}
	if got := e.create(Input{}); got.Name != "Untitled" {
		t.Errorf("without a name: %q", got.Name)
	}
	for _, name := range []string{"../x", "a/b", "CON", "   ", strings.Repeat("x", 300), ".x"} {
		_, err := e.s.Create(ctx, e.project, Person(), Input{Name: name})
		wantCode(t, fmt.Sprintf("the name %.20q", name), err, apperr.CodeValidationFailed)
	}
	_, err := e.s.Create(ctx, uuid.New(), Person(), Input{Name: "x"})
	wantCode(t, "a project that is not there", err, apperr.CodeNotFound)
}

// A drawing is made of an .excalidraw file, or as the copy of another one of the project.
func TestCreateFromSomething(t *testing.T) {
	t.Parallel()
	e := newEnv(t)
	scene := []byte(`{"type":"excalidraw","elements":[` + el("a", 3, `"type":"image","fileId":"p"`) + `,` + gone("b", 2, time.Now()) + `],
		"appState":{"viewBackgroundColor":"#eeeeee","zoom":3},"files":{"p":{"id":"p","mimeType":"image/png","dataURL":"data:image/png;base64,UE5H"},"q":{"id":"q","mimeType":"image/png","dataURL":"data:image/png;base64,UQ=="}}}`)
	agent := Agent(uuid.New(), "painter")
	d, err := e.s.Create(ctx, e.project, agent, Input{Name: "From a file", Scene: scene})
	if err != nil {
		t.Fatal(err)
	}
	c := e.open(d.ID)
	if d.ElementCount != 1 || c.states() != "a:3 b:2x" || string(c.AppState["viewBackgroundColor"]) != `"#eeeeee"` || len(c.AppState) != 1 {
		t.Errorf("made of a file: %+v %s", d, c.states())
	}
	if by := c.LastChanges["a"]; by.By.AgentName == nil || *by.By.AgentName != "painter" || by.Revision != c.Revision {
		t.Errorf("who made its elements: %+v", by)
	}
	copied := e.create(Input{CopyOf: &d.ID})
	c = e.open(copied.ID)
	if copied.Name != "From a file 2" || copied.UpdatedBy.Kind != ActorPerson || c.states() != "a:3" || !slices.Equal(c.FileIDs, []string{"p"}) || len(c.AppState) != 1 {
		t.Errorf("a copy, without what was deleted: %+v %s %q", copied, c.states(), c.FileIDs)
	}
	if f, err := e.s.File(ctx, copied.ID, "p"); err != nil || string(f.Data) != "PNG" || f.MimeType != "image/png" {
		t.Errorf("its picture: %+v %v", f, err)
	}

	bad := func(what string, in Input, code string) {
		t.Helper()
		_, err := e.s.Create(ctx, e.project, Person(), in)
		wantCode(t, what, err, code)
	}
	nobody := uuid.New()
	bad("both", Input{CopyOf: &d.ID, Scene: scene}, apperr.CodeValidationFailed)
	bad("no such drawing", Input{CopyOf: &nobody}, apperr.CodeValidationFailed)
	bad("not a drawing", Input{Scene: []byte(`{"elements":1}`)}, apperr.CodeValidationFailed)
	bad("too many elements", Input{Scene: manyElements(MaxElements + 1)}, apperr.CodePayloadTooLarge)
	other, err := e.st.CreateProject(ctx, e.orgID, "Other")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := e.s.Create(ctx, other.ID, Person(), Input{CopyOf: &d.ID}); !apperr.Is(err, apperr.CodeValidationFailed) {
		t.Errorf("a drawing of another project: %v", err)
	}
	e.put("Broken", []byte("{"))
	for _, d := range e.list() {
		if d.Name == "Broken" {
			bad("one that cannot be read", Input{CopyOf: &d.ID}, apperr.CodeDrawingUnreadable)
		}
	}
	e.wantNames("nothing else was made", "Broken", "From a file", "From a file 2")
}

func manyElements(n int) []byte {
	list := make([]string, n)
	for i := range list {
		list[i] = el(fmt.Sprint(i), 1, "")
	}
	return drawingFile(list...)
}

// A change is merged element by element, saved in the file before the answer, and told to the windows.
func TestApply(t *testing.T) {
	t.Parallel()
	e := newEnv(t)
	d := e.create(Input{Name: "Plan"})
	stream := coord.DrawingStream(d.ID.String())
	first := e.open(d.ID).Revision
	agent := Agent(uuid.New(), "painter")

	if got := e.apply(d.ID, Person(), el("a", 1, ""), el("b", 1, "")); got.Revision != first+1 || len(got.Outdated) != 0 {
		t.Fatalf("%+v", got)
	}
	if got := e.inFile("Plan").states(); got != "a:1 b:1" {
		t.Errorf("in the file: %s", got)
	}
	// An older state of an element, and one that is the same, change nothing.
	if got := e.apply(d.ID, agent, el("a", 0, `"x":9`), el("b", 1, "")); got.Revision != first+1 || !slices.Equal(got.Outdated, []string{"a"}) {
		t.Errorf("older: %+v", got)
	}
	if got := e.apply(d.ID, agent, el("b", 2, `"x":2`), el("c", 1, "")); got.Revision != first+2 {
		t.Errorf("%+v", got)
	}
	e.apply(d.ID, Person(), gone("a", 2, time.Now()))
	c := e.open(d.ID)
	if c.states() != "a:2x b:2 c:1" || len(c.DeletedElements) != 1 || c.Drawing.ElementCount != 2 || c.Drawing.UpdatedBy.Kind != ActorPerson || c.Revision != first+3 {
		t.Errorf("the drawing: %s %+v", c.states(), c.Drawing)
	}
	if by := c.LastChanges["b"]; by.By.Kind != ActorAgent || *by.By.AgentID != *agent.AgentID || by.Revision != first+2 {
		t.Errorf("who changed b: %+v", by)
	}
	if by := c.LastChanges["a"]; by.By.Kind != ActorPerson || by.Revision != first+3 {
		t.Errorf("who deleted a: %+v", by)
	}

	evs := slices.DeleteFunc(e.events(stream), func(ev coord.Event) bool { return ev.Type == EventAgentsDrawing })
	if kinds(evs) != "content.changed content.changed content.changed" {
		t.Fatalf("told: %s", kinds(evs))
	}
	second := data[ContentChanged](t, evs[1])
	if second.Revision != first+2 || *second.ClientID != "window-1" || second.By.Kind != ActorAgent || states(second.Elements) != "b:2 c:1" || second.AppState != nil || second.RestoredVersionID != nil {
		t.Errorf("a change on the stream: %s", evs[1].Data)
	}

	// Settings, an element without a place, a change with nothing in it.
	out, err := e.s.Apply(ctx, d.ID, agent, Change{AppState: AppState{"gridSize": json.RawMessage(`10`), "viewBackgroundColor": json.RawMessage(`"#fff"`)}})
	if err != nil || out.Revision != first+4 {
		t.Fatalf("settings: %+v %v", out, err)
	}
	out, err = e.s.Apply(ctx, d.ID, agent, Change{AppState: AppState{"gridSize": json.RawMessage(`null`)}})
	if err != nil {
		t.Fatal(err)
	}
	evs = e.events(stream)
	last := data[ContentChanged](t, evs[len(evs)-1])
	if last.ClientID != nil || last.Elements == nil || len(last.Elements) != 0 || len(last.AppState) != 2 || string(last.AppState["gridSize"]) != "null" {
		t.Errorf("a setting on the stream: %s", evs[len(evs)-1].Data)
	}
	if again := e.apply(d.ID, agent); again.Revision != out.Revision {
		t.Errorf("an empty change: %+v", again)
	}
	e.apply(d.ID, agent, `{"id":"top","type":"text","version":1}`, `{"id":"b","type":"rectangle","version":3,"versionNonce":1}`)
	c = e.open(d.ID)
	if order := order(c); order != "b c top" {
		t.Errorf("places: %s", order)
	}
}

func order(c Content) string {
	var out []string
	for _, raw := range c.Elements {
		e, _ := parseElement(raw)
		out = append(out, e.id)
	}
	return strings.Join(out, " ")
}

// What is wrong with a change is said, and changes nothing.
func TestApplyRefuses(t *testing.T) {
	t.Parallel()
	e := newEnv(t)
	d := e.create(Input{Name: "Plan", Scene: manyElements(MaxElements)})
	before := text(t, e.path("Plan"))
	for name, c := range map[string]struct {
		change Change
		code   string
	}{
		"no id":            {change(`{"type":"text","version":1}`), apperr.CodeValidationFailed},
		"no version":       {change(el("a", 1, ""), `{"id":"b","type":"text"}`), apperr.CodeValidationFailed},
		"not an object":    {change(`1`), apperr.CodeValidationFailed},
		"unknown setting":  {Change{AppState: AppState{"zoom": json.RawMessage(`1`)}}, apperr.CodeValidationFailed},
		"wrong setting":    {Change{AppState: AppState{"gridSize": json.RawMessage(`"x"`)}}, apperr.CodeValidationFailed},
		"one element more": {change(el("new", 1, "")), apperr.CodePayloadTooLarge},
		"too large":        {change(el("1", 2, `"text":"`+strings.Repeat("x", int(MaxBytes))+`"`)), apperr.CodePayloadTooLarge},
	} {
		_, err := e.s.Apply(ctx, d.ID, Person(), c.change)
		wantCode(t, name, err, c.code)
	}
	_, err := e.s.Apply(ctx, uuid.New(), Person(), change(el("a", 1, "")))
	wantCode(t, "no such drawing", err, apperr.CodeNotFound)
	if text(t, e.path("Plan")) != before || len(e.events(coord.DrawingStream(d.ID.String()))) != 0 {
		t.Error("the drawing changed")
	}
}

// A change too large for the stream comes without its elements.
func TestALargeChangeOnTheStream(t *testing.T) {
	t.Parallel()
	e := newEnv(t)
	d := e.create(Input{Name: "Plan"})
	e.apply(d.ID, Person(), el("a", 1, `"text":"`+strings.Repeat("x", MaxEventBytes)+`"`))
	evs := e.events(coord.DrawingStream(d.ID.String()))
	if len(evs) != 1 || data[ContentChanged](t, evs[0]).Elements != nil || !strings.Contains(string(evs[0].Data), `"elements":null`) {
		t.Errorf("%.200s", evs[0].Data)
	}
}

// Deleted elements stay for a day, so nobody brings them back; an old one that comes then is no change.
func TestDeletedElements(t *testing.T) {
	t.Parallel()
	e := newEnv(t)
	d := e.create(Input{Name: "Plan"})
	e.apply(d.ID, Person(), el("a", 1, ""), el("b", 1, ""))
	// The window's clock is wrong: the element is deleted now.
	e.apply(d.ID, Person(), gone("a", 2, time.Now().Add(-72*time.Hour)))
	if got := e.open(d.ID).states(); got != "a:2x b:1" {
		t.Errorf("just deleted: %s", got)
	}
	e.wait(25 * time.Hour)
	rev := e.apply(d.ID, Person(), el("b", 2, "")).Revision
	c := e.open(d.ID)
	if c.states() != "b:2" {
		t.Errorf("a day later: %s", c.states())
	}
	if _, ok := c.LastChanges["a"]; ok {
		t.Error("who changed it is still known")
	}
	if got := e.apply(d.ID, Person(), gone("a", 2, time.Now().Add(-72*time.Hour))); got.Revision != rev {
		t.Errorf("a window sends the old deletion again: %+v", got)
	}
}

// Rename moves the file; the id stays.
func TestRename(t *testing.T) {
	t.Parallel()
	e := newEnv(t)
	d := e.create(Input{Name: "Plan"})
	other := e.create(Input{Name: "Other"})
	e.apply(d.ID, Person(), el("a", 1, ""))
	before := e.open(d.ID)
	e.wait(time.Hour)
	got, err := e.s.Rename(ctx, d.ID, " Plan 😀 ")
	if err != nil || got.ID != d.ID || got.Name != "Plan 😀" || got.Path != "drawings/Plan 😀.excalidraw" || !got.UpdatedAt.Equal(before.Drawing.UpdatedAt) {
		t.Fatalf("%+v %v", got, err)
	}
	onlyFiles(t, e.dir, "Other.excalidraw", "Plan 😀.excalidraw")
	if c := e.open(d.ID); c.states() != "a:1" || c.Revision != before.Revision {
		t.Errorf("its content: %s, revision %d", c.states(), c.Revision)
	}
	if evs := e.events(coord.DrawingStream(d.ID.String())); evs[len(evs)-1].Type != EventChanged || data[Changed](t, evs[len(evs)-1]).Drawing.Name != "Plan 😀" {
		t.Errorf("its stream: %s", kinds(evs))
	}
	if evs := e.events(coord.DrawingListStream); evs[len(evs)-1].Type != EventChanged || data[Changed](t, evs[len(evs)-1]).Drawing.Name != "Plan 😀" {
		t.Errorf("the list's stream: %s", kinds(evs))
	}
	if got, err := e.s.Rename(ctx, d.ID, "plan 😀"); err != nil || got.Name != "plan 😀" {
		t.Errorf("only other letters: %+v %v", got, err)
	}
	onlyFiles(t, e.dir, "Other.excalidraw", "plan 😀.excalidraw")
	_, err = e.s.Rename(ctx, d.ID, "OTHER")
	wantCode(t, "taken, in other letters", err, apperr.CodeNameConflict)
	e.put("New", drawingFile())
	_, err = e.s.Rename(ctx, d.ID, "new")
	wantCode(t, "taken by a file nobody looked at", err, apperr.CodeNameConflict)
	for _, name := range []string{"", "../x", "CON", strings.Repeat("x", 81)} {
		_, err = e.s.Rename(ctx, other.ID, name)
		wantCode(t, name, err, apperr.CodeValidationFailed)
	}
	_, err = e.s.Rename(ctx, uuid.New(), "x")
	wantCode(t, "no such drawing", err, apperr.CodeNotFound)
	e.wantNames("in the end", "New", "Other", "plan 😀")
}

// A deleted drawing is out of the folder and comes back for 30 days, with its id and its old versions.
func TestRemoveAndUndelete(t *testing.T) {
	t.Parallel()
	e := newEnv(t)
	d := e.create(Input{Name: "Plan"})
	e.apply(d.ID, Person(), el("a", 1, ""))
	e.apply(d.ID, Agent(uuid.New(), "painter"), el("b", 1, ""))
	before := e.open(d.ID)
	if err := e.s.Remove(ctx, d.ID); err != nil {
		t.Fatal(err)
	}
	onlyFiles(t, e.dir)
	e.wantNames("deleted")
	wantCode(t, "deleted twice", e.s.Remove(ctx, d.ID), apperr.CodeNotFound)
	_, err := e.s.Open(ctx, d.ID)
	wantCode(t, "opened", err, apperr.CodeNotFound)
	_, _, err = e.s.Get(ctx, d.ID)
	wantCode(t, "asked for", err, apperr.CodeNotFound)
	_, err = e.s.Versions(ctx, d.ID)
	wantCode(t, "its versions", err, apperr.CodeNotFound)
	stream := coord.DrawingStream(d.ID.String())
	for _, s := range []string{coord.DrawingListStream, stream} {
		if evs := e.events(s); evs[len(evs)-1].Type != EventRemoved || data[Removed](t, evs[len(evs)-1]) != (Removed{DrawingID: d.ID, ProjectID: e.project}) {
			t.Errorf("%s: %s", s, kinds(evs))
		}
	}

	other := e.create(Input{Name: "PLAN"})
	e.wait(29 * 24 * time.Hour)
	back, err := e.s.Undelete(ctx, d.ID)
	if err != nil || back.ID != d.ID || back.Name != "Plan 2" || back.ElementCount != 2 {
		t.Fatalf("back beside %q: %+v %v", other.Name, back, err)
	}
	if c := e.open(d.ID); c.states() != before.states() || c.Revision != before.Revision || c.LastChanges["b"].By.Kind != ActorAgent {
		t.Errorf("its content: %s", c.states())
	}
	if v, err := e.s.Versions(ctx, d.ID); err != nil || len(v) != 1 {
		t.Errorf("its versions: %+v %v", v, err)
	}
	if evs := e.events(coord.DrawingListStream); evs[len(evs)-1].Type != EventCreated {
		t.Errorf("the list's stream: %s", kinds(evs))
	}
	if evs := e.events(stream); evs[len(evs)-1].Type != EventSnapshot || data[Snapshot](t, evs[len(evs)-1]).Drawing.Name != "Plan 2" {
		t.Errorf("its stream: %s", kinds(evs))
	}
	n := len(e.events(stream))
	if same, err := e.s.Undelete(ctx, d.ID); err != nil || same.Name != "Plan 2" || len(e.events(stream)) != n {
		t.Errorf("one that is not deleted: %+v %v", same, err)
	}

	if err := e.s.Remove(ctx, d.ID); err != nil {
		t.Fatal(err)
	}
	e.wait(31 * 24 * time.Hour)
	_, err = e.s.Undelete(ctx, d.ID)
	wantCode(t, "after 30 days", err, apperr.CodeNotFound)
	if err := e.s.forgetOld(ctx); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(filepath.Join(e.s.KeepDir, d.ID.String())); !os.IsNotExist(err) {
		t.Errorf("what was kept of it: %v", err)
	}
	if _, err := os.Stat(filepath.Join(e.s.KeepDir, other.ID.String())); err != nil {
		t.Errorf("what is kept of another: %v", err)
	}
	_, err = e.s.Undelete(ctx, uuid.New())
	wantCode(t, "no such drawing", err, apperr.CodeNotFound)
}

// Pictures: saved without a new revision, served as they came, gone a day after no element shows them.
func TestPictures(t *testing.T) {
	t.Parallel()
	e := newEnv(t)
	d := e.create(Input{Name: "Plan"})
	rev := e.open(d.ID).Revision
	png := File{ID: "p1", MimeType: "image/png", Data: []byte("\x89PNG")}
	for range 2 {
		if err := e.s.PutFile(ctx, d.ID, png); err != nil {
			t.Fatal(err)
		}
	}
	if c := e.open(d.ID); c.Revision != rev || !slices.Equal(c.FileIDs, []string{"p1"}) || len(e.events(coord.DrawingStream(d.ID.String()))) != 0 {
		t.Errorf("no change of the content: %d %q", c.Revision, c.FileIDs)
	}
	e.apply(d.ID, Person(), el("a", 1, `"type":"image","fileId":"p1"`))
	if got := e.inFile("Plan").pictures["p1"]; got == nil {
		t.Error("in the file")
	}
	if f, err := e.s.File(ctx, d.ID, "p1"); err != nil || string(f.Data) != "\x89PNG" || f.MimeType != "image/png" || f.ID != "p1" {
		t.Errorf("%+v %v", f, err)
	}
	_, err := e.s.File(ctx, d.ID, "p2")
	wantCode(t, "another picture", err, apperr.CodeNotFound)
	for name, f := range map[string]File{
		"a page":     {ID: "x", MimeType: "text/html", Data: []byte("<p>")},
		"no type":    {ID: "x", Data: []byte("x")},
		"empty":      {ID: "x", MimeType: "image/png"},
		"a path":     {ID: "../x", MimeType: "image/png", Data: []byte("x")},
		"no id":      {MimeType: "image/png", Data: []byte("x")},
		"a long one": {ID: strings.Repeat("x", 129), MimeType: "image/png", Data: []byte("x")},
	} {
		wantCode(t, name, e.s.PutFile(ctx, d.ID, f), apperr.CodeValidationFailed)
	}
	wantCode(t, "too large", e.s.PutFile(ctx, d.ID, File{ID: "x", MimeType: "image/png", Data: make([]byte, MaxFileBytes+1)}), apperr.CodePayloadTooLarge)

	if err := e.s.PutFile(ctx, d.ID, File{ID: "unused", MimeType: "image/svg+xml; charset=utf-8", Data: []byte("<svg/>")}); err != nil {
		t.Fatal(err)
	}
	e.wait(25 * time.Hour)
	e.apply(d.ID, Person(), el("b", 1, ""))
	if c := e.open(d.ID); !slices.Equal(c.FileIDs, []string{"p1"}) {
		t.Errorf("a day later: %q", c.FileIDs)
	}

	// A drawing with its pictures is at most 20 MiB.
	large := make([]byte, MaxFileBytes)
	var full error
	for i := 0; i < 5 && full == nil; i++ {
		large[0] = byte(i)
		full = e.s.PutFile(ctx, d.ID, File{ID: fmt.Sprintf("large-%d", i), MimeType: "image/png", Data: large})
	}
	wantCode(t, "a full drawing", full, apperr.CodePayloadTooLarge)
	if got := e.open(d.ID).states(); got != "a:1 b:1" {
		t.Errorf("afterwards: %s", got)
	}
}
