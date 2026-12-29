package drawingactions_test

import (
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log/slog"
	"math/rand/v2"
	"os"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"sync"
	"testing"

	"github.com/google/uuid"

	"loop-now/internal/server/apitypes"
	"loop-now/internal/server/apperr"
	"loop-now/internal/server/coord"
	"loop-now/internal/server/drawingactions"
	"loop-now/internal/server/drawingactions/drawingactionstest"
	"loop-now/internal/server/drawinghelper"
	"loop-now/internal/server/drawings"
	"loop-now/internal/server/store"
	"loop-now/internal/testutil/sqlitetest"
)

var ctx = context.Background()

type object = map[string]any

var find, number = drawingactionstest.Find, drawingactionstest.Number

type event struct {
	typ  string
	data map[string]any
}

type env struct {
	t              *testing.T
	st             *store.Store
	s              *drawingactions.Service
	paper          *drawingactionstest.Paper
	project, other uuid.UUID
	agent          store.Agent
	replying       bool
	open           string // the one open call of the reply, as the executor sees it
	run            uuid.UUID
	mu             sync.Mutex
	events         []event
	context        string
}

func (e *env) DrawingCaller(instance uuid.UUID) (drawingactions.Caller, bool) {
	return drawingactions.Caller{RunID: e.run, OpenToolCall: func(string) string { return e.open },
		Record: func(typ string, data map[string]any) {
			e.mu.Lock()
			defer e.mu.Unlock()
			e.events = append(e.events, event{typ, data})
		}}, e.replying && instance == e.agent.ID
}

func newEnv(t *testing.T) *env {
	t.Helper()
	st := sqlitetest.NewStore(t)
	dc, err := st.EnsureDefaults(ctx, "Org", "Project")
	if err != nil {
		t.Fatal(err)
	}
	other, err := st.CreateProject(ctx, dc.Organization.ID, "Other")
	if err != nil {
		t.Fatal(err)
	}
	e := &env{t: t, st: st, paper: &drawingactionstest.Paper{}, project: dc.Project.ID, other: other.ID, replying: true, open: "call-1"}
	e.agent = e.newAgent(e.project, "painter")
	e.run = e.reply(nil)
	base, log := t.TempDir(), slog.New(slog.NewTextHandler(io.Discard, nil))
	e.context = filepath.Join(base, "context")
	d := &drawings.Service{Store: st, Events: coord.New(coord.Options{Prefix: "test:", StreamMaxLen: 5000}), ContextDir: e.context, KeepDir: filepath.Join(base, "kept"), Log: log}
	t.Cleanup(func() { d.Close(ctx) })
	e.s = &drawingactions.Service{Store: st, Drawings: d, Program: e.paper, Callers: e, ContextDir: e.context, Log: log}
	return e
}

func (e *env) newAgent(project uuid.UUID, name string) store.Agent {
	e.t.Helper()
	a, err := e.st.CreateAgentWithSettings(ctx, store.ProjectScope(project), name, "claude-code", "m", "", nil, nil, store.AgentSettings{})
	if err != nil {
		e.t.Fatal(err)
	}
	return a
}

func (e *env) as(a store.Agent, tool, input string) apitypes.DrawingActionResult {
	e.t.Helper()
	out, err := e.s.Run(ctx, drawingactions.Who{Instance: a.ID, Agent: a.ID}, tool, json.RawMessage(input))
	if err != nil {
		e.t.Fatalf("%s %s: %v", tool, input, err)
	}
	return out
}

// does runs a tool that does what it is asked, and returns its text.
func (e *env) does(tool, input string) string {
	e.t.Helper()
	out := e.as(e.agent, tool, input)
	if out.IsError || len(out.Content) == 0 || out.Content[0].Type != "text" {
		e.t.Fatalf("%s %s: %+v", tool, input, out)
	}
	return out.Content[0].Text
}

// doesNot runs a tool that says why it does not, and returns that.
func (e *env) doesNot(tool, input string) string {
	e.t.Helper()
	out := e.as(e.agent, tool, input)
	if !out.IsError || len(out.Content) != 1 || out.Content[0].Type != "text" {
		e.t.Fatalf("%s %s: %+v, want a sentence why not", tool, input, out)
	}
	return out.Content[0].Text
}

