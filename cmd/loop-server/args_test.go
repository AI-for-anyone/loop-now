package main

import (
	"bytes"
	"context"
	"errors"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"loop-now/internal/server/config"
	"loop-now/internal/testutil/testenv"
)

// call runs route with recording writers and an admin stand-in, so no test here ever reaches the real start path.
type call struct {
	code      int
	start     bool
	stdout    string
	stderr    string
	adminArgs []string
}

func routeArgs(args ...string) call {
	var out, errs bytes.Buffer
	var c call
	c.code, c.start = route(args, &out, &errs, func(a []string) int {
		c.adminArgs = a
		return 7
	})
	c.stdout, c.stderr = out.String(), errs.String()
	return c
}

// The usage names what loop-server is, the settings most people need and every admin subcommand.
func checkUsage(t *testing.T, text string) {
	t.Helper()
	for _, want := range []string{
		"loop-server is the Loop Now server",
		"internal/server/config",
		config.EnvDataDir, config.EnvWorkRoot, config.EnvListenAddr,
		"loop-server version", "loop-server identity create", "loop-server token issue", "loop-server backup",
		"loop-server import-postgres",
	} {
		if !strings.Contains(text, want) {
			t.Errorf("usage is missing %q:\n%s", want, text)
		}
	}
}

// Every help form prints the usage to stdout and exits 0 without starting the server or running a subcommand.
func TestRouteHelp(t *testing.T) {
	for _, arg := range []string{"-h", "--help", "-help", "help"} {
		t.Run(arg, func(t *testing.T) {
			c := routeArgs(arg)
			if c.start || c.code != 0 {
				t.Fatalf("start=%v code=%d, want no start and exit 0", c.start, c.code)
			}
			if c.adminArgs != nil {
				t.Fatalf("help ran the admin subcommand with %q", c.adminArgs)
			}
			if c.stderr != "" {
				t.Fatalf("help wrote to stderr: %q", c.stderr)
			}
			checkUsage(t, c.stdout)
		})
	}
}

// An argument loop-server does not know is a usage error: one line naming it, then the usage, all on stderr; exit 2.
func TestRouteUnknownArgument(t *testing.T) {
	for _, args := range [][]string{{"--bogus"}, {"serve"}, {"-port", "8780"}, {""}} {
		t.Run(strings.Join(args, " "), func(t *testing.T) {
			c := routeArgs(args...)
			if c.start || c.code != 2 {
				t.Fatalf("start=%v code=%d, want no start and exit 2", c.start, c.code)
			}
			if c.adminArgs != nil {
				t.Fatalf("an unknown argument ran the admin subcommand with %q", c.adminArgs)
			}
			if c.stdout != "" {
				t.Fatalf("a usage error wrote to stdout: %q", c.stdout)
			}
			first, rest, _ := strings.Cut(c.stderr, "\n")
			if !strings.Contains(first, `"`+args[0]+`"`) {
				t.Fatalf("the first line does not name the argument %q: %q", args[0], first)
			}
			checkUsage(t, rest)
		})
	}
}

// With no arguments the server starts, exactly as the desktop app and the release bundle run it.
func TestRouteNoArguments(t *testing.T) {
	for _, args := range [][]string{nil, {}} {
		c := routeArgs(args...)
		if !c.start {
			t.Fatalf("no arguments did not start the server (code %d)", c.code)
		}
		if c.adminArgs != nil || c.stdout != "" || c.stderr != "" {
			t.Fatalf("no arguments printed or ran a subcommand: %+v", c)
		}
	}
}

// An admin subcommand, including the internal ones the server's own tool scripts call, still goes to admincli with
// all of its arguments, and its exit code is loop-server's.
func TestRouteAdminSubcommand(t *testing.T) {
	for _, args := range [][]string{{"version"}, {"token", "issue", "bot", "--expires-in", "1h"}, {"internal-db-cli", "x"}, {"internal-gcloud-cli"}} {
		t.Run(args[0], func(t *testing.T) {
			c := routeArgs(args...)
			if c.start || c.code != 7 {
				t.Fatalf("start=%v code=%d, want no start and the subcommand's exit code 7", c.start, c.code)
			}
			if strings.Join(c.adminArgs, "\x00") != strings.Join(args, "\x00") {
				t.Fatalf("admin got %q, want %q", c.adminArgs, args)
			}
			if c.stdout != "" || c.stderr != "" {
				t.Fatalf("routing printed something itself: %+v", c)
			}
		})
	}
}

// The real binary: --help prints the usage and touches nothing. Every folder the server would use points into the
// test's temp folder, and a timeout stops it, so even a regression that starts the server stays inside the test.
func TestBinaryHelpTouchesNoData(t *testing.T) {
	tmp := t.TempDir()
	bin := testenv.Exe(filepath.Join(tmp, "loop-server"))
	if out, err := exec.Command("go", "build", "-o", bin, ".").CombinedOutput(); err != nil {
		t.Fatalf("build failed: %v\n%s", err, out)
	}
	data, work, home := filepath.Join(tmp, "data"), filepath.Join(tmp, "work"), filepath.Join(tmp, "home")
	if err := os.Mkdir(data, 0o700); err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, bin, "--help")
	cmd.Env = []string{
		"PATH=/usr/bin:/bin", "HOME=" + home,
		config.EnvDataDir + "=" + data, config.EnvWorkRoot + "=" + work, config.EnvListenAddr + "=127.0.0.1:0",
	}
	var out, errs bytes.Buffer
	cmd.Stdout, cmd.Stderr = &out, &errs
	if err := cmd.Run(); err != nil {
		var exit *exec.ExitError
		if !errors.As(err, &exit) || ctx.Err() != nil {
			t.Fatalf("loop-server --help did not exit by itself: %v\nstderr: %s", err, errs.String())
		}
		t.Fatalf("loop-server --help exited with %d\nstderr: %s", exit.ExitCode(), errs.String())
	}
	checkUsage(t, out.String())
	if entries, err := os.ReadDir(data); err != nil || len(entries) != 0 {
		t.Fatalf("the data folder was touched: %v %v", entries, err)
	}
	for _, p := range []string{work, home} {
		if _, err := os.Stat(p); !os.IsNotExist(err) {
			t.Fatalf("%s was created (stat: %v)", p, err)
		}
	}
}
