package drawinghelper

import (
	"bufio"
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"testing/fstest"
	"time"

	"loop-now/internal/procgroup"
)

// The test binary is the program itself when this is set: it does what the first element of a request says.
const fakeEnv = "LOOPNOW_FAKE_DRAWING_HELPER"

func TestMain(m *testing.M) {
	if os.Getenv(fakeEnv) != "" {
		fake()
		return
	}
	if os.Getenv(serverEnv) != "" {
		serve()
		return
	}
	os.Exit(m.Run())
}

// fake answers a describe request with one element that says which process answered and what was asked.
func fake() {
	journal := func(line string) {
		f, _ := os.OpenFile(os.Getenv("FAKE_JOURNAL"), os.O_APPEND|os.O_CREATE|os.O_WRONLY, 0o600)
		fmt.Fprintln(f, line)
		f.Close()
	}
	journal(fmt.Sprintf("start %d", os.Getpid()))
	in := bufio.NewReader(os.Stdin)
	for {
		line, err := in.ReadBytes('\n')
		if err != nil {
			journal(fmt.Sprintf("end %d", os.Getpid()))
			return
		}
		var req struct {
			ID       json.RawMessage `json:"id"`
			Do       string          `json:"do"`
			Elements []string        `json:"elements"`
		}
		if err := json.Unmarshal(line, &req); err != nil {
			panic(err)
		}
		do := ""
		if len(req.Elements) > 0 {
			do = req.Elements[0]
		}
		journal("ask " + do)
		reply := func(rest string) { fmt.Printf(`{"id":%s,%s}`+"\n", req.ID, rest) }
		switch do {
		case "die":
			fmt.Fprintln(os.Stderr, "I cannot go on")
			os.Exit(3)
		case "die once":
			if data, _ := os.ReadFile(os.Getenv("FAKE_JOURNAL")); bytes.Count(data, []byte("ask die once")) == 1 {
				os.Exit(0)
			}
			reply(`"ok":true,"result":{"elements":[{"again":true}],"bounds":null}`)
		case "hang":
			time.Sleep(time.Minute)
		case "refuse":
			reply(`"ok":false,"refused":true,"error":"There is no element with the id \"x\"."`)
		case "fail":
			reply(`"ok":false,"error":"TypeError: x is undefined"`)
		case "babble":
			fmt.Println("hello there")
		default:
			if n, err := time.ParseDuration(do); err == nil {
				time.Sleep(n)
			}
			reply(fmt.Sprintf(`"ok":true,"result":{"elements":[{"pid":%d}],"bounds":{"x":1,"y":2,"width":3,"height":4}}`, os.Getpid()))
		}
	}
}

type fixture struct {
	*Helper
	t       *testing.T
	journal string
	dir     string
}

func newFixture(t *testing.T, change func(*Options)) *fixture {
	t.Helper()
	dir := t.TempDir()
	f := &fixture{t: t, journal: filepath.Join(dir, "journal"), dir: filepath.Join(dir, "work")}
	o := Options{Command: []string{os.Args[0]}, Dir: f.dir, Env: append(os.Environ(), fakeEnv+"=1", "FAKE_JOURNAL="+f.journal), Console: fstest.MapFS{
		"assets/excalidraw-1.2/fonts/Virgil/Virgil.woff2": {Data: []byte("font")}, "assets/excalidraw-1.2/fonts/Virgil/LICENSE.txt": {Data: []byte("OFL")}, "index.html": {Data: []byte("x")}}}
	if change != nil {
		change(&o)
	}
	f.Helper = New(o)
	t.Cleanup(func() { f.Stop(context.Background()) })
	return f
}

func (f *fixture) ask(what ...string) (Description, error) {
	elements := make([]json.RawMessage, 0, len(what))
	for _, w := range what {
		raw, _ := json.Marshal(w)
		elements = append(elements, raw)
	}
	return f.Describe(context.Background(), elements, nil, nil)
}

// pid asks and returns the process that answered.
func (f *fixture) pid() int {
	f.t.Helper()
	d, err := f.ask()
	if err != nil {
		f.t.Fatal(err)
	}
	var e struct{ PID int }
	if err := json.Unmarshal(d.Elements[0], &e); err != nil {
		f.t.Fatal(err)
	}
	return e.PID
}

func (f *fixture) did() []string {
	data, _ := os.ReadFile(f.journal)
	return strings.Split(strings.TrimSpace(string(data)), "\n")
}

func (f *fixture) count(what string) (n int) {
	for _, line := range f.did() {
		if strings.HasPrefix(line, what) {
			n++
		}
	}
	return n
}

