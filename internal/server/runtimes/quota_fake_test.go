package runtimes_test

import (
	"bufio"
	"context"
	"encoding/json"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"loop-now/internal/procgroup"
	"loop-now/internal/server/runtimes"
)

// fakeCLIEnv names the folder of the stand-in CLIs: the test binary runs itself as one of them, under a link with the
// CLI's name. In the subfolder of that name, "answers" is what it answers to each command line, and each start appends
// a JSON line to "starts".
const fakeCLIEnv = "LOOP_NOW_TEST_FAKE_CLIS"

func TestMain(m *testing.M) {
	if root := os.Getenv(fakeCLIEnv); root != "" {
		playCLI(filepath.Join(root, filepath.Base(os.Args[0])))
		return
	}
	os.Exit(m.Run())
}

// fakeAnswer is how the stand-in answers one command line.
type fakeAnswer struct {
	Stdout, Stderr string
	Exit           int
	// Delay comes before the output.
	Delay time.Duration
	// Hang: after the output it stays, with a child process that holds its output open.
	Hang bool
	// LeaveChild: it exits and leaves such a child behind.
	LeaveChild bool
	// RateLimits is the result, or RateLimitsError the error, of account/rateLimits/read of a Codex app-server.
	RateLimits, RateLimitsError string
}

// fakeStart is one start of the stand-in.
type fakeStart struct {
	PID          int
	Args         []string
	Dir          string
	DirEntries   int
	NoAutoUpdate string
}

func playCLI(dir string) {
	if len(os.Args) > 1 && os.Args[1] == "stay" {
		time.Sleep(time.Minute)
		return
	}
	cwd, _ := os.Getwd()
	entries, _ := os.ReadDir(cwd)
	record(dir, fakeStart{PID: os.Getpid(), Args: os.Args[1:], Dir: cwd, DirEntries: len(entries), NoAutoUpdate: os.Getenv("AGY_CLI_DISABLE_AUTO_UPDATE")})
	b, _ := os.ReadFile(filepath.Join(dir, "answers"))
	answers := map[string]fakeAnswer{}
	_ = json.Unmarshal(b, &answers)
	a, ok := answers[strings.Join(os.Args[1:], " ")]
	if !ok {
		fmt.Fprintf(os.Stderr, "unexpected arguments: %q\n", os.Args[1:])
		os.Exit(64)
	}
	time.Sleep(a.Delay)
	if a.RateLimits != "" || a.RateLimitsError != "" {
		playAppServer(a)
		return
	}
	fmt.Fprint(os.Stdout, a.Stdout)
	fmt.Fprint(os.Stderr, a.Stderr)
	if a.Hang || a.LeaveChild {
		child := exec.Command(os.Args[0], "stay")
		child.Stdout, child.Stderr = os.Stdout, os.Stderr
		if child.Start() == nil {
			record(dir, fakeStart{PID: child.Process.Pid, Args: []string{"stay"}})
		}
	}
	if a.Hang {
		time.Sleep(time.Minute)
	}
	os.Exit(a.Exit)
}

func record(dir string, s fakeStart) {
	line, _ := json.Marshal(s)
	f, err := os.OpenFile(filepath.Join(dir, "starts"), os.O_APPEND|os.O_CREATE|os.O_WRONLY, 0o600)
	if err == nil {
		_, _ = f.Write(append(line, '\n'))
		_ = f.Close()
	}
}

// playAppServer answers as codex app-server does: account/rateLimits/read only after initialize and initialized.
func playAppServer(a fakeAnswer) {
	in := bufio.NewScanner(os.Stdin)
	ready := false
	for in.Scan() {
		var m struct {
			ID     json.RawMessage `json:"id"`
			Method string          `json:"method"`
		}
		_ = json.Unmarshal(in.Bytes(), &m)
		switch {
		case m.Method == "initialize":
			fmt.Printf(`{"id":%s,"result":{"userAgent":"fake","codexHome":"/fake"}}`+"\n", m.ID)
		case m.Method == "initialized":
			ready = true
			fmt.Println(`{"method":"skills/changed","params":{}}`)
		case m.Method == "account/rateLimits/read" && ready && a.RateLimitsError != "":
			fmt.Printf(`{"id":%s,"error":%s}`+"\n", m.ID, a.RateLimitsError)
		case m.Method == "account/rateLimits/read" && ready:
			fmt.Printf(`{"id":%s,"result":%s}`+"\n", m.ID, compactJSON(a.RateLimits))
		default:
			fmt.Printf(`{"id":%s,"error":{"code":-32600,"message":"unexpected %s"}}`+"\n", m.ID, m.Method)
		}
	}
}

func compactJSON(s string) string {
	var v any
	if err := json.Unmarshal([]byte(s), &v); err != nil {
		panic(err)
	}
	b, _ := json.Marshal(v)
	return string(b)
}

// fakeCLI is the test's side of a stand-in.
type fakeCLI struct {
	t   *testing.T
	dir string
}

