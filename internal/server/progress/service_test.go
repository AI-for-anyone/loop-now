package progress

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"maps"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"

	"loop-now/internal/server/apperr"
	"loop-now/internal/server/coord"
	"loop-now/internal/server/db"
	"loop-now/internal/server/drawings"
	"loop-now/internal/server/store"
	"loop-now/internal/server/taskmodel"
	"loop-now/internal/server/workflow"
	"loop-now/internal/testutil/sqlitetest"
)

var ctx = context.Background()

// env is a project with tasks in a real database and its drawings in real files.
type env struct {
	t       testing.TB
	st      *store.Store
	d       *drawings.Service
	s       *Service
	project uuid.UUID
	agent   uuid.UUID
	dir     string
	number  int64
	ahead   time.Duration
}

func newEnv(t testing.TB) *env {
	t.Helper()
	return newEnvIn(t, sqlitetest.NewStore(t), t.TempDir())
}

func newEnvIn(t testing.TB, st *store.Store, dir string) *env {
	t.Helper()
	dc, err := st.EnsureDefaults(ctx, "Default org", "notes-app")
	if err != nil {
		t.Fatal(err)
	}
	e := &env{t: t, st: st, project: dc.Project.ID, dir: dir}
	e.d = &drawings.Service{Store: st, Events: coord.New(coord.Options{Prefix: "test:", StreamMaxLen: 5000}), ContextDir: filepath.Join(dir, "context"), KeepDir: filepath.Join(dir, "platform", "drawings"), Now: e.now}
	t.Cleanup(func() { e.d.Close(ctx) })
	e.restart()
	return e
}

func (e *env) now() time.Time { return time.Now().Add(e.ahead) }

// restart is a new Service that knows only what was saved. Nothing looks by itself; look does.
func (e *env) restart() {
	e.s = &Service{Store: e.st, Drawings: e.d, Now: e.now, ctx: ctx}
	e.d.CameBack = nil
}

func (e *env) look() {
	e.t.Helper()
	if err := e.s.with(ctx, e.project, func(b *board) error { return b.follow(ctx, false) }); err != nil {
		e.t.Fatal(err)
	}
}

func (e *env) exec(sql string, args ...any) {
	e.t.Helper()
	if _, err := e.st.Pool.Exec(ctx, sql, args...); err != nil {
		e.t.Fatalf("%s: %v", sql, err)
	}
}

// task adds a task that is at the first of its three steps.
func (e *env) task(title string, more ...func(*taskmodel.Record)) taskmodel.Record {
	e.t.Helper()
	e.number++
	node := taskmodel.NodeRun{ID: uuid.New(), StepID: "build", Status: "running"}
	r := taskmodel.Record{View: taskmodel.Detail{Nodes: []taskmodel.NodeRun{node},
		Workflow: workflow.Definition{StartStepID: "build", Steps: []workflow.Step{{ID: "build", Title: "Build it"}, {ID: "check", Title: "Check it"}, {ID: "merge", Title: "Merge it"}}}}}
	r.View.Task = taskmodel.Summary{ID: uuid.New(), ProjectID: e.project, Number: e.number, Title: title, Status: "running", Version: 1, CreatedAt: time.Now().UTC(), UpdatedAt: time.Now().UTC(),
		CurrentNodes: []taskmodel.CurrentNode{{NodeRunID: node.ID, StepID: "build", StepTitle: "Build it"}}}
	for _, m := range more {
		m(&r)
	}
	e.write(r, true)
	return r
}

func (e *env) write(r taskmodel.Record, new bool) {
	e.t.Helper()
	raw, err := json.Marshal(r)
	if err != nil {
		e.t.Fatal(err)
	}
	t := r.View.Task
	if new {
		e.exec(`INSERT INTO task_records(id,project_id,status,document,version,created_at,updated_at,ended_at) VALUES($1,$2,$3,$4,$5,$6,$6,$7)`, t.ID, e.project, t.Status, json.RawMessage(raw), t.Version, t.CreatedAt, t.EndedAt)
		return
	}
	e.exec(`UPDATE task_records SET status=$2, document=$3, ended_at=$4 WHERE id=$1`, t.ID, t.Status, json.RawMessage(raw), t.EndedAt)
}

func (e *env) finish(r taskmodel.Record) {
	e.t.Helper()
	at := e.now().UTC()
	r.View.Task.Status, r.View.Task.EndedAt, r.View.Task.CurrentNodes = "completed", &at, nil
	e.write(r, false)
}

func (e *env) drawing() *store.Drawing {
	e.t.Helper()
	d, ok, err := e.st.ProgressDrawing(ctx, e.project)
	if err != nil {
		e.t.Fatal(err)
	}
	if !ok || d.DeletedAt != nil {
		return nil
	}
	return &d
}

func (e *env) content() drawings.Content {
	e.t.Helper()
	d := e.drawing()
	if d == nil {
		e.t.Fatal("there is no progress drawing")
	}
	c, err := e.d.Open(ctx, d.ID)
	if err != nil {
		e.t.Fatal(err)
	}
	return c
}

