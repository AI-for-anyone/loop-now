package drawings

import (
	"context"
	"fmt"
	"os"
	"path/filepath"
	"runtime"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"

	"loop-now/internal/server/apperr"
	"loop-now/internal/server/coord"
	"loop-now/internal/server/store"
)

// eventually waits for something the watching does by itself.
func eventually(t testing.TB, what string, ok func() bool) {
	t.Helper()
	for end := time.Now().Add(10 * time.Second); time.Now().Before(end); time.Sleep(20 * time.Millisecond) {
		if ok() {
			return
		}
	}
	t.Fatalf("not within ten seconds: %s", what)
}

// A file someone puts into the folder is a drawing, changed by the file.
func TestAFilePutIntoTheFolder(t *testing.T) {
	t.Parallel()
	e := newEnv(t)
	e.wantNames("no folder yet")
	e.put("From git", drawingFile(el("a", 1, ""), el("b", 1, "")))
	list := e.list()
	if len(list) != 1 || list[0].Name != "From git" || list[0].ElementCount != 2 || !list[0].Readable || list[0].UpdatedBy.Kind != ActorFile {
		t.Fatalf("%+v", list)
	}
	if again := e.list(); again[0].ID != list[0].ID {
		t.Error("another id the next time")
	}
	c := e.open(list[0].ID)
	if c.states() != "a:1 b:1" || len(c.LastChanges) != 0 {
		t.Errorf("%s, changed by %+v", c.states(), c.LastChanges)
	}
	if evs := e.events(coord.DrawingListStream); kinds(evs) != EventCreated {
		t.Errorf("told: %s", kinds(evs))
	}
	before := text(t, e.path("From git"))
	e.list()
	if text(t, e.path("From git")) != before {
		t.Error("the file was written")
	}
}

// Another program changes a drawing that is open: it wins, and the windows get newer states.
func TestAFileChangedFromOutside(t *testing.T) {
	t.Parallel()
	e := newEnv(t)
	d := e.create(Input{Name: "Plan"})
	stream := coord.DrawingStream(d.ID.String())
	e.apply(d.ID, Person(), el("a", 7, `"x":1`), el("b", 1, ""))
	e.wait(time.Minute) // the program has seen all this
	outside := drawingFile(el("a", 7, `"x":2`), el("c", 1, ""))
	e.put("Plan", outside)
	// It is noticed before the next change is merged.
	out := e.apply(d.ID, Person(), el("d", 1, ""))
	c := e.open(d.ID)
	if c.states() != "a:8 b:2x c:1 d:1" || c.Revision != out.Revision {
		t.Fatalf("%s", c.states())
	}
	if by := c.LastChanges["b"]; by.By.Kind != ActorFile {
		t.Errorf("who deleted b: %+v", by)
	}
	evs := e.events(stream)
	byFile := data[ContentChanged](t, evs[len(evs)-2])
	if byFile.By.Kind != ActorFile || byFile.ClientID != nil || states(byFile.Elements) != "a:8 b:2x c:1" || byFile.Revision != out.Revision-1 {
		t.Errorf("told: %s", evs[len(evs)-2].Data)
	}

	// Without a change here the file stays as the other program wrote it, and what the windows were told still holds.
	e.wait(time.Minute)
	outside = drawingFile(el("a", 1, `"x":3`), el("d", 1, ""))
	e.put("Plan", outside)
	c = e.open(d.ID)
	if c.states() != "a:9 b:2x c:2x d:1" || text(t, e.path("Plan")) != string(outside) {
		t.Fatalf("%s\n%s", c.states(), text(t, e.path("Plan")))
	}
	e.forget(d.ID) // as after a restart
	if again := e.open(d.ID); again.states() != c.states() || again.Revision != c.Revision {
		t.Errorf("read again: %s, revision %d and %d", again.states(), again.Revision, c.Revision)
	}
	// Written again without a change of the content: nothing to tell.
	n := len(e.events(stream))
	if err := os.Chtimes(e.path("Plan"), time.Now(), time.Now()); err != nil {
		t.Fatal(err)
	}
	if again := e.open(d.ID); again.Revision != c.Revision || len(e.events(stream)) != n {
		t.Errorf("only another time: revision %d", again.Revision)
	}
}

