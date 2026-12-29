package drawings

import (
	"encoding/json"
	"fmt"
	"math/rand/v2"
	"os"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/google/uuid"

	"loop-now/internal/server/apperr"
	"loop-now/internal/server/coord"
)

// window is a console window as the contract describes it: it follows the drawing's stream, merges what comes and asks
// for the drawing again when it missed something.
type window struct {
	e     *env
	id    uuid.UUID
	name  string
	mu    sync.Mutex
	state map[string]*element
	rev   int64
	again int // how often it asked for the drawing again
}

func (w *window) merge(list []json.RawMessage) {
	for _, raw := range list {
		if el, err := parseElement(raw); err == nil && newer(el, w.state[el.id]) {
			w.state[el.id] = el
		}
	}
}

func (w *window) load() error {
	c, err := w.e.s.Open(ctx, w.id)
	if err != nil {
		return err
	}
	w.merge(c.Elements)
	w.merge(c.DeletedElements)
	w.rev = c.Revision
	return nil
}

func (w *window) follow(stop <-chan struct{}) error {
	release := w.e.s.Watch(w.id)
	defer release()
	stream, after := coord.DrawingStream(w.id.String()), "0-0"
	for {
		select {
		case <-stop:
			return nil
		default:
		}
		list, err := w.e.s.Events.ReadEvents(ctx, stream, after, 100, 50*time.Millisecond)
		if err != nil {
			return err
		}
		w.mu.Lock()
		for _, ev := range list {
			after = ev.ID
			if ev.Type != EventContentChanged {
				continue
			}
			var change ContentChanged
			if err := json.Unmarshal(ev.Data, &change); err != nil {
				return err
			}
			switch {
			case change.Revision <= w.rev:
			case change.Revision == w.rev+1 && change.Elements != nil:
				w.merge(change.Elements)
				w.rev = change.Revision
			default:
				w.again++
				if err := w.load(); err != nil {
					return err
				}
			}
		}
		w.mu.Unlock()
	}
}

// draw changes an element here and sends it.
func (w *window) draw(id string, deleted bool) error {
	w.mu.Lock()
	version := int64(1)
	if old := w.state[id]; old != nil {
		version = old.version + 1
	}
	raw := json.RawMessage(fmt.Sprintf(`{"id":%q,"type":"rectangle","version":%d,"versionNonce":%d,"index":"a%s","isDeleted":%t,"updated":%d,"by":%q}`,
		id, version, rand.IntN(1<<30), id, deleted, time.Now().UnixMilli(), w.name))
	w.merge([]json.RawMessage{raw})
	w.mu.Unlock()
	return w.e.send(w.id, Person(), Change{ClientID: w.name, Elements: []json.RawMessage{raw}})
}

// send sends a change again while the file cannot be read, as the contract asks: another program that cut the file may
// take a while to write it.
func (e *env) send(id uuid.UUID, by Actor, change Change) error {
	for end := time.Now().Add(10 * time.Second); ; time.Sleep(20 * time.Millisecond) {
		_, err := e.s.Apply(ctx, id, by, change)
		if !apperr.Is(err, apperr.CodeDrawingUnreadable) || time.Now().After(end) {
			return err
		}
	}
}

func (w *window) states() string {
	w.mu.Lock()
	defer w.mu.Unlock()
	return exact(w.state)
}

// exact writes all elements with version and nonce.
func exact(elements map[string]*element) string {
	sc := &scene{elements: elements}
	var out strings.Builder
	for _, deleted := range []bool{false, true} {
		for _, e := range sc.sorted(deleted) {
			fmt.Fprintf(&out, "%s:%d/%d/%t ", e.id, e.version, e.nonce, e.deleted)
		}
	}
	return out.String()
}