func (f *fixture) wait(what string, ok func() bool) {
	f.t.Helper()
	for deadline := time.Now().Add(10 * time.Second); !ok(); time.Sleep(5 * time.Millisecond) {
		if time.Now().After(deadline) {
			f.t.Fatalf("waited in vain for %s; it did %q", what, f.did())
		}
	}
}

func TestStartsWithTheFirstRequestAndStays(t *testing.T) {
	f := newFixture(t, nil)
	if _, err := os.Stat(f.journal); err == nil {
		t.Fatal("it was started before anything was asked")
	}
	first, second := f.pid(), f.pid()
	if first != second || f.count("start") != 1 {
		t.Fatalf("two requests were answered by %d and %d: %q", first, second, f.did())
	}
}

func TestEndsAfterAnIdleTimeAndStartsAgain(t *testing.T) {
	f := newFixture(t, func(o *Options) { o.Idle = 50 * time.Millisecond })
	first := f.pid()
	f.wait("its end", func() bool { return f.count("end") == 1 })
	f.wait("the end of its process", func() bool { return errors.Is(procgroup.Probe(first), procgroup.ErrNotFound) })
	if second := f.pid(); second == first {
		t.Fatalf("the ended process %d answered", first)
	}
}

func TestDoesNotEndWhileItWorks(t *testing.T) {
	f := newFixture(t, func(o *Options) { o.Idle = 50 * time.Millisecond })
	first := f.pid()
	if _, err := f.ask("300ms"); err != nil {
		t.Fatal(err)
	}
	if f.count("start") != 1 {
		t.Fatalf("%d did not stay: %q", first, f.did())
	}
}

func TestRequestsWaitForEachOther(t *testing.T) {
	f := newFixture(t, func(o *Options) { o.Timeout = 5 * time.Second })
	var all sync.WaitGroup
	for range 10 {
		all.Go(func() {
			if _, err := f.ask("10ms"); err != nil {
				t.Error(err)
			}
		})
	}
	all.Wait()
	if f.count("ask") != 10 || f.count("start") != 1 {
		t.Fatalf("it did %q", f.did())
	}
}

func TestStartsAgainWhenItDies(t *testing.T) {
	f := newFixture(t, nil)
	d, err := f.ask("die once")
	if err != nil || string(d.Elements[0]) != `{"again":true}` {
		t.Fatalf("%s, %v", d.Elements, err)
	}
	if f.count("start") != 2 {
		t.Fatalf("it did %q", f.did())
	}
}

func TestARequestThatEndsItTwiceIsAnError(t *testing.T) {
	f := newFixture(t, nil)
	_, err := f.ask("die")
	if !errors.Is(err, ErrBroken) || f.count("ask die") != 2 {
		t.Fatalf("%v; it did %q", err, f.did())
	}
	if f.pid() == 0 {
		t.Fatal("no answer afterwards")
	}
}

func TestARequestThatTakesTooLongIsAnErrorAndNotTriedAgain(t *testing.T) {
	f := newFixture(t, func(o *Options) { o.Timeout = 200 * time.Millisecond })
	first := f.pid()
	_, err := f.ask("hang")
	if !errors.Is(err, ErrTooLong) || f.count("ask hang") != 1 {
		t.Fatalf("%v; it did %q", err, f.did())
	}
	f.wait("the end of the process that hangs", func() bool { return errors.Is(procgroup.Probe(first), procgroup.ErrNotFound) })
	f.pid()
}

// The time is that of a request itself, not of the ones before it.
func TestWaitingForItsTurnIsNotPartOfTheTime(t *testing.T) {
	f := newFixture(t, func(o *Options) { o.Timeout = 400 * time.Millisecond })
	var all sync.WaitGroup
	for range 4 {
		all.Go(func() {
			if _, err := f.ask("150ms"); err != nil {
				t.Error(err)
			}
		})
	}
	all.Wait()
}

func TestWhoGivesUpWaitingHoldsUpNobody(t *testing.T) {
	f := newFixture(t, nil)
	f.pid()
	ctx, cancel := context.WithTimeout(context.Background(), 50*time.Millisecond)
	defer cancel()
	if _, err := f.Describe(ctx, []json.RawMessage{json.RawMessage(`"300ms"`)}, nil, nil); !errors.Is(err, context.DeadlineExceeded) {
		t.Fatal(err)
	}
	f.pid()
	if f.count("start") != 1 {
		t.Fatalf("it did %q", f.did())
	}
}