// forget drops what is in memory, as a restart does.
func (e *env) forget(id uuid.UUID) {
	e.t.Helper()
	e.s.keepAll(ctx)
	entry := e.s.lock(id)
	entry.empty()
	e.s.unlock(entry)
}

// A program that writes what it read a moment ago does not take away what was drawn in between.
func TestAFileWrittenFromAnOlderState(t *testing.T) {
	t.Parallel()
	e := newEnv(t)
	d := e.create(Input{Name: "Plan"})
	e.apply(d.ID, Person(), el("a", 1, `"x":1`), el("b", 1, `"x":1`))
	old := e.inFile("Plan")
	e.apply(d.ID, Person(), el("a", 2, `"x":2`), el("new", 1, ""))
	edited := old.clone()
	edited.elements["b"] = old.elements["b"].with(map[string]any{"x": 5})
	e.put("Plan", edited.encode())
	c := e.open(d.ID)
	if c.states() != "a:2 b:2 new:1" {
		t.Errorf("%s", c.states())
	}
	if got := e.inFile("Plan").states(); got != "a:2 b:2 new:1" {
		t.Errorf("the file gets back what it lacked: %s", got)
	}
}

// A file that is no drawing, or not a whole one yet, is listed as that and never written; what it held before is not
// lost, and when it is whole again it opens.
func TestABrokenFile(t *testing.T) {
	t.Parallel()
	e := newEnv(t)
	whole := string(drawingFile(el("a", 1, ""), el("b", 1, "")))
	d := e.create(Input{Name: "Plan", Scene: []byte(whole)})
	e.put("Other", []byte("this is no drawing"))
	stream := coord.DrawingStream(d.ID.String())
	for name, broken := range map[string]string{"half written": whole[:len(whole)/2], "empty": "", "something else": `{"elements":{}}`} {
		e.wait(time.Hour)
		e.put("Plan", []byte(broken))
		list := e.list()
		if len(list) != 2 {
			t.Fatalf("%s: %+v", name, list)
		}
		for _, d := range list {
			if d.Readable || d.ElementCount != 0 {
				t.Errorf("%s: listed as %+v", name, d)
			}
			_, err := e.s.Open(ctx, d.ID)
			wantCode(t, name+": opened", err, apperr.CodeDrawingUnreadable)
			_, err = e.s.Apply(ctx, d.ID, Person(), change(el("z", 1, "")))
			wantCode(t, name+": changed", err, apperr.CodeDrawingUnreadable)
			wantCode(t, name+": a picture", e.s.PutFile(ctx, d.ID, File{ID: "p", MimeType: "image/png", Data: []byte("x")}), apperr.CodeDrawingUnreadable)
			_, err = e.s.File(ctx, d.ID, "p")
			wantCode(t, name+": its picture", err, apperr.CodeDrawingUnreadable)
			if got, _, err := e.s.Get(ctx, d.ID); err != nil || got.Readable {
				t.Errorf("%s: asked for: %+v %v", name, got, err)
			}
		}
		if got := e.versions(d.ID); len(got) != 0 {
			t.Errorf("%s: kept as a version: %+v", name, got)
		}
		if text(t, e.path("Plan")) != broken || text(t, e.path("Other")) != "this is no drawing" {
			t.Errorf("%s: the file was written", name)
		}
		if evs := e.events(stream); evs[len(evs)-1].Type != EventChanged || data[Changed](t, evs[len(evs)-1]).Drawing.Readable {
			t.Errorf("%s: told %s", name, kinds(evs))
		}
		e.put("Plan", []byte(whole))
		if c := e.open(d.ID); c.states() != "a:1 b:1" || !c.Drawing.Readable || c.Drawing.ElementCount != 2 {
			t.Errorf("%s: whole again: %s", name, c.states())
		}
		if evs := e.events(stream); !data[Changed](t, evs[len(evs)-1]).Drawing.Readable {
			t.Errorf("%s: whole again, told %s", name, kinds(evs))
		}
	}
	if text(t, e.path("Plan")) != whole {
		t.Error("the whole file was written")
	}

	// It can be renamed and deleted, which moves it as it is.
	for _, d := range e.list() {
		if d.Name != "Other" {
			continue
		}
		if _, err := e.s.Rename(ctx, d.ID, "Another"); err != nil {
			t.Fatal(err)
		}
		if err := e.s.Remove(ctx, d.ID); err != nil {
			t.Fatal(err)
		}
		if back, err := e.s.Undelete(ctx, d.ID); err != nil || back.Readable || text(t, e.path("Another")) != "this is no drawing" {
			t.Errorf("back again: %+v %v", back, err)
		}
	}
}

