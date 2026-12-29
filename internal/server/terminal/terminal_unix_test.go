//go:build unix

package terminal_test

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"regexp"
	"strconv"
	"strings"
	"sync"
	"syscall"
	"testing"
	"time"

	"github.com/google/uuid"

	"loop-now/internal/server/apperr"
	"loop-now/internal/server/browser/ws"
	"loop-now/internal/server/terminal"
)

// TestMain doubles as a helper program the shell under test starts: TERMINAL_TEST_HELPER=setsid starts a copy of
// itself in a new session that prints its process ID and sleeps, as `setsid` does for a tmux server.
func TestMain(m *testing.M) {
	switch os.Getenv("TERMINAL_TEST_HELPER") {
	case "setsid":
		self, _ := os.Executable()
		cmd := exec.Command(self)
		cmd.Env = append(os.Environ(), "TERMINAL_TEST_HELPER=sleep")
		cmd.Stdout, cmd.Stderr = os.Stdout, os.Stderr
		cmd.SysProcAttr = &syscall.SysProcAttr{Setsid: true}
		if err := cmd.Start(); err != nil {
			os.Exit(1)
		}
		os.Exit(0)
	case "sleep":
		fmt.Printf("ss=%d\n", os.Getpid())
		time.Sleep(time.Minute)
		os.Exit(0)
	}
	os.Exit(m.Run())
}

type env struct {
	t      *testing.T
	svc    *terminal.Service
	srv    *httptest.Server
	mu     sync.Mutex
	events []terminal.Event
	cancel map[string]context.CancelFunc
}

func newEnv(t *testing.T, o terminal.Options) *env {
	t.Helper()
	e := &env{t: t, cancel: map[string]context.CancelFunc{}}
	o.Shell = "/bin/sh"
	if o.Home == "" {
		o.Home = t.TempDir()
	}
	o.User = "tester"
	o.Locale = []string{"LANG=en_US.UTF-8"}
	if o.HangupGrace == 0 {
		o.HangupGrace = time.Second
	}
	o.OnEvent = func(ev terminal.Event) {
		e.mu.Lock()
		e.events = append(e.events, ev)
		e.mu.Unlock()
	}
	e.svc = terminal.New(o)
	e.srv = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		id := uuid.MustParse(r.URL.Query().Get("id"))
		by := terminal.Computer()
		if d := r.URL.Query().Get("device"); d != "" {
			by = terminal.Device(uuid.MustParse(d), "phone")
		}
		conn, err := ws.Upgrade(w, r, terminal.MaxInput)
		if err != nil {
			return
		}
		ctx, cancel := context.WithCancel(context.Background())
		if key := r.URL.Query().Get("key"); key != "" {
			e.mu.Lock()
			e.cancel[key] = cancel
			e.mu.Unlock()
		}
		_ = e.svc.Serve(ctx, id, conn, by)
		cancel()
	}))
	t.Cleanup(func() {
		e.srv.Close()
		ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
		defer cancel()
		e.svc.Shutdown(ctx)
	})
	return e
}

func (e *env) create() terminal.Info {
	e.t.Helper()
	info, err := e.svc.Create(terminal.Computer(), terminal.Start{Cols: 80, Rows: 24})
	if err != nil {
		e.t.Fatal(err)
	}
	return info
}

func (e *env) eventKinds() []string {
	e.mu.Lock()
	defer e.mu.Unlock()
	var out []string
	for _, ev := range e.events {
		out = append(out, ev.Kind)
	}
	return out
}

// client is one attached console: it collects the output and the text messages.
type client struct {
	t     *testing.T
	conn  *ws.Conn
	mu    sync.Mutex
	out   strings.Builder
	texts []map[string]any
	err   error
	done  chan struct{}
}

