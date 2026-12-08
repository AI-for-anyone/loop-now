package pirpc

import (
	"context"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"loop-now/internal/server/executor/local/runturn"
	"loop-now/internal/testutil/testenv"
)

var fakepiBin string

func TestMain(m *testing.M) {
	dir, err := os.MkdirTemp("", "pirpc-fakepi-")
	if err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
	fakepiBin, err = buildFakepi(dir)
	if err != nil {
		fmt.Fprintln(os.Stderr, err)
		_ = os.RemoveAll(dir)
		os.Exit(1)
	}
	code := m.Run()
	_ = os.RemoveAll(dir)
	os.Exit(code)
}

func buildFakepi(dir string) (string, error) {
	root, err := moduleRoot()
	if err != nil {
		return "", err
	}
	out := testenv.Exe(filepath.Join(dir, "fakepi"))
	cmd := exec.Command("go", "build", "-o", out, "./internal/server/executor/local/fakepi")
	cmd.Dir = root
	if b, err := cmd.CombinedOutput(); err != nil {
		return "", fmt.Errorf("build fakepi: %v\n%s", err, b)
	}
	return out, nil
}

// moduleRoot looks for go.mod upwards from the current directory.
func moduleRoot() (string, error) {
	dir, err := os.Getwd()
	if err != nil {
		return "", err
	}
	for {
		if _, err := os.Stat(filepath.Join(dir, "go.mod")); err == nil {
			return dir, nil
		}
		parent := filepath.Dir(dir)
		if parent == dir {
			return "", errors.New("go.mod not found")
		}
		dir = parent
	}
}

func testCtx(t *testing.T) context.Context {
	t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	t.Cleanup(cancel)
	return ctx
}

type fakeProc struct {
	*Client
	cmd *exec.Cmd
	dir string
}

// startFake starts a fakepi RPC process; when the test ends it closes stdin and waits for the exit, killing it on
// timeout.
func startFake(t *testing.T, env []string, args ...string) *fakeProc {
	t.Helper()
	return startFakeWith(t, nil, env, args...)
}

// startFakeWith is startFake with the clock that times the model calls.
func startFakeWith(t *testing.T, clock runturn.Clock, env []string, args ...string) *fakeProc {
	t.Helper()
	dir := t.TempDir()
	cmd := exec.Command(fakepiBin, append([]string{"--mode", "rpc", "--offline", "--no-approve"}, args...)...)
	cmd.Dir = dir
	cmd.Env = append([]string{
		"PATH=/usr/bin:/bin",
		"HOME=" + dir,
		"PI_CODING_AGENT_DIR=" + filepath.Join(dir, "agent"),
	}, env...)
	c, err := start(cmd, clock)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() {
		_ = c.CloseStdin()
		select {
		case <-c.Done():
		case <-time.After(5 * time.Second):
			_ = cmd.Process.Kill()
			<-c.Done()
		}
	})
	return &fakeProc{Client: c, cmd: cmd, dir: dir}
}

func waitDone(t *testing.T, c *Client) {
	t.Helper()
	select {
	case <-c.Done():
	case <-time.After(10 * time.Second):
		t.Fatal("timed out waiting for the process to end")
	}
}

// recorder records TurnSink callbacks.
type recorder struct {
	mu     sync.Mutex
	deltas []string
	tools  []string
	first  chan struct{}
	once   sync.Once
}

func newRecorder() *recorder { return &recorder{first: make(chan struct{})} }

func (r *recorder) TextDelta(d string) {
	r.mu.Lock()
	r.deltas = append(r.deltas, d)
	r.mu.Unlock()
	r.once.Do(func() { close(r.first) })
}

func (r *recorder) ToolStarted(id, name string) {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.tools = append(r.tools, "start "+id+" "+name)
}

func (r *recorder) ToolEnded(id, name string, isError bool) {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.tools = append(r.tools, fmt.Sprintf("end %s %s %v", id, name, isError))
}

func (r *recorder) text() string {
	r.mu.Lock()
	defer r.mu.Unlock()
	return strings.Join(r.deltas, "")
}

func (r *recorder) snapshot() ([]string, []string) {
	r.mu.Lock()
	defer r.mu.Unlock()
	return append([]string(nil), r.deltas...), append([]string(nil), r.tools...)
}

func (r *recorder) waitFirst(t *testing.T) {
	t.Helper()
	select {
	case <-r.first:
	case <-time.After(10 * time.Second):
		t.Fatal("timed out waiting for the first text delta")
	}
}

type promptOut struct {
	res TurnResult
	err error
}

func goPrompt(ctx context.Context, c *Client, text string, sink TurnSink) <-chan promptOut {
	ch := make(chan promptOut, 1)
	go func() {
		res, err := c.Prompt(ctx, text, sink)
		ch <- promptOut{res, err}
	}()
	return ch
}

func recvPrompt(t *testing.T, ch <-chan promptOut) promptOut {
	t.Helper()
	select {
	case out := <-ch:
		return out
	case <-time.After(15 * time.Second):
		t.Fatal("timed out waiting for Prompt to return")
		return promptOut{}
	}
}

// realPi is the Pi a native test runs: the cli.js of an npm install of Pi and the node that runs it.
type realPi struct{ Node, CLI string }

// PackageDir is the root of the Pi package (cli.js is dist/bundle/cli.js in it).
func (p realPi) PackageDir() string { return filepath.Dir(filepath.Dir(filepath.Dir(p.CLI))) }

// installedPi returns the Pi named by LOOP_NOW_TEST_PI (a pi executable from an npm install, such as
// /opt/homebrew/bin/pi); the native tests run against a real Pi only when it is set, and are skipped otherwise.
func installedPi(t *testing.T) realPi {
	t.Helper()
	bin := os.Getenv("LOOP_NOW_TEST_PI")
	if bin == "" {
		t.Skip("set LOOP_NOW_TEST_PI to a pi from an npm install to run this test against a real Pi")
	}
	cli, err := filepath.EvalSymlinks(bin)
	if err != nil || filepath.Ext(cli) != ".js" {
		t.Fatalf("LOOP_NOW_TEST_PI must name a pi from an npm install (a cli.js): %s %v", cli, err)
	}
	node := filepath.Join(filepath.Dir(bin), "node")
	if _, err := os.Stat(node); err != nil {
		if node, err = exec.LookPath("node"); err != nil {
			t.Skip("no node next to pi or on PATH")
		}
	}
	return realPi{Node: node, CLI: cli}
}