func (e *env) list(project uuid.UUID) []drawings.Drawing {
	e.t.Helper()
	list, err := e.s.Drawings.List(ctx, &project)
	if err != nil {
		e.t.Fatal(err)
	}
	return list
}

// drawing makes a drawing as the person does.
func (e *env) drawing(project uuid.UUID, name string, elements ...string) drawings.Drawing {
	e.t.Helper()
	d, err := e.s.Drawings.Create(ctx, project, drawings.Person(), drawings.Input{Name: name})
	if err != nil {
		e.t.Fatal(err)
	}
	e.person(d.ID, elements...)
	return d
}

// person changes elements of a drawing in the console.
func (e *env) person(id uuid.UUID, elements ...string) {
	e.t.Helper()
	if len(elements) == 0 {
		return
	}
	c := drawings.Change{ClientID: "window"}
	for _, raw := range elements {
		c.Elements = append(c.Elements, json.RawMessage(raw))
	}
	if out, err := e.s.Drawings.Apply(ctx, id, drawings.Person(), c); err != nil || len(out.Outdated) > 0 {
		e.t.Fatalf("the person's change: %+v %v", out, err)
	}
}

func (e *env) content(id uuid.UUID) (drawings.Content, []object) {
	e.t.Helper()
	c, err := e.s.Drawings.Open(ctx, id)
	if err != nil {
		e.t.Fatal(err)
	}
	return c, drawingactionstest.Read(c.Elements)
}

func has(t *testing.T, text string, parts ...string) {
	t.Helper()
	for _, part := range parts {
		if !strings.Contains(text, part) {
			t.Errorf("%q\nhas no %q", text, part)
		}
	}
}

func hasNot(t *testing.T, text string, parts ...string) {
	t.Helper()
	for _, part := range parts {
		if strings.Contains(text, part) {
			t.Errorf("%q\nhas %q", text, part)
		}
	}
}

func box(id string, version int) string {
	return fmt.Sprintf(`{"id":%q,"type":"rectangle","x":0,"y":0,"width":10,"height":10,"version":%d,"versionNonce":%d}`, id, version, rand.Int32())
}

func TestAnAgentMakesADrawing(t *testing.T) {
	e := newEnv(t)
	text := e.does("create_drawing", `{"name":"Login [new]","elements":[{"type":"rectangle","id":"a","label":"Start"},{"type":"rectangle","id":"b"}]}`)
	list := e.list(e.project)
	if len(list) != 1 || list[0].Name != "Login [new]" || list[0].ElementCount != 3 || list[0].UpdatedBy.AgentName == nil || *list[0].UpdatedBy.AgentName != "painter" {
		t.Fatalf("made %+v", list)
	}
	has(t, text, "Login [new]", "2 elements: a, b.", "x -5, y 0, width 520.5, height 80", `![Login \[new\]](/drawings/`+list[0].ID.String()+`)`)
	_, elements := e.content(list[0].ID)
	if e := find(elements, "a-label"); e == nil || e["text"] != "Start" {
		t.Errorf("in it: %v", elements)
	}

	// The name is taken: it says which one it got.
	has(t, e.does("create_drawing", `{"name":"Login [new]"}`), "Login [new] 2", "empty")
	has(t, e.does("create_drawing", `{"name":"Flow","mermaid":"One Two"}`), "2 elements", `random0 "One", random1 "Two"`)
}

// What cannot be drawn leaves no empty drawing behind.
func TestNothingIsMadeWhenItCannotBeDrawn(t *testing.T) {
	e := newEnv(t)
	has(t, e.doesNot("create_drawing", `{"name":"Costs","mermaid":"pie"}`), "kind pie cannot be drawn as shapes")
	has(t, e.doesNot("create_drawing", `{"name":"a/b"}`), "name")
	if list := e.list(e.project); len(list) != 0 {
		t.Fatalf("made %+v", list)
	}
}