// A file above the limits is listed, and not read.
func TestALargeFileFromOutside(t *testing.T) {
	t.Parallel()
	e := newEnv(t)
	e.put("Many", manyElements(MaxElements+1))
	e.put("Large", append(drawingFile(), make([]byte, MaxBytes)...))
	for _, d := range e.list() {
		_, err := e.s.Open(ctx, d.ID)
		wantCode(t, d.Name, err, apperr.CodePayloadTooLarge)
		if d.Readable {
			t.Errorf("%s is listed as readable", d.Name)
		}
		_, err = e.s.Apply(ctx, d.ID, Person(), change(el("z", 1, "")))
		wantCode(t, d.Name+" changed", err, apperr.CodeDrawingUnreadable)
	}
	if e.wantNames("both", "Large", "Many"); t.Failed() {
		return
	}
}

// What else can be in the folder: a link that leads out, a folder, hidden files, names of any kind.
func TestWhatElseIsInTheFolder(t *testing.T) {
	t.Parallel()
	e := newEnv(t)
	secret := filepath.Join(t.TempDir(), "secret.excalidraw")
	write(t, secret, string(drawingFile(el("secret", 1, ""))))
	e.put(".hidden", drawingFile())
	e.put("", drawingFile())
	long := strings.Repeat("x", 200)
	for _, name := range []string{long, "CON and more", "😀", " spaces "} {
		e.put(name, drawingFile(el("a", 1, "")))
	}
	write(t, filepath.Join(e.dir, "notes.md"), "notes")
	write(t, filepath.Join(e.dir, "picture.png"), "png")
	_ = os.MkdirAll(filepath.Join(e.dir, "folder.excalidraw"), 0o755)
	link := os.Symlink(secret, e.path("link")) == nil
	e.wantNames("only files", " spaces ", "CON and more", long, "😀")
	for _, d := range e.list() {
		if got := e.open(d.ID); got.states() != "a:1" {
			t.Errorf("%q: %s", d.Name, got.states())
		}
		e.apply(d.ID, Person(), el("b", 1, ""))
	}
	if d := e.create(Input{Name: "folder"}); d.Name != "folder 2" {
		t.Errorf("beside a folder of that name: %q", d.Name)
	}
	if link {
		if d := e.create(Input{Name: "LINK"}); d.Name != "LINK 2" {
			t.Errorf("beside a link of that name: %q", d.Name)
		}
		d := e.create(Input{Name: "x"})
		_, err := e.s.Rename(ctx, d.ID, "link")
		wantCode(t, "renamed to the name of a link", err, apperr.CodeNameConflict)
	}
	if !strings.Contains(text(t, secret), `"secret"`) || strings.Contains(text(t, secret), `"b"`) {
		t.Error("a file outside the folder was written")
	}
}