func (e *env) element(id string) *element {
	e.t.Helper()
	p, err := readPage(e.content(), e.now())
	if err != nil {
		e.t.Fatal(err)
	}
	return p.alive(id)
}

func (e *env) wantSays(id, want string) {
	e.t.Helper()
	got := ""
	if el := e.element(id); el != nil {
		got = el.text("text")
	}
	if got != want {
		e.t.Errorf("%s says %q, want %q", id, got, want)
	}
}

// change changes an element as a person's window does.
func (e *env) change(id string, fields values) {
	e.t.Helper()
	el := e.element(id)
	if el == nil {
		el = &element{f: values{"id": id, "version": 0.0, "isDeleted": false, "groupIds": []any{}}}
	}
	for name, v := range fields {
		el.f[name] = v
	}
	el.f["version"], el.f["versionNonce"] = el.number("version")+1, 1.0
	if _, err := e.d.Apply(ctx, e.drawing().ID, drawings.Person(), drawings.Change{ClientID: "w", Elements: []json.RawMessage{encode(el.f)}}); err != nil {
		e.t.Fatal(err)
	}
}

func (e *env) state() *state {
	e.t.Helper()
	raw, err := e.st.ProjectProgress(ctx, e.project)
	if err != nil {
		e.t.Fatal(err)
	}
	st, err := parseState(raw)
	if err != nil {
		e.t.Fatal(err)
	}
	return st
}

func (e *env) all() []drawings.Drawing {
	e.t.Helper()
	list, err := e.d.List(ctx, &e.project)
	if err != nil {
		e.t.Fatal(err)
	}
	return list
}

// It is there with the first task, and quiet as long as nothing changes.
func TestMadeWithTheFirstTask(t *testing.T) {
	t.Parallel()
	e := newEnv(t)
	e.look()
	if e.drawing() != nil || len(e.all()) != 0 {
		t.Fatal("a project without tasks has a progress drawing")
	}
	r := e.task("Night mode")
	e.look()
	list := e.all()
	if len(list) != 1 || list[0].Name != "Progress" || !list[0].Progress || list[0].UpdatedBy.Kind != drawings.ActorPlatform {
		t.Fatalf("the drawings: %+v", list)
	}
	e.wantSays("progress-words-task-1", "#1 Night mode")
	e.wantSays("progress-step-task-1", "0/3 · Build it")
	raw, _ := e.st.ProjectProgress(ctx, e.project)
	e.ahead = time.Hour
	e.look()
	e.restart()
	e.look()
	if again, _ := e.st.ProjectProgress(ctx, e.project); string(again) != string(raw) || e.drawing().Revision != 1 {
		t.Errorf("nothing was new, but the drawing has revision %d", e.drawing().Revision)
	}
	e.finish(r)
	e.look()
	if el := e.element("progress-task-1"); el.text("backgroundColor") != lookDone.fill || el.number("x") != 0 {
		t.Errorf("the finished card is %v", el.f)
	}
	if e.drawing().Revision != 2 {
		t.Errorf("one change made revision %d", e.drawing().Revision)
	}
}

// Finished tasks alone make none; a project that has tasks already gets it when one is under way.
func TestNotMadeForThePast(t *testing.T) {
	t.Parallel()
	e := newEnv(t)
	for range 25 {
		e.finish(e.task("Done long ago"))
	}
	e.look()
	if e.drawing() != nil {
		t.Fatal("there is one")
	}
	e.task("New")
	e.look()
	finished := 0
	for _, raw := range e.content().Elements {
		if strings.Contains(string(raw), lookDone.fill) {
			finished++
		}
	}
	if finished != mostDone {
		t.Errorf("%d finished cards, want %d", finished, mostDone)
	}
	e.ahead = keepDone + time.Hour
	e.task("Another")
	e.look()
	if e.element("progress-task-20") != nil || e.element("progress-task-26") == nil {
		t.Error("finished cards of more than a week ago are still there")
	}
}

// Without any card yet the rows the Manager named say which language it is. check-english: zh (a Chinese row)
func TestChineseRowsWithoutCards(t *testing.T) {
	t.Parallel()
	e := newEnv(t)
	e.set(`{"rows":[{"id":"r","title":"外观"}],"create":true}`)
	if name := e.all()[0].Name; name != "进度" {
		t.Errorf("its name is %q", name)
	}
}

// check-english: zh (the name of the drawing in a Chinese project)
func TestChineseName(t *testing.T) {
	t.Parallel()
	e := newEnv(t)
	e.task("夜间模式的颜色")
	e.look()
	if name := e.all()[0].Name; name != "进度" {
		t.Errorf("its name is %q", name)
	}
}