func TestTheListSaysWhichOneIsOpen(t *testing.T) {
	e := newEnv(t)
	has(t, e.does("list_drawings", `{}`), "no drawings")
	old := e.drawing(e.project, "Old", box("a", 1))
	e.drawing(e.other, "Secret")
	e.does("create_drawing", `{"name":"New"}`)
	text := e.does("list_drawings", ``)
	has(t, text, "Old", old.ID.String(), "1 element,", "by the person", "by you")
	hasNot(t, text, "Secret", "open beside")
	if strings.Index(text, "New") > strings.Index(text, "Old") {
		t.Errorf("not the last changed first: %s", text)
	}

	other := e.newAgent(e.project, "helper")
	if out := e.as(other, "list_drawings", `{}`); !strings.Contains(out.Content[0].Text, "by the Agent painter") {
		t.Errorf("another Agent sees %s", out.Content[0].Text)
	}
	if _, err := e.st.Pool.Exec(ctx, `UPDATE runs SET status = 'completed', ended_at = started_at`); err != nil {
		t.Fatal(err)
	}
	e.reply(&old.ID)
	if at := regexp.MustCompile(`(?m)^.*open beside this conversation.*$`).FindString(e.does("list_drawings", `{}`)); !strings.Contains(at, "Old") {
		t.Errorf("open is %q", at)
	}
}

// reply is one the Agent began to a message of the person, who has this drawing open.
func (e *env) reply(shown *uuid.UUID) uuid.UUID {
	e.t.Helper()
	_, run, err := e.st.InsertMessageAndRun(ctx, store.NewRun{AgentID: e.agent.ID, RunID: uuid.Must(uuid.NewV7()), Text: "look", Start: true, InstanceID: uuid.New(), ShownDrawingID: shown})
	if err != nil {
		e.t.Fatal(err)
	}
	return run.ID
}

func TestWhichDrawing(t *testing.T) {
	e := newEnv(t)
	d := e.drawing(e.project, "Login", box("a", 1))
	for _, name := range []string{"Login", "login", " Login ", d.ID.String(), "/drawings/" + d.ID.String(), "Login.excalidraw"} {
		in, _ := json.Marshal(object{"drawing": name})
		has(t, e.does("get_drawing", string(in)), `"id":"a"`)
	}
	// One of another project is like one that does not exist.
	secret := e.drawing(e.other, "Secret", box("s", 1))
	unknown := uuid.NewString()
	want := strings.ReplaceAll(e.doesNot("get_drawing", `{"drawing":"`+unknown+`"}`), unknown, "X")
	if got := strings.ReplaceAll(e.doesNot("get_drawing", `{"drawing":"`+secret.ID.String()+`"}`), secret.ID.String(), "X"); got != want {
		t.Errorf("another project's: %q, an unknown one: %q", got, want)
	}
	has(t, want, "list_drawings")
	for tool, more := range map[string]string{"get_image": ``, "rename_drawing": `,"name":"x"`, "save_picture": ``, "delete_elements": `,"all":true`, "add_elements": `,"elements":[{"type":"text","text":"x"}]`,
		"update_elements": `,"updates":[{"id":"s"}]`, "add_mermaid": `,"mermaid":"x"`} {
		has(t, e.doesNot(tool, `{"drawing":"`+secret.ID.String()+`"`+more+`}`), "no drawing")
	}
	if list := e.list(e.other); list[0].Name != "Secret" || list[0].ElementCount != 1 {
		t.Errorf("the other project's drawing is %+v", list[0])
	}
}

func TestReadingMarksWhatOthersChanged(t *testing.T) {
	e := newEnv(t)
	d := e.drawing(e.project, "Plan", box("a", 1), box("b", 1), box("c", 1))
	in := `{"drawing":"Plan"}`
	text := e.does("get_drawing", in)
	has(t, text, d.ID.String(), "3 elements", `{"id":"a","type":"rectangle"}`)
	hasNot(t, text, "changed") // it never changed it itself, so there is no "since"

	// The only element it changed is changed again by the person: that is seen too.
	e.does("update_elements", `{"drawing":"Plan","updates":[{"id":"a","x":5}]}`)
	hasNot(t, e.does("get_drawing", in), "changed")
	_, elements := e.content(d.ID)
	e.person(d.ID, box("a", int(number(find(elements, "a"), "version"))+1), strings.Replace(box("b", 2), `{`, `{"isDeleted":true,`, 1))
	text = e.does("get_drawing", in)
	has(t, text, `{"changed":true,"id":"a","type":"rectangle"}`, `{"id":"c","type":"rectangle"}`, "person", "Deleted", ": b.")

	// Another Agent has its own "since".
	other := e.as(e.newAgent(e.project, "helper"), "get_drawing", in)
	hasNot(t, other.Content[0].Text, "changed", "Deleted")
}