// The folder "drawings" itself leads out of the project's folder: nothing there is read or written.
func TestTheFolderIsALink(t *testing.T) {
	t.Parallel()
	e := newEnv(t)
	elsewhere := t.TempDir()
	write(t, filepath.Join(elsewhere, "Plan.excalidraw"), string(drawingFile()))
	_ = os.MkdirAll(filepath.Dir(e.dir), 0o755)
	if err := os.Symlink(elsewhere, e.dir); err != nil {
		t.Skip("no symlinks here")
	}
	e.wantNames("nothing")
	if _, err := e.s.Create(ctx, e.project, Person(), Input{Name: "New"}); err == nil {
		t.Error("a drawing was made elsewhere")
	}
	onlyFiles(t, elsewhere, "Plan.excalidraw")
}

// An open drawing is replaced by a link: that is as if its file were gone.
func TestAFileReplacedByALink(t *testing.T) {
	t.Parallel()
	e := newEnv(t)
	d := e.create(Input{Name: "Plan"})
	e.apply(d.ID, Person(), el("a", 1, ""))
	secret := filepath.Join(t.TempDir(), "secret")
	write(t, secret, string(drawingFile(el("secret", 1, ""))))
	_ = os.Remove(e.path("Plan"))
	if err := os.Symlink(secret, e.path("Plan")); err != nil {
		t.Skip("no symlinks here")
	}
	_, err := e.s.Apply(ctx, d.ID, Person(), change(el("b", 1, "")))
	wantCode(t, "changed", err, apperr.CodeNotFound)
	if strings.Contains(text(t, secret), `"b"`) {
		t.Error("the file it leads to was written")
	}
}

// A file that is removed from outside: the drawing leaves the list, what it held last is kept for 30 days, and it is the
// same drawing when the file comes back.
func TestAFileRemovedFromOutside(t *testing.T) {
	t.Parallel()
	e := newEnv(t)
	d := e.create(Input{Name: "Plan"})
	e.apply(d.ID, Person(), el("a", 1, `"type":"image","fileId":"p"`), el("b", 1, ""))
	if err := e.s.PutFile(ctx, d.ID, File{ID: "p", MimeType: "image/png", Data: []byte("PNG")}); err != nil {
		t.Fatal(err)
	}
	stream := coord.DrawingStream(d.ID.String())
	rm := func() {
		t.Helper()
		if err := os.Remove(e.path("Plan")); err != nil {
			t.Fatal(err)
		}
	}
	rm()
	_, err := e.s.Apply(ctx, d.ID, Person(), change(el("c", 1, "")))
	wantCode(t, "changed", err, apperr.CodeNotFound)
	e.wantNames("removed")
	if _, err := os.Stat(e.path("Plan")); !os.IsNotExist(err) {
		t.Error("the file was written again")
	}
	for _, s := range []string{coord.DrawingListStream, stream} {
		if evs := e.events(s); evs[len(evs)-1].Type != EventRemoved {
			t.Errorf("%s: %s", s, kinds(evs))
		}
	}

	// It comes back with other content (a git checkout).
	e.wait(24 * time.Hour)
	e.put("Plan", drawingFile(el("b", 1, `"x":9`)))
	list := e.list()
	if len(list) != 1 || list[0].ID != d.ID {
		t.Fatalf("back: %+v", list)
	}
	c := e.open(d.ID)
	if c.Drawing.ElementCount != 1 || !strings.Contains(c.states(), "b:2") {
		t.Errorf("its content: %s", c.states())
	}
	for s, want := range map[string]string{coord.DrawingListStream: EventCreated, stream: EventSnapshot} {
		if evs := e.events(s); evs[len(evs)-1].Type != want {
			t.Errorf("%s: %s", s, kinds(evs))
		}
	}

	// Nobody has it open, it is gone, and is brought back from what is kept.
	e.apply(d.ID, Person(), el("last", 1, ""))
	e.forget(d.ID)
	rm()
	e.wantNames("removed again")
	e.wait(20 * 24 * time.Hour)
	back, err := e.s.Undelete(ctx, d.ID)
	if err != nil || back.ID != d.ID || back.Name != "Plan" || back.ElementCount != 2 {
		t.Fatalf("%+v %v", back, err)
	}
	if got := e.inFile("Plan"); !strings.Contains(got.states(), "last:1") {
		t.Errorf("the file: %s", got.states())
	}

	// After 30 days the content is gone; the id is not.
	rm()
	e.wantNames("removed a third time")
	e.wait(31 * 24 * time.Hour)
	if err := e.s.forgetOld(ctx); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(filepath.Join(e.s.KeepDir, d.ID.String())); !os.IsNotExist(err) {
		t.Errorf("what was kept of it: %v", err)
	}
	_, err = e.s.Undelete(ctx, d.ID)
	wantCode(t, "after 30 days", err, apperr.CodeNotFound)
	e.put("Plan", drawingFile(el("much-later", 1, "")))
	if list := e.list(); len(list) != 1 || list[0].ID != d.ID || list[0].ElementCount != 1 {
		t.Errorf("the file comes back even later: %+v", list)
	}
}