func TestDeletedIsNotMadeAgain(t *testing.T) {
	t.Parallel()
	e := newEnv(t)
	e.task("One")
	e.look()
	e.change("progress-words-task-1", values{"text": "#1 First", "originalText": "#1 First"})
	id := e.drawing().ID
	if err := e.d.Remove(ctx, id); err != nil {
		t.Fatal(err)
	}
	row := "Later"
	e.task("Two", func(r *taskmodel.Record) { r.Progress = &taskmodel.ProgressInput{Row: &row} })
	e.look()
	e.restart()
	e.look()
	if len(e.all()) != 0 {
		t.Fatal("it is there again")
	}
	if _, err := e.d.Undelete(ctx, id); err != nil {
		t.Fatal(err)
	}
	e.look()
	if e.element("progress-task-2") == nil || e.element("progress-task-1") == nil {
		t.Error("it came back and is not up to date")
	}
	e.wantSays("progress-words-task-1", "#1 First")

	if err := e.d.Remove(ctx, id); err != nil {
		t.Fatal(err)
	}
	made, err := e.s.Make(ctx, e.project)
	if err != nil {
		t.Fatal(err)
	}
	if again, err := e.s.Make(ctx, e.project); err != nil || again != made || made == id {
		t.Errorf("made %v, then %v (%v); the old one was %v", made, again, err, id)
	}
	e.wantSays("progress-words-task-1", "#1 First")
	e.wantSays("progress-row-row-1", "Later")
	// The old one comes back as an ordinary drawing.
	if d, err := e.d.Undelete(ctx, id); err != nil || d.Progress {
		t.Errorf("the old one: %+v, %v", d, err)
	}
}

// A person throws out everything of the platform's: the drawing is an ordinary one from then on.
func TestLeftAlone(t *testing.T) {
	t.Parallel()
	e := newEnv(t)
	e.task("One")
	e.look()
	e.change("mine", values{"type": "rectangle", "x": 0.0, "y": 900.0, "width": 10.0, "height": 10.0})
	for _, raw := range e.content().Elements {
		var f values
		_ = json.Unmarshal(raw, &f)
		if id := f["id"].(string); id != "mine" {
			e.change(id, values{"isDeleted": true})
		}
	}
	revision := e.content().Revision
	e.task("Two")
	e.look()
	e.task("Three")
	e.look()
	if list := e.all(); len(list) != 1 || list[0].Progress {
		t.Fatalf("the drawings: %+v", list)
	}
	if c, _ := e.d.Open(ctx, e.all()[0].ID); c.Revision != revision {
		t.Error("the platform went on drawing in it")
	}
}

func TestWhatCardsSayOfTasks(t *testing.T) {
	t.Parallel()
	e := newEnv(t)
	agent, err := e.st.CreateAgent(ctx, store.Scope{ProjectID: e.project}, "worker", "test", "m", "")
	if err != nil {
		t.Fatal(err)
	}
	reason, code := "The tests fail\nin many places", taskmodel.ReasonServerRestarted
	e.task("Preparing", func(r *taskmodel.Record) { r.View.Task.Status = "preparing"; r.View.Task.CurrentNodes = nil })
	e.task("Two at once", func(r *taskmodel.Record) {
		r.View.Task.CurrentNodes = append(r.View.Task.CurrentNodes, taskmodel.CurrentNode{NodeRunID: uuid.New(), StepID: "check", StepTitle: "Check it"})
	})
	e.task("Stuck", func(r *taskmodel.Record) { r.View.Task.Status, r.View.Task.Reason = "blocked", &reason })
	e.task("Restarted", func(r *taskmodel.Record) {
		r.View.Task.Status, r.View.Task.Reason, r.View.Task.ReasonCode = "blocked", &reason, &code
	})
	waits := func(title string, ask func(task, runtime uuid.UUID)) taskmodel.Record {
		r := e.task(title, func(r *taskmodel.Record) { r.View.Task.Status = "waiting" })
		runtime := uuid.New()
		e.exec(`INSERT INTO task_instances(id,task_id,agent_id,agent_name,snapshot,snapshot_sha,sources) VALUES($1,$2,$3,'worker',$4,$5,'[]')`, runtime, r.View.Task.ID, agent.ID, []byte("{}"), strings.Repeat("0", 64))
		ask(r.View.Task.ID, runtime)
		return r
	}
	question := func(to string) func(task, runtime uuid.UUID) {
		return func(_, runtime uuid.UUID) {
			id := uuid.New()
			var agentTo, busy any
			if to == "agent" {
				agentTo, busy = agent.ID, "queue"
			}
			e.exec(`INSERT INTO inbox_messages(id,thread_id,from_kind,from_agent_id,from_runtime_id,to_kind,to_agent_id,when_busy,text) VALUES($1,$1,'agent',$2,$3,$4,$5,$6,$7)`, id, agent.ID, runtime, to, agentTo, busy, "\nWhich one?\nMore about it")
			e.exec(`INSERT INTO inbox_questions(message_id,options,expires_at) VALUES($1,'["A"]',$2)`, id, time.Now().Add(time.Hour))
		}
	}
	waits("Asks", question("console"))
	waits("Asks another Agent", question("agent"))
	e.look()
	for id, want := range map[string]string{"1": "Getting ready", "2": "0/3 · Build it, Check it", "3": "Stuck · The tests fail", "4": "Stuck · Build it", "5": "Waiting for you · Which one?", "6": "0/3 · Build it"} {
		e.wantSays("progress-step-task-"+id, want)
	}
	e.exec(`UPDATE inbox_questions SET state='expired'`)
	e.look()
	e.wantSays("progress-step-task-5", "0/3 · Build it")
}

