package app_test

import (
	"context"
	"encoding/json"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	"loop-now/internal/procgroup"
	"loop-now/internal/server/config"
)

// fakeDrawingHelper answers every request with what its process was started with.
const fakeDrawingHelper = `
let text = ''
process.stdin.on('data', (chunk) => {
  text += chunk
  for (let end; (end = text.indexOf('\n')) >= 0; text = text.slice(end + 1)) {
    const { id } = JSON.parse(text.slice(0, end))
    const saw = { pid: process.pid, args: process.argv.slice(2), flags: process.execArgv, dir: process.cwd(), env: process.env }
    process.stdout.write(JSON.stringify({ id, ok: true, result: { elements: [saw], bounds: null } }) + '\n')
  }
})
`

// The server runs the drawing program with its own Node when something is to be drawn, in a folder of its own under the
// work root, with little of the server's environment, and ends it when it stops.
func TestDrawingHelperRunsWithTheServer(t *testing.T) {
	if _, err := exec.LookPath("node"); err != nil {
		t.Skip("node not found")
	}
	t.Setenv("LOOP_NOW_TEST_PRIVATE", "of the server")
	entry := filepath.Join(t.TempDir(), "main.js")
	if err := os.WriteFile(entry, []byte(fakeDrawingHelper), 0o600); err != nil {
		t.Fatal(err)
	}
	fonts := filepath.Join(filepath.Dir(entry), "fonts")
	if err := os.Mkdir(fonts, 0o700); err != nil {
		t.Fatal(err)
	}
	w := newWorld(t)
	srv := w.start(func(c *config.Config) { c.DrawingHelper = entry })
	stopped := false
	defer func() {
		if !stopped {
			srv.stop()
		}
	}()

	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	d, err := srv.a.DrawingHelper.Describe(ctx, nil, nil, nil)
	if err != nil {
		t.Fatal(err)
	}
	var saw struct {
		PID   int
		Args  []string
		Flags []string
		Dir   string
		Env   map[string]string
	}
	if err := json.Unmarshal(d.Elements[0], &saw); err != nil {
		t.Fatal(err)
	}
	if !slices.Equal(saw.Args, []string{"--fonts", fonts}) || !slices.Equal(saw.Flags, []string{"--max-semi-space-size=2", "--optimize-for-size"}) {
		t.Fatalf("started with %v %v", saw.Flags, saw.Args)
	}
	if want, _ := filepath.EvalSymlinks(filepath.Join(w.cfg.WorkRoot, "platform", "drawing-helper")); saw.Dir != want {
		t.Fatalf("runs in %q, want %q", saw.Dir, want)
	}
	if saw.Env["LOOP_NOW_TEST_PRIVATE"] != "" || saw.Env["HOME"] == os.Getenv("HOME") {
		t.Fatal("the program has the server's environment")
	}

	srv.stop()
	stopped = true
	if err := procgroup.Probe(saw.PID); err == nil {
		t.Fatal("the program outlived the server")
	}
}

// A server without the program says so when something is to be drawn; everything else works.
func TestDrawingHelperNotConfigured(t *testing.T) {
	srv := newWorld(t).start(nil)
	defer srv.stop()
	_, err := srv.a.DrawingHelper.Describe(context.Background(), nil, nil, nil)
	if err == nil || !strings.Contains(err.Error(), config.EnvDrawingHelper) {
		t.Fatalf("without the program: %v", err)
	}
}