func TestRefusalsAreForTheAgentAndFailuresAreNot(t *testing.T) {
	f := newFixture(t, nil)
	_, err := f.ask("refuse")
	var refusal *Refusal
	if !errors.As(err, &refusal) || refusal.Msg != `There is no element with the id "x".` {
		t.Fatal(err)
	}
	if _, err = f.ask("fail"); err == nil || errors.As(err, &refusal) || !strings.Contains(err.Error(), "TypeError") {
		t.Fatal(err)
	}
	if _, err = f.ask("babble"); !errors.Is(err, ErrBroken) {
		t.Fatal(err)
	}
}

func TestStopEndsItAtOnceAndForGood(t *testing.T) {
	f := newFixture(t, nil)
	pid := f.pid()
	done := make(chan error, 1)
	go func() {
		_, err := f.ask("hang")
		done <- err
	}()
	f.wait("the request", func() bool { return f.count("ask hang") == 1 })
	if err := f.Stop(context.Background()); err != nil {
		t.Fatal(err)
	}
	if err := <-done; !errors.Is(err, ErrStopped) {
		t.Fatal(err)
	}
	if err := procgroup.Probe(pid); !errors.Is(err, procgroup.ErrNotFound) {
		t.Fatalf("process %d is still there: %v", pid, err)
	}
	if _, err := f.ask(); !errors.Is(err, ErrStopped) || f.count("start") != 1 {
		t.Fatalf("%v; it did %q", err, f.did())
	}
}

func TestTakesTheFontsFromTheConsoleOnce(t *testing.T) {
	var seen []string
	f := newFixture(t, func(o *Options) {
		stale := filepath.Join(o.Dir, "fonts-1.1")
		if err := os.MkdirAll(stale, 0o700); err != nil {
			t.Fatal(err)
		}
		o.started = func(command []string) { seen = command }
	})
	f.pid()
	want := filepath.Join(f.dir, "fonts-1.2")
	if len(seen) < 2 || seen[len(seen)-2] != "--fonts" || seen[len(seen)-1] != want {
		t.Fatalf("started as %q", seen)
	}
	for name, content := range map[string]string{"Virgil/Virgil.woff2": "font", "Virgil/LICENSE.txt": "OFL"} {
		if data, err := os.ReadFile(filepath.Join(want, name)); err != nil || string(data) != content {
			t.Fatalf("%s: %q, %v", name, data, err)
		}
	}
	entries, _ := os.ReadDir(f.dir)
	if len(entries) != 1 {
		t.Fatalf("its folder also has %v", entries)
	}
	// They are not written again: a file that changed stays as it is.
	marked := filepath.Join(want, "Virgil/Virgil.woff2")
	if err := os.WriteFile(marked, []byte("mine"), 0o600); err != nil {
		t.Fatal(err)
	}
	again := New(f.o)
	defer again.Stop(context.Background())
	if _, err := again.Describe(context.Background(), nil, nil, nil); err != nil {
		t.Fatal(err)
	}
	if data, _ := os.ReadFile(marked); string(data) != "mine" {
		t.Fatalf("written again: %q", data)
	}
}

func TestFontsNextToTheProgramComeFirst(t *testing.T) {
	var seen []string
	own := t.TempDir()
	if err := os.Mkdir(filepath.Join(own, "fonts"), 0o700); err != nil {
		t.Fatal(err)
	}
	f := newFixture(t, func(o *Options) {
		o.Command = append(o.Command, filepath.Join(own, "main.js"))
		o.Console = nil
		o.started = func(command []string) { seen = command }
	})
	f.pid()
	if len(seen) == 0 || seen[len(seen)-1] != filepath.Join(own, "fonts") {
		t.Fatalf("started as %q", seen)
	}
}

func TestSaysWhatIsMissing(t *testing.T) {
	for name, c := range map[string]struct {
		change func(*Options)
		want   string
	}{
		"no program":   {func(o *Options) { o.Command = nil }, "LOOP_NOW_DRAWING_HELPER"},
		"no console":   {func(o *Options) { o.Console = nil }, "fonts"},
		"no fonts":     {func(o *Options) { o.Console = fstest.MapFS{"index.html": {}} }, "fonts"},
		"cannot start": {func(o *Options) { o.Command = []string{filepath.Join(t.TempDir(), "nothing")} }, "nothing"},
	} {
		t.Run(name, func(t *testing.T) {
			if _, err := newFixture(t, c.change).ask(); err == nil || !strings.Contains(err.Error(), c.want) {
				t.Fatal(err)
			}
		})
	}
}

var _ fs.FS = fstest.MapFS{}