// Another program saves by removing the file and making it anew: that is no reason to say it is gone.
func TestAFileThatIsGoneForAMoment(t *testing.T) {
	t.Parallel()
	e := newEnv(t)
	d := e.create(Input{Name: "Plan"})
	if err := os.Remove(e.path("Plan")); err != nil {
		t.Fatal(err)
	}
	go func() {
		time.Sleep(30 * time.Millisecond)
		_ = os.WriteFile(e.path("Plan"), drawingFile(el("a", 1, "")), 0o644)
	}()
	if c := e.open(d.ID); c.states() != "a:1" {
		t.Errorf("%s", c.states())
	}
	if evs := e.events(coord.DrawingListStream); strings.Contains(kinds(evs), EventRemoved) {
		t.Errorf("told: %s", kinds(evs))
	}
}

// Another program gives the file a name that differs only in upper and lower case.
func TestAFileInOtherLetters(t *testing.T) {
	t.Parallel()
	e := newEnv(t)
	d := e.create(Input{Name: "plan"})
	if err := os.Rename(e.path("plan"), e.path("PLAN")); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(e.path("plan")); err != nil {
		t.Skip("upper and lower case are different names here")
	}
	if list := e.list(); len(list) != 1 || list[0].ID != d.ID || list[0].Name != "PLAN" {
		t.Errorf("%+v", list)
	}
}

// A deleted project takes its drawings from the list; a deleted Agent keeps its name.
func TestADeletedProjectAndAgent(t *testing.T) {
	t.Parallel()
	e := newEnv(t)
	p, err := e.st.CreateProject(ctx, e.orgID, "Other")
	if err != nil {
		t.Fatal(err)
	}
	painter := Agent(uuid.New(), "painter")
	d, err := e.s.Create(ctx, p.ID, painter, Input{Name: "Plan", Scene: drawingFile(el("a", 1, ""))})
	if err != nil {
		t.Fatal(err)
	}
	mine := e.create(Input{Name: "Mine"})
	release := e.s.Watch(d.ID)
	defer release()
	if c := e.open(d.ID); *c.Drawing.UpdatedBy.AgentName != "painter" || *c.LastChanges["a"].By.AgentName != "painter" { // no Agent of that id exists any more
		t.Errorf("who made it: %+v", c.Drawing.UpdatedBy)
	}
	if _, err := e.st.DeleteProject(ctx, p.ID); err != nil {
		t.Fatal(err)
	}
	e.s.ProjectDeleted(p.ID)
	if list, err := e.s.List(ctx, nil); err != nil || len(list) != 1 || list[0].ID != mine.ID {
		t.Errorf("listed: %+v %v", list, err)
	}
	_, err = e.s.List(ctx, &p.ID)
	wantCode(t, "its list", err, apperr.CodeNotFound)
	_, err = e.s.Open(ctx, d.ID)
	wantCode(t, "opened", err, apperr.CodeNotFound)
	_, err = e.s.Apply(ctx, d.ID, Person(), change(el("b", 1, "")))
	wantCode(t, "changed", err, apperr.CodeNotFound)
	for _, s := range []string{coord.DrawingListStream, coord.DrawingStream(d.ID.String())} {
		if evs := e.events(s); evs[len(evs)-1].Type != EventRemoved || data[Removed](t, evs[len(evs)-1]).DrawingID != d.ID {
			t.Errorf("%s: %s", s, kinds(evs))
		}
	}
	e.wait(31 * 24 * time.Hour)
	if err := e.s.forgetOld(ctx); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(filepath.Join(e.s.KeepDir, d.ID.String())); !os.IsNotExist(err) {
		t.Errorf("what was kept of it: %v", err)
	}
}