func (e *env) attach(id uuid.UUID, query string) *client {
	e.t.Helper()
	conn, err := ws.Dial("ws"+strings.TrimPrefix(e.srv.URL, "http")+"/?id="+id.String()+query, nil, 8<<20)
	if err != nil {
		e.t.Fatal(err)
	}
	c := &client{t: e.t, conn: conn, done: make(chan struct{})}
	go func() {
		defer close(c.done)
		for {
			bin, msg, err := conn.ReadMessage()
			c.mu.Lock()
			if err != nil {
				c.err = err
				c.mu.Unlock()
				return
			}
			if bin {
				c.out.Write(msg)
			} else {
				var m map[string]any
				_ = json.Unmarshal(msg, &m)
				c.texts = append(c.texts, m)
			}
			c.mu.Unlock()
		}
	}()
	e.t.Cleanup(func() { _ = conn.Close() })
	return c
}

func (c *client) send(s string) {
	c.t.Helper()
	if err := c.conn.WriteBinary([]byte(s)); err != nil {
		c.t.Fatal(err)
	}
}

func (c *client) resize(cols, rows int) {
	c.t.Helper()
	b, _ := json.Marshal(map[string]any{"type": "resize", "cols": cols, "rows": rows})
	if err := c.conn.WriteText(b); err != nil {
		c.t.Fatal(err)
	}
}

func (c *client) output() string {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.out.String()
}

// waitOutput waits until the output matches re and returns the first submatch (or the match).
func (c *client) waitOutput(re string) string {
	c.t.Helper()
	rx := regexp.MustCompile(re)
	deadline := time.Now().Add(10 * time.Second)
	for time.Now().Before(deadline) {
		if m := rx.FindStringSubmatch(c.output()); m != nil {
			return m[len(m)-1]
		}
		time.Sleep(20 * time.Millisecond)
	}
	c.t.Fatalf("no output matching %q; got:\n%s", re, c.output())
	return ""
}

func (c *client) waitText(typ string) map[string]any {
	c.t.Helper()
	deadline := time.Now().Add(10 * time.Second)
	for time.Now().Before(deadline) {
		c.mu.Lock()
		for _, m := range c.texts {
			if m["type"] == typ {
				c.mu.Unlock()
				return m
			}
		}
		c.mu.Unlock()
		time.Sleep(20 * time.Millisecond)
	}
	c.t.Fatalf("no %q message; got %v", typ, c.texts)
	return nil
}

// waitDriver waits until the last driver message says you == want.
func (c *client) waitDriver(want bool) {
	c.t.Helper()
	deadline := time.Now().Add(10 * time.Second)
	for time.Now().Before(deadline) {
		c.mu.Lock()
		var last map[string]any
		for _, m := range c.texts {
			if m["type"] == "driver" {
				last = m
			}
		}
		c.mu.Unlock()
		if last != nil && last["you"] == want {
			return
		}
		time.Sleep(20 * time.Millisecond)
	}
	c.t.Fatalf("no driver message with you=%v; got %v", want, c.texts)
}

// waitSize waits for a size message of cols × rows.
func (c *client) waitSize(cols, rows int) {
	c.t.Helper()
	deadline := time.Now().Add(10 * time.Second)
	for time.Now().Before(deadline) {
		c.mu.Lock()
		for _, m := range c.texts {
			if m["type"] == "size" && m["cols"] == float64(cols) && m["rows"] == float64(rows) {
				c.mu.Unlock()
				return
			}
		}
		c.mu.Unlock()
		time.Sleep(20 * time.Millisecond)
	}
	c.t.Fatalf("no size %dx%d; got %v", cols, rows, c.texts)
}

// waitClosed waits for the server to close the connection and returns its close code.
func (c *client) waitClosed() uint16 {
	c.t.Helper()
	select {
	case <-c.done:
	case <-time.After(10 * time.Second):
		c.t.Fatal("the connection did not close")
	}
	var ce *ws.CloseError
	if !errors.As(c.err, &ce) {
		c.t.Fatalf("closed without a close frame: %v", c.err)
	}
	return ce.Code
}