// Two windows and an Agent draw while another program changes the file, sometimes in place and sometimes by replacing
// it, from what it read a moment before. Nothing anyone drew is lost, and everyone ends with the same drawing.
func TestEveryoneAtTheSameTime(t *testing.T) {
	t.Parallel()
	e := newEnv(t)
	d := e.create(Input{Name: "Plan"})
	e.apply(d.ID, Person(), el("shared", 1, ""))
	const strokes, writes = 40, 12
	stop := make(chan struct{})
	windows := []*window{{name: "one"}, {name: "two"}}
	var following, working sync.WaitGroup
	fail := func(err error) {
		if err != nil {
			t.Error(err)
		}
	}
	for _, w := range windows {
		w.e, w.id, w.state = e, d.ID, map[string]*element{}
		fail(w.load())
		following.Go(func() { fail(w.follow(stop)) })
		working.Go(func() {
			for i := range strokes {
				fail(w.draw(fmt.Sprintf("%s-%d", w.name, i), false))
				if i%4 == 0 {
					fail(w.draw("shared", false))
				}
				if i%10 == 9 {
					fail(w.draw(fmt.Sprintf("%s-%d", w.name, i-5), true))
				}
				time.Sleep(time.Duration(rand.IntN(12)) * time.Millisecond)
			}
		})
	}
	painter := Agent(uuid.New(), "painter")
	working.Go(func() {
		for i := range strokes / 2 {
			fail(e.send(d.ID, painter, change(el(fmt.Sprintf("agent-%d", i), 1, ""))))
			time.Sleep(time.Duration(rand.IntN(25)) * time.Millisecond)
		}
	})
	working.Go(func() {
		for i := range writes {
			data, err := os.ReadFile(e.path("Plan"))
			if err != nil {
				t.Error(err)
				return
			}
			sc, err := parseScene(data, time.Now())
			if err != nil {
				t.Errorf("another program reads half a file: %v", err)
				return
			}
			fromFile, _ := parseElement(json.RawMessage(el(fmt.Sprintf("file-%d", i), 1, "")))
			sc.elements[fromFile.id] = fromFile
			time.Sleep(time.Duration(rand.IntN(20)) * time.Millisecond) // it thinks
			if i%2 == 0 {
				fail(os.WriteFile(e.path("Plan"), sc.encode(), 0o644))
			} else {
				fail(os.WriteFile(e.path("Plan")+".new", sc.encode(), 0o644))
				fail(os.Rename(e.path("Plan")+".new", e.path("Plan")))
			}
			// What it writes before anyone has looked at its last file it has read from there.
			time.Sleep(time.Duration(20+rand.IntN(20)) * time.Millisecond)
		}
	})
	working.Wait()

	server := func() string { // looks at the file too
		c := e.open(d.ID)
		all := map[string]*element{}
		for _, raw := range append(c.Elements, c.DeletedElements...) {
			el, _ := parseElement(raw)
			all[el.id] = el
		}
		return exact(all)
	}
	want := server()
	eventually(t, "both windows have it all", func() bool { return windows[0].states() == want && windows[1].states() == want && server() == want })
	close(stop)
	following.Wait()
	have := " " + want
	for _, w := range windows {
		for i := range strokes {
			deleted := (i+5)%10 == 9 && i+5 < strokes
			if id := fmt.Sprintf(" %s-%d:", w.name, i); !strings.Contains(have, id) {
				t.Errorf("lost: %s", id)
			} else if rest := have[strings.Index(have, id)+1:]; strings.HasSuffix(strings.Fields(rest)[0], "/true") != deleted {
				t.Errorf("deleted or not: %s", strings.Fields(rest)[0])
			}
		}
	}
	for i := range strokes / 2 {
		if id := fmt.Sprintf(" agent-%d:", i); !strings.Contains(have, id) {
			t.Errorf("lost: %s", id)
		}
	}
	for i := range writes {
		if id := fmt.Sprintf(" file-%d:", i); !strings.Contains(have, id) {
			t.Errorf("lost: %s", id)
		}
	}
	if n := strings.Count(want, "/false "); e.list()[0].ElementCount != n {
		t.Errorf("listed with %d elements, has %d", e.list()[0].ElementCount, n)
	}
	// The file holds the same; after a last change here also with the same versions.
	e.apply(d.ID, Person(), el("end", 1, ""))
	if file := exact(e.inFile("Plan").elements); file != server() {
		t.Errorf("the file:\n%s\nthe server:\n%s", file, server())
	}
	t.Logf("revision %d; the windows asked again %d and %d times", e.open(d.ID).Revision, windows[0].again, windows[1].again)
}