// What the Manager says about the card when it makes the task.
func TestHearsTheManager(t *testing.T) {
	t.Parallel()
	e := newEnv(t)
	e.set(`{"rows":[{"id":"a","title":"Left side"}],"cards":[{"id":"later","text":"Night mode","row":"a"}]}`)
	progress := func(row, text, card string) func(*taskmodel.Record) {
		return func(r *taskmodel.Record) {
			r.Progress = &taskmodel.ProgressInput{}
			for value, field := range map[string]**string{row: &r.Progress.Row, text: &r.Progress.Text, card: &r.Progress.Card} {
				if value != "" {
					*field = &value
				}
			}
		}
	}
	e.task("Implement the night mode", progress("", "", "later"))
	e.task("Two", progress("Website", "The second one", ""))
	e.task("Three", progress("Left side", "", ""))
	e.task("Four", progress("", "", "unknown"))
	e.look()
	e.wantSays("progress-words-plan-1", "#1 Night mode")
	e.wantSays("progress-words-task-2", "#2 The second one")
	e.wantSays("progress-words-task-3", "#3 Three")
	e.wantSays("progress-words-task-4", "#4 Four")
	st := e.state()
	var rows []string
	for _, r := range st.Rows {
		rows = append(rows, r.Title)
	}
	if !slices.Equal(rows, []string{"Left side", "Website"}) {
		t.Errorf("the rows: %v", rows)
	}
	if c := st.cardByID("later"); c.Task != 1 || c.Row != "a" {
		t.Errorf("the planned card: %+v", c)
	}
	if one, three := e.element("progress-plan-1"), e.element("progress-task-3"); one.number("x") != three.number("x") || three.number("y") < one.number("y") {
		t.Error("the planned card does not stand with the others that are under way")
	}
}

// A planned card whose task was cancelled is free for the next one.
func TestPlannedCardOfACancelledTask(t *testing.T) {
	t.Parallel()
	e := newEnv(t)
	e.set(`{"rows":[{"id":"a","title":"Left side"}],"cards":[{"id":"later","text":"Night mode","row":"a"}]}`)
	later := func(r *taskmodel.Record) { r.Progress = &taskmodel.ProgressInput{Card: new("later")} }
	first := e.task("Implement it", later)
	e.look()
	e.wantSays("progress-words-plan-1", "#1 Night mode")
	at := e.now().UTC()
	first.View.Task.Status, first.View.Task.EndedAt, first.View.Task.CurrentNodes = "cancelled", &at, nil
	e.write(first, false)
	second := e.task("Implement it again", later)
	e.look()
	e.wantSays("progress-words-plan-1", "#2 Night mode")
	custom, _ := e.element("progress-plan-1").f["customData"].(map[string]any)["loopNow"].(map[string]any)
	if custom["task"] != second.View.Task.ID.String() {
		t.Errorf("customData: %v", custom)
	}
	if e.element("progress-words-task-2") != nil {
		t.Error("the task has a second card")
	}
}

// What the Manager says about the card is checked when the task is made.
func TestCheckInput(t *testing.T) {
	t.Parallel()
	e := newEnv(t)
	rows := make([]string, mostRows-1)
	for i := range rows {
		rows[i] = fmt.Sprintf(`{"id":"r%d","title":"Row %d"}`, i, i)
	}
	e.set(`{"rows":[` + strings.Join(rows, ",") + `],"cards":[{"id":"free","text":"One"},{"id":"taken","text":"Two"},{"id":"cancelled","text":"Three"}]}`)
	e.task("Takes it", func(r *taskmodel.Record) { r.Progress = &taskmodel.ProgressInput{Card: new("taken")} })
	cancelled := e.task("Cancelled", func(r *taskmodel.Record) { r.Progress = &taskmodel.ProgressInput{Card: new("cancelled")} })
	e.look()
	at := e.now().UTC()
	cancelled.View.Task.Status, cancelled.View.Task.EndedAt = "cancelled", &at
	e.write(cancelled, false)

	check := func(row, words, card *string) (*taskmodel.ProgressInput, error) {
		in := &taskmodel.ProgressInput{Row: row, Text: words, Card: card}
		var out *taskmodel.ProgressInput
		err := e.st.Pool.InTx(ctx, func(tx *db.Tx) (err error) {
			out, err = CheckInput(ctx, tx, e.project, in)
			return err
		})
		return out, err
	}
	if out, err := check(new(" A  new\nrow "), new("  Some words "), new(" free ")); err != nil || *out.Row != "A new row" || *out.Text != "Some words" || *out.Card != "free" {
		t.Errorf("a good one: %+v, %v", out, err)
	}
	for _, card := range []string{"cancelled", "free"} {
		if _, err := check(nil, nil, &card); err != nil {
			t.Errorf("%s: %v", card, err)
		}
	}
	if _, err := check(new("Row 3"), nil, nil); err != nil {
		t.Error(err)
	}
	e.set(`{"cards":[{"id":"free","row":"The last one"}]}`)
	for name, c := range map[string]struct {
		row, words, card *string
		field, says      string
	}{
		"unknown card":  {card: new("nothing"), field: "progress.card", says: "no planned card"},
		"taken card":    {card: new("taken"), field: "progress.card", says: "#1"},
		"empty card":    {card: new(" "), field: "progress.card", says: "empty"},
		"empty text":    {words: new(""), field: "progress.text", says: "empty"},
		"empty row":     {row: new("\n"), field: "progress.row", says: "empty"},
		"long text":     {words: new(strings.Repeat("a", 201)), field: "progress.text", says: "200"},
		"long row":      {row: new(strings.Repeat("a", 61)), field: "progress.row", says: "60"},
		"too many rows": {row: new("One more"), field: "progress.row", says: "30"},
	} {
		_, err := check(c.row, c.words, c.card)
		var problem *apperr.Error
		if !errors.As(err, &problem) || len(problem.Fields) != 1 || problem.Fields[0].Field != c.field || !strings.Contains(problem.Message, c.says) {
			t.Errorf("%s: %v", name, err)
		}
	}
	if out, err := CheckInput(ctx, nil, e.project, nil); out != nil || err != nil {
		t.Errorf("nothing said: %v, %v", out, err)
	}
}