func alive(pid int) bool { return syscall.Kill(pid, 0) == nil }

func waitGone(t *testing.T, pid int) {
	t.Helper()
	deadline := time.Now().Add(10 * time.Second)
	for time.Now().Before(deadline) {
		if !alive(pid) {
			return
		}
		time.Sleep(50 * time.Millisecond)
	}
	t.Fatalf("process %d is still running", pid)
}

func TestAShellRunsOnAPseudoTerminal(t *testing.T) {
	e := newEnv(t, terminal.Options{})
	info := e.create()
	if info.State != terminal.StateRunning || info.Number != 1 || info.Cols != 80 || info.Rows != 24 || info.OpenedBy.Kind != terminal.ActorComputer {
		t.Fatalf("new terminal: %+v", info)
	}
	c := e.attach(info.ID, "")
	attached := c.waitText("attached")
	if term := attached["terminal"].(map[string]any); term["id"] != info.ID.String() {
		t.Fatalf("attached names the terminal: %v", attached)
	}
	c.waitText("live")
	// tty's own line break is not relied on: the uutils tty of Ubuntu 26.04 prints the name without one (fixed upstream
	// in September 2026).
	c.send("echo sum-$((40+2)); echo \"tty=$(tty)\"; stty size\n")
	c.waitOutput(`sum-42`)
	c.waitOutput(`tty=/dev/(pts/\d+|ttys\d+)`)
	c.waitOutput(`\n24 80\r?\n`)
	c.resize(100, 30)
	c.waitText("size")
	c.send("stty size\n")
	c.waitOutput(`\n30 100\r?\n`)
	if got, _ := e.svc.Get(info.ID); got.Cols != 100 || got.Rows != 30 || got.Viewers != 1 {
		t.Fatalf("size and viewers: %+v", got)
	}
	// UTF-8 passes through both ways.
	c.send("printf '%s\\n' \"中文-$((1+1))\"\n") // check-english: zh (Chinese text must pass the terminal both ways)
	c.waitOutput(`中文-2`)                       // check-english: zh (Chinese text must pass the terminal both ways)
	if kinds := e.eventKinds(); strings.Join(kinds, ",") != "opened,attached" {
		t.Fatalf("usage events: %v", kinds)
	}
}

// TestTheShellGetsACleanEnvironment: nothing of the server's environment reaches the shell.
func TestTheShellGetsACleanEnvironment(t *testing.T) {
	t.Setenv("LOOP_NOW_TEST_SECRET_MARKER", "marker-value-7f3a")
	t.Setenv("LOOP_NOW_DATA_DIR", "/should/not/leak")
	home := t.TempDir()
	e := newEnv(t, terminal.Options{Home: home})
	info := e.create()
	c := e.attach(info.ID, "")
	c.send("echo BEGIN$((1)); env; echo END$((1)); id -u\n")
	section := c.waitOutput(`(?s)BEGIN1\r?\n(.*)END1`)
	for _, bad := range []string{"marker-value-7f3a", "LOOP_NOW_", "/should/not/leak"} {
		if strings.Contains(section, bad) {
			t.Errorf("the shell's environment has %q:\n%s", bad, section)
		}
	}
	for _, want := range []string{"TERM=xterm-256color", "USER=tester", "LOGNAME=tester", "LANG=en_US.UTF-8", "SHELL=/bin/sh", "HOME=" + home} {
		if !strings.Contains(section, want) {
			t.Errorf("the shell's environment lacks %q:\n%s", want, section)
		}
	}
	// It runs as the server's own user.
	if uid := c.waitOutput(`END1\r?\n(\d+)\r?\n`); uid != strconv.Itoa(os.Getuid()) {
		t.Errorf("runs as uid %s, want %d", uid, os.Getuid())
	}
}

