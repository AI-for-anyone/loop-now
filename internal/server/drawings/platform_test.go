package drawings

import (
	"os"
	"slices"
	"sync"
	"testing"
	"time"

	"github.com/google/uuid"
)

// The platform changes its drawing all day long: that keeps no old versions, and whoever goes on after it goes on with
// their own work.
func TestPlatformKeepsNoOldVersions(t *testing.T) {
	e := newEnv(t)
	d := e.create(Input{})
	e.apply(d.ID, Person(), el("a", 1, `"x":1`))
	for i := range 20 {
		e.wait(time.Hour)
		e.apply(d.ID, Platform(), el("card", i+1, `"x":0`))
	}
	if got := e.versions(d.ID); len(got) != 0 {
		t.Fatalf("the platform's changes kept %d old versions", len(got))
	}

	e.wait(time.Minute)
	e.apply(d.ID, Person(), el("a", 2, `"x":2`))
	first := e.versions(d.ID)
	if len(first) != 1 || first[0].UpdatedBy.Kind != ActorPlatform {
		t.Fatalf("a day later the person's change kept %+v, want what was there before it", first)
	}
	e.wait(time.Minute)
	e.apply(d.ID, Platform(), el("card", 50, `"x":0`))
	e.wait(time.Minute)
	e.apply(d.ID, Person(), el("a", 3, `"x":3`))
	if got := e.versions(d.ID); len(got) != 1 {
		t.Errorf("the platform between two changes of the person kept %d old versions, want no new one", len(got)-1)
	}
	e.wait(time.Minute)
	e.apply(d.ID, Platform(), el("card", 51, `"x":0`))
	e.apply(d.ID, Agent(uuid.New(), "web"), el("b", 1, `"x":1`))
	if got := e.versions(d.ID); len(got) != 2 {
		t.Errorf("an Agent after the person, with the platform in between: %d old versions, want 2", len(got))
	}
}

// Who wrote a note stays its author when the platform carries it along with a card.
func TestPlatformTakesNoAuthorship(t *testing.T) {
	e := newEnv(t)
	d := e.create(Input{})
	e.apply(d.ID, Person(), el("note", 1, `"x":1`))
	e.apply(d.ID, Platform(), el("note", 2, `"x":40`), el("card", 1, `"x":0`))
	c := e.open(d.ID)
	if by := c.LastChanges["note"].By.Kind; by != ActorPerson {
		t.Errorf("the note is by %q after the platform moved it, want person", by)
	}
	if by := c.LastChanges["card"].By.Kind; by != ActorPlatform {
		t.Errorf("the card is by %q, want platform", by)
	}
	if c.Drawing.UpdatedBy.Kind != ActorPlatform {
		t.Errorf("the drawing was changed by %q, want platform", c.Drawing.UpdatedBy.Kind)
	}
	e.apply(d.ID, Person(), el("card", 2, `"x":5`))
	e.apply(d.ID, Platform(), el("card", 3, `"x":5`))
	if by := e.open(d.ID).LastChanges["card"].By.Kind; by != ActorPerson {
		t.Errorf("a card the person moved is by %q, want person", by)
	}
}

func TestOneProgressDrawing(t *testing.T) {
	e := newEnv(t)
	make := func(name string) Drawing {
		t.Helper()
		d, err := e.s.Create(ctx, e.project, Platform(), Input{Name: name, Progress: true})
		if err != nil {
			t.Fatal(err)
		}
		return d
	}
	first, plain := make("Progress"), e.create(Input{Name: "Plan"})
	if !first.Progress || plain.Progress {
		t.Fatalf("progress is %v and %v, want only the first", first.Progress, plain.Progress)
	}
	copied, err := e.s.Create(ctx, e.project, Person(), Input{CopyOf: &first.ID})
	if err != nil || copied.Progress {
		t.Errorf("a copy: %+v, %v, want an ordinary drawing", copied, err)
	}
	if err := e.s.Remove(ctx, first.ID); err != nil {
		t.Fatal(err)
	}
	if back, err := e.s.Undelete(ctx, first.ID); err != nil || !back.Progress {
		t.Fatalf("brought back: %+v, %v, want the progress drawing", back, err)
	}
	if err := e.s.Remove(ctx, first.ID); err != nil {
		t.Fatal(err)
	}
	second := make("Progress")
	if back, err := e.s.Undelete(ctx, first.ID); err != nil || back.Progress || back.Name != "Progress 3" {
		t.Errorf("brought back beside a new one: %+v, %v, want an ordinary drawing", back, err)
	}
	if err := e.s.LeaveAlone(ctx, second.ID); err != nil {
		t.Fatal(err)
	}
	e.apply(second.ID, Person(), el("a", 1, `"x":1`))
	for _, d := range e.list() {
		if d.Progress {
			t.Errorf("%q is still the progress drawing", d.Name)
		}
	}
}

func TestCameBack(t *testing.T) {
	e := newEnv(t)
	var mu sync.Mutex
	var told []uuid.UUID
	e.s.CameBack = func(d Drawing) {
		mu.Lock()
		defer mu.Unlock()
		told = append(told, d.ID)
	}
	want := func(what string, d Drawing) {
		t.Helper()
		mu.Lock()
		defer mu.Unlock()
		if !slices.Equal(told, []uuid.UUID{d.ID}) {
			t.Errorf("%s: told of %v, want it once", what, told)
		}
		told = nil
	}
	d := e.create(Input{Name: "Progress"})
	e.apply(d.ID, Person(), el("a", 1, `"x":1`))
	if got := e.open(d.ID).Restored; got != 0 {
		t.Errorf("went back at revision %d, want never", got)
	}
	e.wait(time.Hour)
	e.apply(d.ID, Person(), el("a", 2, `"x":2`))
	old := e.versions(d.ID)
	applied, err := e.s.Restore(ctx, d.ID, old[0].ID, Person())
	if err != nil {
		t.Fatal(err)
	}
	want("an old version", d)
	e.apply(d.ID, Person(), el("a", 9, `"x":3`))
	if got := e.open(d.ID).Restored; got != applied.Revision {
		t.Errorf("went back at revision %d, want %d", got, applied.Revision)
	}

	if err := e.s.Remove(ctx, d.ID); err != nil {
		t.Fatal(err)
	}
	if _, err := e.s.Undelete(ctx, d.ID); err != nil {
		t.Fatal(err)
	}
	want("undeleted", d)

	data, err := os.ReadFile(e.path("Progress"))
	if err != nil {
		t.Fatal(err)
	}
	if err := os.Remove(e.path("Progress")); err != nil {
		t.Fatal(err)
	}
	e.wantNames("without its file")
	e.put("Progress", data)
	e.wantNames("with its file", "Progress")
	want("the file is there again", d)
}