// What Loop Now itself draws, in a project's progress drawing, is no news; the lists name it.
func TestThePlatformIsNoNews(t *testing.T) {
	e := newEnv(t)
	d := e.drawing(e.project, "Plan", box("a", 1), box("b", 1))
	in := `{"drawing":"Plan"}`
	e.does("update_elements", `{"drawing":"Plan","updates":[{"id":"a","x":5}]}`)
	if _, err := e.s.Drawings.Apply(ctx, d.ID, drawings.Platform(), drawings.Change{Elements: []json.RawMessage{json.RawMessage(box("c", 1))}}); err != nil {
		t.Fatal(err)
	}
	hasNot(t, e.does("get_drawing", in), "changed")
	has(t, e.does("list_drawings", `{}`), "by Loop Now")
}

func TestAnAgentChangesADrawing(t *testing.T) {
	e := newEnv(t)
	d := e.drawing(e.project, "Plan", box("a", 1))
	has(t, e.does("add_elements", `{"drawing":"Plan","elements":[{"type":"rectangle","id":"b","label":"B"}],"layer":"bottom"}`), "Added 1 element", ": b.", "](/drawings/"+d.ID.String())
	has(t, e.does("add_mermaid", `{"drawing":"Plan","mermaid":"One","x":5}`), "Added 1 element", `random0 "One"`)
	has(t, e.does("update_elements", `{"drawing":"Plan","updates":[{"id":"a","x":7}]}`), "Changed 1 element", ": a.")
	has(t, e.does("delete_elements", `{"drawing":"Plan","ids":["b"]}`), "Deleted 1 element", ": b.")
	c, elements := e.content(d.ID)
	if a := find(elements, "a"); len(elements) != 3 || number(a, "x") != 7 {
		t.Errorf("the drawing has %v", elements)
	}
	if by := c.LastChanges["a"].By; by.AgentID == nil || *by.AgentID != e.agent.ID {
		t.Errorf("changed by %+v", by)
	}
	// An id that was deleted is free again.
	e.does("add_elements", `{"drawing":"Plan","elements":[{"type":"ellipse","id":"b"}]}`)
	if _, elements = e.content(d.ID); find(elements, "b") == nil {
		t.Errorf("the element that came back is not there: %v", elements)
	}
	has(t, e.does("delete_elements", `{"drawing":"Plan","all":true}`), "empty")

	e.paper.Missing = []string{"\U00013000", "\U0001F984"}
	has(t, e.does("add_elements", `{"drawing":"Plan","elements":[{"type":"text","text":"x"}]}`), "\U00013000 \U0001F984", "empty box")
	e.paper.Missing = nil
	before, _ := e.content(d.ID)
	has(t, e.doesNot("update_elements", `{"drawing":"Plan","updates":[{"id":"nobody","x":1}]}`), `no element with the id "nobody"`)
	if after, _ := e.content(d.ID); after.Revision != before.Revision {
		t.Error("something changed")
	}
}