// TestAShellStartsInTheFolderItIsGiven: HOME stays the person's; the terminal names the Agent it was opened for.
func TestAShellStartsInTheFolderItIsGiven(t *testing.T) {
	home, agent := t.TempDir(), uuid.New()
	dir, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	e := newEnv(t, terminal.Options{Home: home})
	info, err := e.svc.Create(terminal.Computer(), terminal.Start{Dir: dir, AgentID: &agent})
	if err != nil {
		t.Fatal(err)
	}
	if info.AgentID == nil || *info.AgentID != agent || info.Cols != 80 || info.Rows != 24 {
		t.Fatalf("new terminal: %+v", info)
	}
	c := e.attach(info.ID, "")
	c.send("echo \"at=$(pwd -P) home=$HOME\"\n")
	c.waitOutput(`at=` + regexp.QuoteMeta(dir) + ` home=` + regexp.QuoteMeta(home))
	if plain := e.create(); plain.AgentID != nil {
		t.Fatalf("a terminal of nobody: %+v", plain)
	}
}

// TestReattachReplaysWhatScrolledBy: output while nobody is attached is there for the next console, then live
// output follows.
func TestReattachReplaysWhatScrolledBy(t *testing.T) {
	e := newEnv(t, terminal.Options{})
	info := e.create()
	first := e.attach(info.ID, "")
	first.send("(sleep 1; echo later-$((6*7))) &\n")
	first.waitOutput(`\[\d+\]|\d+\r?\n`)
	_ = first.conn.Close()
	time.Sleep(1500 * time.Millisecond)
	second := e.attach(info.ID, "")
	attached := second.waitText("attached")
	if attached["truncated"] != false {
		t.Fatalf("nothing was dropped: %v", attached)
	}
	second.waitText("live")
	second.waitOutput(`later-42`)
	second.send("echo again-$((2+3))\n")
	second.waitOutput(`again-5`)
}

func TestScrollbackKeepsTheRecentOutput(t *testing.T) {
	e := newEnv(t, terminal.Options{Scrollback: 4096})
	info := e.create()
	c := e.attach(info.ID, "")
	c.send("i=0; while [ $i -lt 1500 ]; do echo line-$i; i=$((i+1)); done; echo done-$((1))\n")
	c.waitOutput(`done-1`)
	_ = c.conn.Close()
	again := e.attach(info.ID, "")
	attached := again.waitText("attached")
	again.waitText("live")
	if attached["truncated"] != true {
		t.Fatalf("older output was dropped: %v", attached)
	}
	out := again.output()
	if len(out) > 4096 || !strings.Contains(out, "line-1499") || strings.Contains(out, "line-1\r\n") || !strings.HasPrefix(out, "line-") {
		t.Fatalf("the replay is the last 4 KiB from a line start (%d bytes): %q", len(out), out)
	}
}

func TestExitEndsTheTerminal(t *testing.T) {
	e := newEnv(t, terminal.Options{})
	info := e.create()
	c := e.attach(info.ID, "")
	c.send("exit 3\n")
	exit := c.waitText("exit")
	if exit["reason"] != "exited" || exit["exitCode"] != float64(3) {
		t.Fatalf("exit message: %v", exit)
	}
	if code := c.waitClosed(); code != terminal.CloseNormal {
		t.Fatalf("close code %d", code)
	}
	got, err := e.svc.Get(info.ID)
	if err != nil || got.State != terminal.StateEnded || *got.EndReason != terminal.EndExited || *got.ExitCode != 3 || got.EndedAt == nil {
		t.Fatalf("ended: %+v %v", got, err)
	}
	if kinds := strings.Join(e.eventKinds(), ","); kinds != "opened,attached,ended" {
		t.Fatalf("events: %s", kinds)
	}
	// Attaching to an ended one replays and ends.
	late := e.attach(info.ID, "")
	late.waitText("attached")
	if exit := late.waitText("exit"); exit["reason"] != "exited" {
		t.Fatalf("late exit: %v", exit)
	}
	if code := late.waitClosed(); code != terminal.CloseNormal {
		t.Fatalf("late close code %d", code)
	}
	// Closing an ended one takes it off the list.
	if err := e.svc.Close(context.Background(), info.ID, terminal.Computer()); err != nil {
		t.Fatal(err)
	}
	if _, err := e.svc.Get(info.ID); !apperr.Is(err, apperr.CodeNotFound) {
		t.Fatalf("off the list: %v", err)
	}
}