func (e *env) set(change string) *Address {
	e.t.Helper()
	d, err := e.s.Set(ctx, e.project, []byte(change))
	if err != nil {
		e.t.Fatal(err)
	}
	return d
}

func (e *env) board() Board {
	e.t.Helper()
	b, err := e.s.Board(ctx, e.project)
	if err != nil {
		e.t.Fatal(err)
	}
	return b
}

func TestSetAndBoard(t *testing.T) {
	t.Parallel()
	e := newEnv(t)
	if b := e.board(); b.Drawing != nil || b.Title != "notes-app progress" || len(b.Columns) != 3 || b.Cards == nil || b.Notes == nil || b.Rows == nil {
		t.Errorf("without a drawing: %+v", b)
	}
	one, two := e.task("One"), e.task("Two")
	e.finish(one)
	d := e.set(`{"title":"The board","note":"For Monday","columns":[{"id":"released","title":"Released"},{"id":"doing","title":"Now"}],
		"rows":[{"id":"a","title":"Left side"},{"id":"b","title":"Website"}],
		"cards":[{"task":2,"text":"The second","row":"Website"},{"id":"later","text":"Later","row":"a"},{"id":"soon","text":"Soon","row":"New"}],
		"move":[{"from":"done","to":"released"}]}`)
	if d == nil || d.ID != e.drawing().ID || d.Address != "/drawings/"+d.ID.String() || d.Name != "Progress" {
		t.Errorf("the drawing: %+v", d)
	}
	e.wantSays("progress-title", "The board")
	e.wantSays("progress-heading-doing", "Now")
	e.wantSays("progress-heading-released", "Released")
	e.wantSays("progress-words-task-2", "#2 The second")
	e.wantSays("progress-words-plan-1", "Later")
	if el := e.element("progress-task-1"); el.text("backgroundColor") != lookOwn.fill {
		t.Error("the finished card was not moved to the released ones")
	}
	// Someone writes beside a card, moves one and deletes another.
	card := e.element("progress-plan-1").place()
	e.change("note", values{"type": "text", "x": card.left + 20, "y": card.bottom + 4, "width": 80.0, "height": 20.0, "text": "this first\nplease", "originalText": "this first please"})
	e.change("far", values{"type": "text", "x": card.left, "y": -300.0, "width": 80.0, "height": 20.0, "text": "outside", "originalText": "outside"})
	e.change("progress-task-2", values{"x": e.element("progress-task-2").number("x") + 5})
	e.change("progress-plan-2", values{"isDeleted": true})
	b := e.board()
	if b.Title != "The board" || b.Note != "For Monday" || b.Language != "en" {
		t.Errorf("the board: %+v", b)
	}
	if want := []Heading{{"released", "Released"}, {"done", "Done"}, {"doing", "Now"}, {"next", "Next"}}; !slices.Equal(b.Columns, want) {
		t.Errorf("columns: %v", b.Columns)
	}
	if len(b.Rows) != 3 || b.Rows[2].Title != "New" {
		t.Errorf("rows: %v", b.Rows)
	}
	cards := map[string]Card{}
	for _, c := range b.Cards {
		cards[c.Text] = c
	}
	if c := cards["One"]; c.Task == nil || *c.Task != 1 || *c.TaskID != one.View.Task.ID || c.State != "done" || c.Column != "released" || c.Row != nil || c.ID != nil {
		t.Errorf("the first: %+v", c)
	}
	if c := cards["The second"]; *c.Task != 2 || *c.TaskID != two.View.Task.ID || c.State != "doing" || c.Column != "doing" || *c.Row != "b" || !c.Moved || c.Deleted {
		t.Errorf("the second: %+v", c)
	}
	if c := cards["Later"]; *c.ID != "later" || c.Task != nil || c.State != "planned" || c.Column != "next" || c.Deleted || c.Hidden {
		t.Errorf("the planned one: %+v", c)
	}
	if !cards["Soon"].Deleted {
		t.Errorf("the deleted one: %+v", cards["Soon"])
	}
	if len(b.Notes) != 2 {
		t.Fatalf("notes: %+v", b.Notes)
	}
	if n := b.Notes[0]; n.Text != "outside" || n.Card != nil || n.Row != nil || n.Column != nil {
		t.Errorf("the note outside: %+v", n)
	}
	if n := b.Notes[1]; n.Text != "this first please" || n.By.Kind != drawings.ActorPerson || *n.Card != "later" || n.Task != nil || *n.Row != "a" || *n.Column != "next" {
		t.Errorf("the note: %+v", n)
	}

	// The Manager puts the deleted one back, and moves its own.
	e.set(`{"cards":[{"id":"soon","hidden":false},{"task":2,"row":"a"},{"id":"later","remove":true}],"language":"zh"}`)
	if e.element("progress-plan-2") == nil || e.element("progress-plan-1") != nil {
		t.Error("the planned cards are not as the Manager said")
	}
	if b := e.board(); b.Language != "zh" || slices.ContainsFunc(b.Cards, func(c Card) bool { return c.Moved }) {
		t.Errorf("the board: %+v", b)
	}
	e.set(`{"title":"","columns":[{"id":"doing","title":""}],"language":"auto","rows":[],"cards":[{"task":2,"text":""}]}`)
	e.wantSays("progress-title", "notes-app progress")
	e.wantSays("progress-heading-doing", "In progress (1 task)")
	e.wantSays("progress-words-task-2", "#2 Two")
	if el := e.element("progress-task-1"); el.text("backgroundColor") != lookDone.fill {
		t.Error("its column is gone and the card does not stand with the finished ones")
	}
}