// The person moves the very shape that an arrow is being attached to: both are there afterwards.
func TestBothChangeTheSameElement(t *testing.T) {
	e := newEnv(t)
	d := e.drawing(e.project, "Plan", box("a", 1))
	times := 0
	e.paper.Meanwhile = func() {
		if times++; times <= 3 {
			e.person(d.ID, strings.Replace(box("a", times+1), `"x":0`, fmt.Sprintf(`"x":%d`, times*10), 1))
		}
	}
	has(t, e.does("add_elements", `{"drawing":"Plan","elements":[{"type":"arrow","id":"to","start":"a"}]}`), "Added 1 element", ": to.")
	_, elements := e.content(d.ID)
	if a := find(elements, "a"); len(elements) != 2 || number(a, "x") != 30 || a["boundElements"] == nil {
		t.Fatalf("the drawing has %v", elements)
	}

	// Someone who never stops: it gives up, and half a change is none.
	e.paper.Meanwhile = func() {
		_, elements := e.content(d.ID)
		e.person(d.ID, box("a", int(number(find(elements, "a"), "version"))+1))
	}
	has(t, e.doesNot("add_elements", `{"drawing":"Plan","elements":[{"type":"arrow","id":"again","start":"a"}]}`), "at this moment")
	if _, elements = e.content(d.ID); find(elements, "again") != nil {
		t.Errorf("half of it is there: %v", elements)
	}
}

func TestSomebodyElsesElementsAreNoConflict(t *testing.T) {
	e := newEnv(t)
	d := e.drawing(e.project, "Plan", box("a", 1), box("b", 1))
	n := 0
	e.paper.Meanwhile = func() { n++; e.person(d.ID, box("b", n+1)) }
	e.does("update_elements", `{"drawing":"Plan","updates":[{"id":"a","x":9}]}`)
	if n != 1 {
		t.Errorf("drawn %d times", n)
	}
}

func TestSeeingADrawing(t *testing.T) {
	e := newEnv(t)
	d := e.drawing(e.project, "Plan")
	has(t, e.does("get_image", `{"drawing":"Plan"}`), "empty")
	if len(e.paper.Drawn) != 0 {
		t.Error("an empty drawing was drawn")
	}
	if err := e.s.Drawings.PutFile(ctx, d.ID, drawings.File{ID: "photo", MimeType: "image/png", Data: []byte("PNG")}); err != nil {
		t.Fatal(err)
	}
	e.person(d.ID, box("a", 1), `{"id":"p","type":"image","fileId":"photo","version":1}`)
	out := e.as(e.agent, "get_image", `{"drawing":"Plan","ids":["a"]}`)
	if out.IsError || len(out.Content) != 2 || out.Content[1].Type != "image" || out.Content[1].MimeType != "image/png" {
		t.Fatalf("got %+v", out)
	}
	if o := e.paper.Drawn[0]; !o.PNG || !slices.Equal(o.IDs, []string{"a"}) || o.MaxSize == 0 || o.MaxSize > 2000 {
		t.Errorf("asked for %+v", o)
	}
	var file struct{ ID, MimeType, DataURL string }
	if err := json.Unmarshal(e.paper.Files["photo"], &file); err != nil || file.ID != "photo" || file.MimeType != "image/png" || file.DataURL != "data:image/png;base64,UE5H" {
		t.Errorf("its picture is %+v %v", file, err)
	}
	// The run record keeps the picture with the call, also of a CLI that says no id of its own.
	images, err := e.st.RunToolImages(ctx, e.run)
	if err != nil || len(images) != 1 || images[0].ToolCallID != "call-1" {
		t.Fatalf("kept %+v %v", images, err)
	}
	if _, kept, err := e.st.ToolImageData(ctx, images[0].ID); err != nil || base64.StdEncoding.EncodeToString(kept) != out.Content[1].Data {
		t.Errorf("kept another picture: %v", err)
	}
	has(t, e.doesNot("get_image", `{"drawing":"Plan","ids":["nobody"]}`), `no element with the id "nobody"`)
}

func TestRenaming(t *testing.T) {
	e := newEnv(t)
	d := e.drawing(e.project, "Plan")
	e.drawing(e.project, "Taken")
	has(t, e.does("rename_drawing", `{"drawing":"Plan","name":"Login"}`), "Login", "![Login](/drawings/"+d.ID.String()+")")
	has(t, e.doesNot("rename_drawing", `{"drawing":"Login","name":"Taken"}`), "has this name")
	has(t, e.doesNot("rename_drawing", `{"drawing":"Login","name":"a/b"}`), "name")
}