// Someone has the drawing open: a change of its file comes by itself, also when the file is gone and comes back.
func TestAnOpenDrawingIsWatched(t *testing.T) {
	t.Parallel()
	e := newEnv(t)
	d := e.create(Input{Name: "Plan"})
	stream := coord.DrawingStream(d.ID.String())
	release := e.s.Watch(d.ID)
	last := func() string {
		if evs := e.events(stream); len(evs) > 0 {
			return evs[len(evs)-1].Type
		}
		return ""
	}
	start := time.Now()
	e.put("Plan", drawingFile(el("a", 1, "")))
	eventually(t, "the change", func() bool { return last() == EventContentChanged })
	if took := time.Since(start); took > 2500*time.Millisecond {
		t.Errorf("noticed after %s", took)
	}
	_ = os.Remove(e.path("Plan"))
	eventually(t, "the file is gone", func() bool { return last() == EventRemoved })
	e.put("Plan", drawingFile(el("a", 1, ""), el("b", 1, "")))
	eventually(t, "the file is back", func() bool {
		return last() == EventSnapshot || strings.Contains(kinds(e.events(stream)), EventSnapshot)
	})
	release()
	release() // a second time does nothing

	// Nobody has it open any more: a while later nothing of it is in memory, and nothing runs.
	e.wait(2 * time.Minute)
	eventually(t, "nothing is left", func() bool {
		e.s.mu.Lock()
		defer e.s.mu.Unlock()
		return len(e.s.entries) == 0 && !e.s.running
	})
	if evs := e.events(stream); len(evs) != 0 {
		t.Errorf("its events are still kept: %s", kinds(evs))
	}
}

// Someone looks at the list: files that come and go in any project are noticed by the time of the folder.
func TestTheListIsWatched(t *testing.T) {
	t.Parallel()
	e := newEnv(t)
	release := e.s.WatchList()
	defer release()
	told := func() string { return kinds(e.events(coord.DrawingListStream)) }
	e.put("New", drawingFile(el("a", 1, "")))
	eventually(t, "a new file", func() bool { return told() == EventCreated })
	// A program still writes a large file: it is no broken drawing for good.
	half := drawingFile(el("a", 1, ""), el("b", 1, ""))
	e.put("Slow", half[:40])
	time.Sleep(2500 * time.Millisecond)
	e.put("Slow", half)
	eventually(t, "the whole file", func() bool {
		list, err := e.st.ListDrawings(ctx, &e.project)
		return err == nil && slices.ContainsFunc(list, func(d store.Drawing) bool {
			return d.File == "Slow.excalidraw" && d.Problem == "" && d.ElementCount == 2
		})
	})
	_ = os.Remove(e.path("New"))
	eventually(t, "a file is gone", func() bool { return strings.HasSuffix(told(), EventRemoved) })
}