func TestSetWhenThereIsNone(t *testing.T) {
	t.Parallel()
	e := newEnv(t)
	if d := e.set(`{"cards":[{"id":"later","text":"Later"}]}`); d == nil || e.element("progress-plan-1") == nil {
		t.Fatal("it was never made, and is not made now")
	}
	if err := e.d.Remove(ctx, e.drawing().ID); err != nil {
		t.Fatal(err)
	}
	if d := e.set(`{"cards":[{"id":"soon","text":"Soon"}]}`); d != nil || e.drawing() != nil {
		t.Error("a deleted one was made again")
	}
	if d := e.set(`{"create":true}`); d == nil || e.element("progress-plan-2") == nil || e.element("progress-plan-1") == nil {
		t.Error("it is not there again with all its cards")
	}
}

// What is wrong is refused with the name of the field, and nothing is changed.
func TestSetRefuses(t *testing.T) {
	t.Parallel()
	e := newEnv(t)
	e.task("One")
	e.set(`{"rows":[{"id":"a","title":"A"}],"cards":[{"id":"later","text":"Later"}]}`)
	before := string(e.state().encode())
	long := strings.Repeat("x", 61)
	for change, field := range map[string]string{
		`{"titel":"x"}`:                                                  "titel",
		`{"cards":[{"task":1,"tekst":"x"}]}`:                             "cards[0].tekst",
		`{"title":7}`:                                                    "title",
		`{"title":"` + long + `"}`:                                       "title",
		`{"note":"` + strings.Repeat("x", 201) + `"}`:                    "note",
		`{"language":"de"}`:                                              "language",
		`{"rows":[{"id":"a"}]}`:                                          "rows[0].title",
		`{"rows":[{"id":"","title":"A"}]}`:                               "rows[0].id",
		`{"rows":[{"id":"a","title":"A"},{"id":"a","title":"B"}]}`:       "rows[1].id",
		`{"rows":[{"id":"other","title":"A"}]}`:                          "rows[0].id",
		`{"rows":[{"id":"a","title":"` + long + `"}]}`:                   "rows[0].title",
		`{"columns":[{"id":"done","title":"A"},{"id":"b","title":"B"}]}`: "columns[1].id",
		`{"columns":[{"id":"a","title":""}]}`:                            "columns[0].title",
		`{"columns":[` + strings.TrimSuffix(strings.Repeat(`{"id":"%d","title":"A"},`, 7), ",") + `]}`: "columns",
		`{"cards":[{"text":"x"}]}`:                                         "cards[0]",
		`{"cards":[{"task":1,"id":"later"}]}`:                              "cards[0]",
		`{"cards":[{"task":99}]}`:                                          "cards[0].task",
		`{"cards":[{"id":"new"}]}`:                                         "cards[0].text",
		`{"cards":[{"id":"new","text":""}]}`:                               "cards[0].text",
		`{"cards":[{"id":"later","text":""}]}`:                             "cards[0].text",
		`{"cards":[{"task":1,"text":"` + strings.Repeat("x", 201) + `"}]}`: "cards[0].text",
		`{"cards":[{"task":1,"column":"done"}]}`:                           "cards[0].column",
		`{"cards":[{"task":1,"column":"nowhere"}]}`:                        "cards[0].column",
		`{"cards":[{"task":1,"remove":true}]}`:                             "cards[0].remove",
		`{"cards":[{"id":"nowhere","remove":true}]}`:                       "cards[0].id",
		`{"move":[{"from":"done","to":"nowhere"}]}`:                        "move[0].to",
		`{"move":[{"from":"nowhere","to":"done"}]}`:                        "move[0].from",
		`{"title":"fine","move":[{"from":"done"}]}`:                        "move[0].to",
		`[]`:   "body",
		`{"a"`: "body",
	} {
		if strings.Contains(change, "%d") {
			for i := range 7 {
				change = strings.Replace(change, "%d", fmt.Sprint(i), 1)
			}
		}
		_, err := e.s.Set(ctx, e.project, []byte(change))
		var refused *apperr.Error
		if !errors.As(err, &refused) || refused.Code != apperr.CodeValidationFailed || len(refused.Fields) == 0 || refused.Fields[0].Field != field {
			t.Errorf("%s: %v, want a mistake in %s", change, err, field)
		}
	}
	if after := string(e.state().encode()); after != before {
		t.Errorf("something was changed:\n%s\n%s", before, after)
	}
}