func (f fakeCLI) answers(a map[string]fakeAnswer) {
	f.t.Helper()
	b, err := json.Marshal(a)
	if err != nil {
		f.t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(f.dir, "answers"), b, 0o600); err != nil {
		f.t.Fatal(err)
	}
}

// starts are the command lines it was started with, in order.
func (f fakeCLI) starts() []fakeStart {
	b, _ := os.ReadFile(filepath.Join(f.dir, "starts"))
	var out []fakeStart
	for line := range strings.Lines(string(b)) {
		var s fakeStart
		if json.Unmarshal([]byte(line), &s) == nil {
			out = append(out, s)
		}
	}
	return out
}

// ran are its starts with exactly these arguments (joined by spaces).
func (f fakeCLI) ran(args string) []fakeStart {
	return slices.DeleteFunc(f.starts(), func(s fakeStart) bool { return strings.Join(s.Args, " ") != args })
}

// allEnded fails when a process of the stand-in is still there.
func (f fakeCLI) allEnded() {
	f.t.Helper()
	for deadline := time.Now().Add(5 * time.Second); ; time.Sleep(20 * time.Millisecond) {
		left := slices.DeleteFunc(f.starts(), func(s fakeStart) bool { return !procgroup.ProcessAlive(s.PID) })
		if len(left) == 0 {
			return
		}
		if time.Now().After(deadline) {
			f.t.Fatalf("processes left: %+v", left)
		}
	}
}

// quotaWorld is a Quotas whose four CLIs are stand-ins, with a clock and Antigravity's kept login conclusion of its own.
type quotaWorld struct {
	*runtimes.Quotas
	t                        *testing.T
	claude, codex, grok, agy fakeCLI

	mu    sync.Mutex
	now   time.Time
	login string
}

func (w *quotaWorld) advance(d time.Duration) { w.mu.Lock(); w.now = w.now.Add(d); w.mu.Unlock() }
func (w *quotaWorld) setLogin(s string)       { w.mu.Lock(); w.login = s; w.mu.Unlock() }
func (w *quotaWorld) clock() time.Time        { w.mu.Lock(); defer w.mu.Unlock(); return w.now }

func newQuotaWorld(t *testing.T) *quotaWorld {
	t.Helper()
	exe, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	root := t.TempDir()
	w := &quotaWorld{t: t, now: time.Date(2026, 12, 22, 8, 0, 0, 0, time.UTC), login: "logged_in"}
	install := func(name string) (string, fakeCLI) {
		f := fakeCLI{t: t, dir: filepath.Join(root, name)}
		bin := filepath.Join(root, "bin", name)
		for _, dir := range []string{f.dir, filepath.Dir(bin)} {
			if err := os.MkdirAll(dir, 0o700); err != nil {
				t.Fatal(err)
			}
		}
		if err := os.Symlink(exe, bin); err != nil {
			t.Skipf("cannot link the stand-in CLI: %v", err)
		}
		return bin, f
	}
	env := []string{fakeCLIEnv + "=" + root, "HOME=" + root, "PATH=/usr/bin:/bin"}
	c := &runtimes.Checker{RealHome: func() (string, error) { return root, nil },
		UserPath:  func(context.Context) []string { return []string{filepath.Join(root, "empty")} },
		HelperEnv: func(context.Context, string) []string { return env },
		CodexEnv:  func(context.Context) []string { return env },
		ACPEnv:    func(context.Context) []string { return env },
		ACPLogin:  func(string) string { w.mu.Lock(); defer w.mu.Unlock(); return w.login }}
	c.ClaudeBin, w.claude = install("claude")
	c.CodexBin, w.codex = install("codex")
	c.GrokBin, w.grok = install("grok")
	c.AntigravityBin, w.agy = install("agy")
	w.claude.answers(claudeAnswers(claudeUsage))
	w.codex.answers(codexAnswers(codexUsage))
	w.grok.answers(grokAnswers(grokUsage))
	w.agy.answers(agyAnswers("1.5.20", agyUsage))
	w.Quotas = &runtimes.Quotas{Checker: c, TempDir: t.TempDir(), Now: w.clock}
	t.Cleanup(func() { w.Close(context.Background()) })
	return w
}

// settled lists until no CLI is being read, and returns the entries by runtime.
func (w *quotaWorld) settled(refresh bool) map[string]runtimes.Quota {
	w.t.Helper()
	list := w.List(refresh)
	for deadline := time.Now().Add(20 * time.Second); slices.ContainsFunc(list, func(q runtimes.Quota) bool { return q.Reading }); list = w.List(false) {
		if time.Now().After(deadline) {
			w.t.Fatalf("still reading: %+v", list)
		}
		time.Sleep(10 * time.Millisecond)
	}
	return byRuntime(list)
}

func byRuntime(list []runtimes.Quota) map[string]runtimes.Quota {
	out := map[string]runtimes.Quota{}
	for _, q := range list {
		out[q.Runtime] = q
	}
	return out
}