func TestSavingAPicture(t *testing.T) {
	e := newEnv(t)
	e.drawing(e.project, "Plan")
	has(t, e.doesNot("save_picture", `{"drawing":"Plan"}`), "empty")
	e.does("add_elements", `{"drawing":"Plan","elements":[{"type":"rectangle","id":"a"}]}`)
	folder := filepath.Join(e.context, "projects", e.project.String(), "pictures")
	has(t, e.does("save_picture", `{"drawing":"Plan"}`), filepath.Join(folder, "Plan.png"))
	// What is there stays.
	has(t, e.does("save_picture", `{"drawing":"Plan","dark":true,"transparent":true}`), filepath.Join(folder, "Plan 2.png"))
	has(t, e.does("save_picture", `{"drawing":"Plan","format":"svg"}`), filepath.Join(folder, "Plan.svg"))
	if data, err := os.ReadFile(filepath.Join(folder, "Plan.svg")); err != nil || string(data) != "<svg>1 dark false</svg>" {
		t.Errorf("the file has %q %v", data, err)
	}
	if o := e.paper.Drawn; !o[0].PNG || o[0].Scale != 2 || !o[1].Dark || !o[1].Transparent || o[2].PNG {
		t.Errorf("asked for %+v", o)
	}

	// A folder that is a link leads elsewhere, and one that cannot be written says so.
	if err := os.RemoveAll(folder); err != nil {
		t.Fatal(err)
	}
	elsewhere := t.TempDir()
	if err := os.Symlink(elsewhere, folder); err != nil {
		t.Fatal(err)
	}
	has(t, e.doesNot("save_picture", `{"drawing":"Plan"}`), "pictures")
	if list, _ := os.ReadDir(elsewhere); len(list) != 0 {
		t.Errorf("written outside the project's folder: %v", list)
	}
	_ = os.Remove(folder)
	if err := os.WriteFile(folder, nil, 0o600); err != nil {
		t.Fatal(err)
	}
	has(t, e.doesNot("save_picture", `{"drawing":"Plan"}`), "pictures")
}

func TestTheRecordSaysWhatACallDid(t *testing.T) {
	e := newEnv(t)
	d := e.drawing(e.project, "Plan")
	last := func() apitypes.ToolDrawing {
		t.Helper()
		if len(e.events) == 0 {
			t.Fatal("nothing was recorded")
		}
		ev := e.events[len(e.events)-1]
		got, ok := drawingactions.ToolDrawingOf(ev.data)
		if ev.typ != drawingactions.EventTool || ev.data["toolCallId"] != e.open || !ok {
			t.Fatalf("recorded %+v", ev)
		}
		return got
	}
	want := func(tool string, id *uuid.UUID, name string, count int) {
		t.Helper()
		got := last()
		if got.Tool != tool || (id == nil) != (got.DrawingID == nil) || (id != nil && *got.DrawingID != *id) || (id != nil && *got.Name != name) ||
			(count < 0) != (got.Count == nil) || (count >= 0 && *got.Count != count) {
			t.Errorf("recorded %s of %v, count %v", got.Tool, got.DrawingID, got.Count)
		}
	}
	e.does("add_elements", `{"drawing":"Plan","elements":[{"type":"rectangle","id":"a","label":"A"},{"type":"rectangle","id":"b"}]}`)
	want("add_elements", &d.ID, "Plan", 2)
	e.does("delete_elements", `{"drawing":"Plan","ids":["a"]}`)
	want("delete_elements", &d.ID, "Plan", 1)
	e.does("rename_drawing", `{"drawing":"Plan","name":"Login"}`)
	want("rename_drawing", &d.ID, "Login", -1)
	e.does("list_drawings", `{}`)
	want("list_drawings", nil, "", -1)
	e.doesNot("update_elements", `{"drawing":"Login","updates":[{"id":"gone"}]}`)
	want("update_elements", &d.ID, "Login", -1)
	e.doesNot("get_drawing", `{"drawing":"nothing"}`)
	want("get_drawing", nil, "", -1)

	// Without a reply, or without knowing which of its calls it is, nothing can be recorded, and the tool works.
	n := len(e.events)
	e.open = ""
	e.does("list_drawings", `{}`)
	e.open, e.replying = "call-1", false
	e.does("list_drawings", `{}`)
	if len(e.events) != n {
		t.Errorf("recorded %+v", e.events[n:])
	}
}