// meddler does something else at a moment of saving the drawing.
type meddler struct {
	*drawings.Service
	before func() error // before it is saved
	after  func() error
}

func (b *meddler) Apply(ctx context.Context, id uuid.UUID, by drawings.Actor, change drawings.Change) (drawings.Applied, error) {
	if b.before != nil {
		do := b.before
		b.before = nil
		if err := do(); err != nil {
			return drawings.Applied{}, err
		}
	}
	out, err := b.Service.Apply(ctx, id, by, change)
	if b.after != nil && err == nil {
		err = b.after()
	}
	return out, err
}

// The server dies right before or after it saved the drawing: no card counts as moved, not even one that someone touched
// before, and nothing is there twice.
func TestDiesInBetween(t *testing.T) {
	t.Parallel()
	died := errors.New("died")
	for _, when := range []string{"before", "after"} {
		t.Run(when, func(t *testing.T) {
			t.Parallel()
			e := newEnv(t)
			one := e.task("One")
			e.task("Two")
			e.look()
			// Someone gave both a color and moved the second: the platform does not count as who changed them last.
			for _, id := range []string{"progress-task-1", "progress-words-task-1", "progress-task-2"} {
				e.change(id, values{"opacity": 50.0})
			}
			e.change("progress-task-2", values{"y": e.element("progress-task-2").number("y") + 40})
			e.finish(one)
			b := &meddler{Service: e.d}
			if when == "before" {
				b.before = func() error { return died }
			} else {
				b.after = func() error { return died }
			}
			e.s.Drawings = b
			if err := e.s.with(ctx, e.project, func(b *board) error { return b.follow(ctx, false) }); !errors.Is(err, died) {
				t.Fatal(err)
			}
			e.restart()
			e.look()
			st := e.state()
			if st.cardOf(one.View.Task.ID).Moved || !st.cardByKey("task-2").Moved || st.Pending != nil {
				t.Errorf("the cards: %+v, %+v; pending %v", st.cardByKey("task-1"), st.cardByKey("task-2"), st.Pending)
			}
			if el := e.element("progress-task-1"); el.number("x") != 0 || el.number("y") != 82 || el.number("opacity") != 50 {
				t.Errorf("the finished card: %v", el.f)
			}
			revision := e.drawing().Revision
			e.look()
			if e.drawing().Revision != revision {
				t.Error("another look changes something")
			}
		})
	}
}

// Someone changes the same card while the platform saves: both stay.
func TestAtTheSameTime(t *testing.T) {
	t.Parallel()
	e := newEnv(t)
	one := e.task("One")
	e.look()
	e.finish(one)
	e.s.Drawings = &meddler{Service: e.d, before: func() error {
		e.change("progress-words-task-1", values{"text": "#1 First", "originalText": "#1 First"})
		return nil
	}}
	e.look()
	e.wantSays("progress-words-task-1", "#1 First")
	if el := e.element("progress-task-1"); el.text("backgroundColor") != lookDone.fill {
		t.Error("the card is not finished")
	}
}