func pidFrom(t *testing.T, c *client, name string) int {
	t.Helper()
	pid, err := strconv.Atoi(c.waitOutput(name + `=(\d+)`))
	if err != nil {
		t.Fatal(err)
	}
	return pid
}

// TestClosingEndsTheWholeSession: background jobs, stopped ones too, end with the terminal; a program that left the
// session (setsid, like a tmux server) and one that ignores SIGHUP (nohup) keep running, as over SSH.
func TestClosingEndsTheWholeSession(t *testing.T) {
	e := newEnv(t, terminal.Options{})
	info := e.create()
	c := e.attach(info.ID, "")
	helper, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	c.send("sleep 1000 & echo bg=$!\n")
	bg := pidFrom(t, c, "bg")
	c.send(fmt.Sprintf("TERMINAL_TEST_HELPER=setsid '%s'\n", helper))
	ss := pidFrom(t, c, "ss")
	c.send("nohup sleep 1001 >/dev/null 2>&1 & echo nh=$!\n")
	nh := pidFrom(t, c, "nh")
	t.Cleanup(func() {
		_ = syscall.Kill(ss, syscall.SIGKILL)
		_ = syscall.Kill(nh, syscall.SIGKILL)
	})
	// Let the helper leave the session and nohup set SIGHUP to ignored.
	time.Sleep(500 * time.Millisecond)
	for _, pid := range []int{bg, ss, nh} {
		if !alive(pid) {
			t.Fatalf("process %d did not start", pid)
		}
	}
	by := terminal.Device(uuid.New(), "phone")
	if err := e.svc.Close(context.Background(), info.ID, by); err != nil {
		t.Fatal(err)
	}
	if exit := c.waitText("exit"); exit["reason"] != "closed" || exit["exitCode"] != nil {
		t.Fatalf("exit message: %v", exit)
	}
	waitGone(t, bg)
	if !alive(ss) {
		t.Error("a program that left the session was ended")
	}
	if !alive(nh) {
		t.Error("a program that ignores SIGHUP was ended")
	}
	e.mu.Lock()
	last := e.events[len(e.events)-1]
	e.mu.Unlock()
	if last.Kind != terminal.EventClosed || last.By == nil || *last.By.DeviceName != "phone" || *last.EndReason != terminal.EndClosed {
		t.Fatalf("closed by the device: %+v", last)
	}
}

// TestAShellThatIgnoresHangupIsKilled: the leader itself always ends, after the grace.
func TestAShellThatIgnoresHangupIsKilled(t *testing.T) {
	e := newEnv(t, terminal.Options{HangupGrace: 300 * time.Millisecond})
	info := e.create()
	c := e.attach(info.ID, "")
	c.send("trap '' HUP; echo trapped-$((1))\n")
	c.waitOutput(`trapped-1`)
	start := time.Now()
	if err := e.svc.Close(context.Background(), info.ID, terminal.Computer()); err != nil {
		t.Fatal(err)
	}
	if time.Since(start) > 5*time.Second {
		t.Fatalf("closing took %v", time.Since(start))
	}
	if got, _ := e.svc.Get(info.ID); got.State != terminal.StateEnded {
		t.Fatalf("ended: %+v", got)
	}
}