// While someone draws the list is told at most once a second, and always after the last change.
func TestTheListIsToldOnceASecond(t *testing.T) {
	t.Parallel()
	e := newEnv(t)
	d := e.create(Input{Name: "Plan"})
	for i := range 10 {
		e.apply(d.ID, Person(), el(fmt.Sprint(i), 1, ""))
		time.Sleep(20 * time.Millisecond)
	}
	if evs := e.events(coord.DrawingListStream); len(evs) > 3 {
		t.Errorf("at once: %s", kinds(evs))
	}
	eventually(t, "the last change", func() bool {
		evs := e.events(coord.DrawingListStream)
		return evs[len(evs)-1].Type == EventChanged && data[Changed](t, evs[len(evs)-1]).Drawing.ElementCount == 10
	})
	time.Sleep(1200 * time.Millisecond)
	if evs := e.events(coord.DrawingListStream); len(evs) > 4 {
		t.Errorf("all in all: %s", kinds(evs))
	}
}

// The folder cannot be read for a moment: that does not mean that the drawings are gone.
func TestAFolderThatCannotBeRead(t *testing.T) {
	t.Parallel()
	if runtime.GOOS == "windows" || os.Getuid() == 0 {
		t.Skip("permissions do not stop this user")
	}
	e := newEnv(t)
	d := e.create(Input{Name: "Plan"})
	if err := os.Chmod(e.dir, 0); err != nil {
		t.Fatal(err)
	}
	_, listErr := e.s.List(context.Background(), &e.project)
	_, openErr := e.s.Open(ctx, d.ID)
	_ = os.Chmod(e.dir, 0o755)
	if openErr == nil || apperr.Is(openErr, apperr.CodeNotFound) {
		t.Errorf("opened: %v", openErr)
	}
	_ = listErr
	if list := e.list(); len(list) != 1 || list[0].ID != d.ID {
		t.Errorf("afterwards: %+v", list)
	}
	if evs := e.events(coord.DrawingListStream); kinds(evs) != EventCreated {
		t.Errorf("told: %s", kinds(evs))
	}
}

// A file nobody may read is listed as such, and opens once it may be read again, though its time is the same.
func TestAFileNobodyMayRead(t *testing.T) {
	if runtime.GOOS == "windows" || os.Getuid() == 0 {
		t.Skip("permissions do not stop this user")
	}
	t.Parallel()
	e := newEnv(t)
	e.put("Plan", drawingFile(el("a", 1, "")))
	if err := os.Chmod(e.path("Plan"), 0); err != nil {
		t.Fatal(err)
	}
	list := e.list()
	if len(list) != 1 || list[0].Readable {
		t.Fatalf("%+v", list)
	}
	id := list[0].ID
	_, err := e.s.Apply(ctx, id, Person(), change(el("b", 1, "")))
	wantCode(t, "changed", err, apperr.CodeDrawingUnreadable)
	if err := os.Chmod(e.path("Plan"), 0o644); err != nil {
		t.Fatal(err)
	}
	if c := e.open(id); c.states() != "a:1" || !c.Drawing.Readable {
		t.Errorf("readable again: %s %+v", c.states(), c.Drawing)
	}
	// Later it may not be read any more: what it holds is not lost.
	_ = os.Chmod(e.path("Plan"), 0)
	e.wait(time.Hour)
	e.forget(id)
	if err := os.Chmod(e.path("Plan"), 0o644); err != nil {
		t.Fatal(err)
	}
	if c := e.open(id); c.states() != "a:1" {
		t.Errorf("%s", c.states())
	}
}

// The name of a drawing whose file was removed a moment ago is free.
func TestTheNameOfARemovedFile(t *testing.T) {
	t.Parallel()
	e := newEnv(t)
	old, d := e.create(Input{Name: "Plan"}), e.create(Input{Name: "Draft"})
	if err := os.Remove(e.path("Plan")); err != nil {
		t.Fatal(err)
	}
	if got, err := e.s.Rename(ctx, d.ID, "Plan"); err != nil || got.Name != "Plan" {
		t.Fatalf("%+v %v", got, err)
	}
	if list := e.list(); len(list) != 1 || list[0].ID != d.ID {
		t.Errorf("%+v", list)
	}
	if back, err := e.s.Undelete(ctx, old.ID); err != nil || back.Name != "Plan 2" {
		t.Errorf("the removed one comes back beside it: %+v %v", back, err)
	}
}