// Going back to an old version: what the platform says is true again, what the person drew is as it was then.
func TestOldVersionRestored(t *testing.T) {
	t.Parallel()
	e := newEnv(t)
	one := e.task("One")
	e.look()
	e.change("mine", values{"type": "rectangle", "x": -300.0, "y": 0.0, "width": 10.0, "height": 10.0})
	e.ahead += time.Hour
	e.change("mine", values{"type": "rectangle", "x": -400.0, "y": 0.0, "width": 10.0, "height": 10.0})
	versions, err := e.d.Versions(ctx, e.drawing().ID)
	if err != nil || len(versions) == 0 {
		t.Fatal(versions, err)
	}
	e.finish(one)
	e.task("Two")
	e.look()
	if _, err := e.d.Restore(ctx, e.drawing().ID, versions[len(versions)-1].ID, drawings.Person()); err != nil {
		t.Fatal(err)
	}
	e.look()
	if el := e.element("progress-task-1"); el.text("backgroundColor") != lookDone.fill || el.number("x") != 0 {
		t.Errorf("the finished card: %v", el.f)
	}
	if e.element("progress-task-2") == nil {
		t.Error("the second card is not there")
	}
	if x := e.element("mine").number("x"); x != -300 {
		t.Errorf("the person's is at %v", x)
	}
}

// A file nobody can read is left as it is; when it can be read again the drawing goes on.
func TestUnreadableFile(t *testing.T) {
	t.Parallel()
	e := newEnv(t)
	e.task("One")
	e.look()
	file := filepath.Join(e.dir, "context", "projects", e.project.String(), "drawings", "Progress.excalidraw")
	good, err := os.ReadFile(file)
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(file, []byte("<<<<<<< conflict"), 0o600); err != nil {
		t.Fatal(err)
	}
	e.task("Two")
	if err := e.s.with(ctx, e.project, func(b *board) error { return b.follow(ctx, false) }); !apperr.Is(err, apperr.CodeDrawingUnreadable) {
		t.Fatal(err)
	}
	if now, _ := os.ReadFile(file); string(now) != "<<<<<<< conflict" {
		t.Error("the file was changed")
	}
	back := 0
	e.d.CameBack = func(d drawings.Drawing) { back++ }
	if err := os.WriteFile(file, good, 0o600); err != nil {
		t.Fatal(err)
	}
	e.look()
	if e.element("progress-task-2") == nil || back != 1 {
		t.Errorf("it does not go on (told %d times that it is back)", back)
	}
}

// Someone deletes a card, its task goes on, and undo brings the card back as it was: it says at once how the task stands.
func TestCardComesBack(t *testing.T) {
	t.Parallel()
	e := newEnv(t)
	r := e.task("One")
	e.task("Two")
	e.look()
	pieces := []string{"progress-task-1", "progress-words-task-1", "progress-step-task-1"}
	var before []json.RawMessage
	for _, id := range pieces {
		f := maps.Clone(e.element(id).f)
		f["version"] = 100.0
		before = append(before, encode(f))
		e.change(id, values{"isDeleted": true})
	}
	r.View.Nodes[0].StepID, r.View.Task.CurrentNodes[0].StepID = "check", "check"
	e.write(r, false)
	e.look()

	e.s.ctx, e.s.every = nil, 50*time.Millisecond
	e.s.Start()
	defer e.s.Stop()
	time.Sleep(200 * time.Millisecond) // the look at the start
	e.d.CameBack = e.s.CameBack
	if _, err := e.d.Apply(ctx, e.drawing().ID, drawings.Person(), drawings.Change{ClientID: "w", Elements: before}); err != nil {
		t.Fatal(err)
	}
	for end := time.Now().Add(10 * time.Second); !strings.Contains(e.element(pieces[2]).text("text"), "Check it"); time.Sleep(10 * time.Millisecond) {
		if time.Now().After(end) {
			t.Fatalf("the card says %q", e.element(pieces[2]).text("text"))
		}
	}
}

// At most one look in so long, and the last change is never missed.
func TestLooksNowAndThen(t *testing.T) {
	t.Parallel()
	e := newEnv(t)
	e.s.ctx = nil
	e.s.every = 200 * time.Millisecond
	e.s.Changed(e.project) // before the start: nothing
	r := e.task("One")
	e.s.Start()
	defer e.s.Stop()
	e.d.CameBack = e.s.CameBack
	wait := func(what string, ok func() bool) {
		t.Helper()
		for end := time.Now().Add(10 * time.Second); !ok(); time.Sleep(5 * time.Millisecond) {
			if time.Now().After(end) {
				t.Fatal(what)
			}
		}
	}
	wait("it is not made at the start", func() bool { return e.drawing() != nil })
	began := time.Now()
	for i := range 40 {
		r.View.Task.Title = fmt.Sprint("One ", i)
		e.write(r, false)
		if i%2 == 0 {
			e.s.Changed(e.project)
		} else {
			e.s.TaskChanged(r.View.Task.ID)
		}
		time.Sleep(10 * time.Millisecond)
	}
	wait("the last change is not there", func() bool { return e.element("progress-words-task-1").text("text") == "#1 One 39" })
	if most := int64(time.Since(began)/e.s.every) + 3; e.drawing().Revision > most {
		t.Errorf("%d changes in %v", e.drawing().Revision, time.Since(began))
	}
	id := e.drawing().ID
	if err := e.d.Remove(ctx, id); err != nil {
		t.Fatal(err)
	}
	e.task("Two")
	if _, err := e.d.Undelete(ctx, id); err != nil {
		t.Fatal(err)
	}
	wait("it came back and is not up to date", func() bool { return e.element("progress-task-2") != nil })
}