func TestWhatGoesWrongIsASentence(t *testing.T) {
	e := newEnv(t)
	d := e.drawing(e.project, "Plan", box("a", 1))
	in := `{"drawing":"Plan","updates":[{"id":"a","x":1}]}`
	e.paper.Fail = drawinghelper.ErrTooLong
	has(t, e.doesNot("update_elements", in), "took too long")
	e.paper.Fail = errors.New("the drawing program failed: TypeError: x\n    at f (/main.js:1:2)")
	text := e.doesNot("get_image", `{"drawing":"Plan"}`)
	has(t, text, "TypeError")
	hasNot(t, text, "main.js")
	e.paper.Fail = nil

	if err := os.WriteFile(filepath.Join(e.context, "projects", e.project.String(), "drawings", "Plan.excalidraw"), []byte("not a drawing"), 0o600); err != nil {
		t.Fatal(err)
	}
	for tool, more := range map[string]string{"get_drawing": ``, "get_image": ``, "delete_elements": `,"all":true`} {
		has(t, e.doesNot(tool, `{"drawing":"`+d.ID.String()+`"`+more+`}`), "cannot be read")
	}
	has(t, e.does("list_drawings", `{}`), "cannot be read")

	gone, cancel := context.WithCancel(ctx)
	cancel()
	if _, err := e.s.Run(gone, drawingactions.Who{Instance: e.agent.ID, Agent: e.agent.ID}, "list_drawings", nil); err == nil {
		t.Error("an answer for one who has gone")
	}
}

func TestWhoHasNoDrawings(t *testing.T) {
	e := newEnv(t)
	platform, err := e.st.CreateAgentWithSettings(ctx, store.PlatformScope(), "platform", "claude-code", "m", "", nil, nil, store.AgentSettings{})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := e.s.Run(ctx, drawingactions.Who{Instance: platform.ID, Agent: platform.ID}, "list_drawings", nil); !apperr.Is(err, apperr.CodeForbidden) {
		t.Errorf("a platform Agent: %v", err)
	}
	for tool, input := range map[string]string{"erase": `{}`, "get_drawing": `{}`} {
		if _, err := e.s.Run(ctx, drawingactions.Who{Instance: e.agent.ID, Agent: e.agent.ID}, tool, json.RawMessage(input)); !apperr.Is(err, apperr.CodeValidationFailed) {
			t.Errorf("%s %s: %v", tool, input, err)
		}
	}
}

func TestTheLineAboutTheOpenDrawing(t *testing.T) {
	e := newEnv(t)
	d, secret := e.drawing(e.project, "Plan"), e.drawing(e.other, "Secret")
	note := e.s.ShownNote(ctx, e.agent.ID, d.ID)
	has(t, note, "Plan", "/drawings/"+d.ID.String())
	hasNot(t, note, "\n")
	for _, id := range []uuid.UUID{secret.ID, uuid.New()} {
		if note := e.s.ShownNote(ctx, e.agent.ID, id); note != "" {
			t.Errorf("says %q", note)
		}
	}
}

// Elements by the thousand: what is said stays readable for a model.
func TestALargeDrawingIsNotSaidWhole(t *testing.T) {
	e := newEnv(t)
	var many []string
	for i := range 3000 {
		many = append(many, box(fmt.Sprintf("element-%04d", i), 1))
	}
	d := e.drawing(e.project, "Plan", many...)
	e.does("update_elements", `{"drawing":"Plan","updates":[{"id":"element-0000","x":1}]}`)
	e.person(d.ID, box("element-2999", 2))
	text := e.does("get_drawing", `{"drawing":"Plan"}`)
	if len(text) > 80<<10 {
		t.Errorf("%d bytes", len(text))
	}
	has(t, text, "3000 elements", `{"changed":true,"id":"element-2999"`, "not listed")
	if text := e.does("delete_elements", `{"drawing":"Plan","all":true}`); len(text) > 8<<10 {
		t.Errorf("%d bytes for the ids", len(text))
	}
}