func TestIdleTerminalsEnd(t *testing.T) {
	e := newEnv(t, terminal.Options{IdleTimeout: 400 * time.Millisecond})
	nobody := e.create()
	watched := e.create()
	c := e.attach(watched.ID, "")
	c.waitText("live")
	attached := time.Now()
	deadline := attached.Add(10 * time.Second)
	for {
		got, _ := e.svc.Get(nobody.ID)
		if got.State == terminal.StateEnded {
			if *got.EndReason != terminal.EndIdle {
				t.Fatalf("nobody attached: %+v", got)
			}
			break
		}
		if time.Now().After(deadline) {
			t.Fatal("the terminal nobody attached to did not end")
		}
		time.Sleep(50 * time.Millisecond)
	}
	// Longer than the idle time with someone attached: still running.
	time.Sleep(time.Until(attached.Add(800 * time.Millisecond)))
	if got, _ := e.svc.Get(watched.ID); got.State != terminal.StateRunning {
		t.Fatalf("someone attached: %+v", got)
	}
	_ = c.conn.Close()
	deadline = time.Now().Add(5 * time.Second)
	for {
		if got, _ := e.svc.Get(watched.ID); got.State == terminal.StateEnded {
			break
		}
		if time.Now().After(deadline) {
			t.Fatal("did not end after the last console left")
		}
		time.Sleep(50 * time.Millisecond)
	}
}

func TestAtMostMaxRunning(t *testing.T) {
	e := newEnv(t, terminal.Options{MaxRunning: 2})
	a := e.create()
	e.create()
	if _, err := e.svc.Create(terminal.Computer(), terminal.Start{Cols: 80, Rows: 24}); !apperr.Is(err, apperr.CodeTerminalLimit) {
		t.Fatalf("a third: %v", err)
	}
	if err := e.svc.Close(context.Background(), a.ID, terminal.Computer()); err != nil {
		t.Fatal(err)
	}
	if third, err := e.svc.Create(terminal.Computer(), terminal.Start{Cols: 80, Rows: 24}); err != nil || third.Number != 3 {
		t.Fatalf("after closing one: %+v %v", third, err)
	}
	list := e.svc.List()
	if len(list) != 3 || list[0].Number != 2 || list[1].Number != 3 || list[2].State != terminal.StateEnded {
		t.Fatalf("running oldest first, then ended: %+v", list)
	}
}

func TestSwitchingOffEndsEveryTerminal(t *testing.T) {
	e := newEnv(t, terminal.Options{})
	a, b := e.create(), e.create()
	c := e.attach(a.ID, "")
	c.waitText("live")
	e.svc.EndAll(context.Background(), terminal.EndSwitchedOff)
	if exit := c.waitText("exit"); exit["reason"] != "switched_off" {
		t.Fatalf("exit: %v", exit)
	}
	for _, id := range []uuid.UUID{a.ID, b.ID} {
		if got, _ := e.svc.Get(id); got.State != terminal.StateEnded || *got.EndReason != terminal.EndSwitchedOff {
			t.Fatalf("ended: %+v", got)
		}
	}
}

// TestLosingAccessClosesTheConnection: dropping a device's viewers, or the request's context ending (the device
// was removed), closes its connections with 4003; the terminal keeps running.
func TestLosingAccessClosesTheConnection(t *testing.T) {
	e := newEnv(t, terminal.Options{})
	info := e.create()
	phone, other := uuid.New(), uuid.New()
	p := e.attach(info.ID, "&device="+phone.String())
	o := e.attach(info.ID, "&device="+other.String()+"&key=other")
	local := e.attach(info.ID, "")
	for _, c := range []*client{p, o, local} {
		c.waitText("live")
	}
	e.svc.DropViewers(func(d uuid.UUID) bool { return d == phone })
	if code := p.waitClosed(); code != terminal.CloseAccessLost {
		t.Fatalf("dropped: %d", code)
	}
	e.mu.Lock()
	cancel := e.cancel["other"]
	e.mu.Unlock()
	cancel()
	if code := o.waitClosed(); code != terminal.CloseAccessLost {
		t.Fatalf("context ended: %d", code)
	}
	local.send("echo still-$((9+1))\n")
	local.waitOutput(`still-10`)
	if got, _ := e.svc.Get(info.ID); got.State != terminal.StateRunning || got.Viewers != 1 {
		t.Fatalf("still running with one viewer: %+v", got)
	}
}

// TestTheSizeFollowsWhoTyped: the console that typed last sets the size, and the others hear it.
func TestTheSizeFollowsWhoTyped(t *testing.T) {
	e := newEnv(t, terminal.Options{})
	info := e.create()
	wide := e.attach(info.ID, "")
	narrow := e.attach(info.ID, "")
	wide.waitText("live")
	narrow.waitText("live")
	// Each console's messages travel on its own connection: wait until each size is announced before going on.
	wide.resize(120, 40)
	narrow.waitSize(120, 40)
	narrow.resize(60, 20)
	wide.waitSize(60, 20)
	wide.send("stty size\n")
	wide.waitOutput(`\n40 120\r?\n`)
	if got, _ := e.svc.Get(info.ID); got.Cols != 120 {
		t.Fatalf("the wide one typed: %+v", got)
	}
	narrow.send("stty size\n")
	narrow.waitOutput(`\n20 60\r?\n`)
}

func TestABadMessageClosesTheConnection(t *testing.T) {
	e := newEnv(t, terminal.Options{})
	info := e.create()
	c := e.attach(info.ID, "")
	c.waitText("live")
	if err := c.conn.WriteText([]byte(`{"type":"resize","cols":0,"rows":10}`)); err != nil {
		t.Fatal(err)
	}
	if code := c.waitClosed(); code != terminal.ClosePolicy {
		t.Fatalf("close code %d", code)
	}
}

func TestShutdownClosesWithGoingAway(t *testing.T) {
	e := newEnv(t, terminal.Options{})
	info := e.create()
	c := e.attach(info.ID, "")
	c.waitText("live")
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	e.svc.Shutdown(ctx)
	if code := c.waitClosed(); code != terminal.CloseGoingAway {
		t.Fatalf("close code %d", code)
	}
	if _, err := e.svc.Create(terminal.Computer(), terminal.Start{Cols: 80, Rows: 24}); err == nil {
		t.Fatal("no new terminal while stopping")
	}
	if kinds := strings.Join(e.eventKinds(), ","); kinds != "opened,attached" {
		t.Fatalf("a stop is not recorded: %s", kinds)
	}
}

// TestOneConsoleAnswersTheProgram: the terminal tells each console whether it is the one it follows (typed or
// resized last), so only that console's screen answers the program's questions, even at the same size.
func TestOneConsoleAnswersTheProgram(t *testing.T) {
	e := newEnv(t, terminal.Options{})
	info := e.create()
	first := e.attach(info.ID, "")
	first.waitText("live")
	first.waitDriver(true)
	second := e.attach(info.ID, "")
	second.waitText("live")
	second.waitDriver(false)
	// The same size as the first: the second still takes over by resizing.
	second.resize(80, 24)
	second.waitDriver(true)
	first.waitDriver(false)
	// Typing takes it back.
	first.send("echo back-$((2+2))\n")
	first.waitOutput(`back-4`)
	first.waitDriver(true)
	second.waitDriver(false)
	// The one followed leaves: the other one is followed now.
	_ = first.conn.Close()
	second.waitDriver(true)
	// The driver message comes before live, so a screen knows before it may answer.
	second.mu.Lock()
	var order []string
	for _, m := range second.texts {
		order = append(order, m["type"].(string))
	}
	second.mu.Unlock()
	if len(order) < 3 || order[0] != "attached" || order[1] != "driver" || order[2] != "live" {
		t.Fatalf("message order: %v", order)
	}
}
