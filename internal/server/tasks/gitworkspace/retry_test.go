package gitworkspace

import (
	"bytes"
	"context"
	"errors"
	"log/slog"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"
)

// drop is the answer of a flakyRemote that closes the connection without a word.
const drop = -1

// flakyRemote serves the fixture's origin over HTTP. Each try of git to reach it (its first request of a fetch or an
// ls-remote) gets what answer says: 0 to be served, drop, or an HTTP status.
type flakyRemote struct {
	tries  atomic.Int32
	answer func(try int) int
}

func (f fixture) serveOrigin(t *testing.T, answer func(try int) int) *flakyRemote {
	t.Helper()
	// Nothing of the person's git or proxy settings may stand between the test and its server.
	t.Setenv("GIT_CONFIG_GLOBAL", os.DevNull)
	t.Setenv("GIT_CONFIG_NOSYSTEM", "1")
	t.Setenv("no_proxy", "127.0.0.1")
	r := &flakyRemote{answer: answer}
	files := http.FileServer(http.Dir(f.root))
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, req *http.Request) {
		if strings.HasSuffix(req.URL.Path, "/info/refs") {
			switch status := r.answer(int(r.tries.Add(1))); status {
			case 0:
			case drop:
				conn, _, err := w.(http.Hijacker).Hijack()
				if err == nil {
					_ = conn.Close()
				}
				return
			default:
				http.Error(w, http.StatusText(status), status)
				return
			}
		}
		files.ServeHTTP(w, req)
	}))
	t.Cleanup(srv.Close)
	sh(t, f.remote, "update-server-info")
	sh(t, f.repo, "remote", "set-url", "origin", srv.URL+"/origin.git")
	return r
}

// setPauses replaces the pauses between the tries for one test.
func setPauses(t *testing.T, p ...time.Duration) {
	t.Helper()
	old := pauses
	pauses = p
	t.Cleanup(func() { pauses = old })
}

// setLongPause makes the only pause so long that a test which waits for it fails.
func setLongPause(t *testing.T) {
	t.Helper()
	setPauses(t, time.Hour)
	old := retryFor
	retryFor = 2 * time.Hour
	t.Cleanup(func() { retryFor = old })
}

// logged is a log the test can read while it is written.
type logged struct {
	mu  sync.Mutex
	buf bytes.Buffer
}

func (l *logged) Write(p []byte) (int, error) {
	l.mu.Lock()
	defer l.mu.Unlock()
	return l.buf.Write(p)
}

func (l *logged) lines() []string {
	l.mu.Lock()
	defer l.mu.Unlock()
	return strings.FieldsFunc(l.buf.String(), func(r rune) bool { return r == '\n' })
}

func (l *logged) logger() *slog.Logger { return slog.New(slog.NewTextHandler(l, nil)) }

func TestCreateTriesAgainWhenTheConnectionDrops(t *testing.T) {
	f := newRepo(t, true)
	tip := f.pushFromClone(t, "main", "remote-only")
	r := f.serveOrigin(t, func(try int) int {
		if try <= 2 {
			return drop
		}
		return 0
	})
	setPauses(t, 0, 0, 0)
	var log logged
	res, err := Create(context.Background(), f.git, Spec{Repository: f.repo, Path: f.path("t1"), Branch: "task/1-x", Log: log.logger()})
	if err != nil || res.BaseBranch != "main" || res.BaseCommit != tip {
		t.Fatalf("Create = %+v, %v; want main at %s after two dropped connections", res, err, tip)
	}
	if n := r.tries.Load(); n != 3 {
		t.Fatalf("the remote was tried %d times, want 3", n)
	}
	if lines := log.lines(); len(lines) != 2 || !strings.Contains(lines[0], "try=1") || !strings.Contains(lines[1], "try=2") {
		t.Fatalf("log = %q, want one line for each failed try", lines)
	}
}

// The remote's default branch is asked for in a second connection when the repository does not know it.
func TestCreateTriesAgainWhenAskingForTheDefaultBranchDrops(t *testing.T) {
	f := newRepo(t, true)
	sh(t, f.repo, "config", "remote.origin.followRemoteHEAD", "never")
	sh(t, f.repo, "remote", "set-head", "origin", "--delete")
	r := f.serveOrigin(t, func(try int) int {
		if try == 2 {
			return drop
		}
		return 0
	})
	setPauses(t, 0)
	res, err := Create(context.Background(), f.git, Spec{Repository: f.repo, Path: f.path("t1"), Branch: "task/1-x"})
	if err != nil || res.BaseBranch != "main" {
		t.Fatalf("Create = %+v, %v; want main", res, err)
	}
	if n := r.tries.Load(); n != 4 {
		t.Fatalf("the remote was asked %d times, want 4 (fetch and ls-remote, twice)", n)
	}
}

func TestCreateGivesUpWithTheLastReasonWhenTheRemoteStaysAway(t *testing.T) {
	f := newRepo(t, true)
	var back atomic.Bool
	r := f.serveOrigin(t, func(int) int {
		if back.Load() {
			return 0
		}
		return drop
	})
	setPauses(t, 0, 0, 0)
	var log logged
	spec := Spec{Repository: f.repo, Path: f.path("t1"), Branch: "task/1-x", Log: log.logger()}
	_, err := Create(context.Background(), f.git, spec)
	var e *Error
	if !errors.As(err, &e) || !strings.HasPrefix(err.Error(), "git fetch --quiet --no-tags origin: ") || !strings.Contains(err.Error(), "unable to access") {
		t.Fatalf("Create = %v, want git's own words for the last try", err)
	}
	if n := r.tries.Load(); n != 4 {
		t.Fatalf("the remote was tried %d times, want 4", n)
	}
	if lines := log.lines(); len(lines) != 4 {
		t.Fatalf("log = %q, want one line for each failed try", lines)
	}
	if _, err := os.Lstat(spec.Path); err == nil {
		t.Fatal("no worktree should be left after a failure")
	}
	back.Store(true)
	if _, err := Create(context.Background(), f.git, spec); err != nil {
		t.Fatalf("Create once the remote is back: %v", err)
	}
}

func TestCreateDoesNotTryAgainWhenAccessIsRefused(t *testing.T) {
	for _, status := range []int{http.StatusForbidden, http.StatusNotFound} {
		t.Run(http.StatusText(status), func(t *testing.T) {
			f := newRepo(t, true)
			r := f.serveOrigin(t, func(int) int { return status })
			setLongPause(t)
			ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
			defer cancel()
			var log logged
			_, err := Create(ctx, f.git, Spec{Repository: f.repo, Path: f.path("t1"), Branch: "task/1-x", Log: log.logger()})
			if err == nil || !strings.HasPrefix(err.Error(), "git fetch") || ctx.Err() != nil {
				t.Fatalf("Create = %v, want git's reason at once", err)
			}
			if n := r.tries.Load(); n != 1 {
				t.Fatalf("the remote was tried %d times, want once", n)
			}
			if lines := log.lines(); len(lines) != 1 {
				t.Fatalf("log = %q, want one line", lines)
			}
		})
	}
}

// While one task waits before its next try, another task of the same repository gets its worktree; cancelling the
// first ends its wait.
func TestThePauseHoldsNobodyUpAndEndsWhenCancelled(t *testing.T) {
	f := newRepo(t, true)
	r := f.serveOrigin(t, func(try int) int {
		if try == 1 {
			return drop
		}
		return 0
	})
	setLongPause(t)
	var log logged
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	first, second := make(chan error, 1), make(chan error, 1)
	go func() {
		_, err := Create(ctx, f.git, Spec{Repository: f.repo, Path: f.path("t1"), Branch: "task/1-x", Log: log.logger()})
		first <- err
	}()
	for deadline := time.Now().Add(30 * time.Second); len(log.lines()) == 0; time.Sleep(5 * time.Millisecond) {
		if time.Now().After(deadline) {
			t.Fatal("the first try did not fail")
		}
	}
	go func() {
		_, err := Create(context.Background(), f.git, Spec{Repository: f.repo, Path: f.path("t2"), Branch: "task/2-x"})
		second <- err
	}()
	select {
	case err := <-second:
		if err != nil {
			t.Fatalf("the second task: %v", err)
		}
	case <-time.After(30 * time.Second):
		t.Fatal("the second task waits for the pause of the first")
	}
	select {
	case err := <-first:
		t.Fatalf("the first task ended during its pause: %v", err)
	default:
	}
	cancel()
	select {
	case err := <-first:
		if !errors.Is(err, context.Canceled) {
			t.Fatalf("the cancelled task = %v, want context.Canceled", err)
		}
	case <-time.After(30 * time.Second):
		t.Fatal("cancelling does not end the pause")
	}
	if n := r.tries.Load(); n != 2 {
		t.Fatalf("the remote was tried %d times, want once by each task", n)
	}
}

// A try that took long by itself (a timeout) is not repeated: the pauses and the failed tries together stay in
// retryFor, so a task whose remote is away stops within about a minute.
func TestSlowTriesAreNotRepeated(t *testing.T) {
	var total time.Duration
	for i, p := range pauses {
		if i > 0 && p <= pauses[i-1] {
			t.Errorf("pauses %v do not grow", pauses)
		}
		total += p
	}
	if len(pauses) < 2 || total >= retryFor || retryFor >= time.Minute {
		t.Errorf("pauses %v (%s) within %s: want a few, within less than a minute", pauses, total, retryFor)
	}
	setPauses(t, 0, 0, 0)
	for _, c := range []struct {
		took time.Duration
		want int
	}{{time.Second, 4}, {retryFor/2 + time.Second, 2}, {retryFor + time.Second, 1}} {
		tries := 0
		err := reach(context.Background(), nil, func() error {
			tries++
			return &Error{Args: []string{"-C", "/r", "fetch", "origin"}, Output: "Connection closed by 192.0.2.1 port 443", Err: errors.New("exit status 128"), Took: c.took}
		})
		if err == nil || tries != c.want {
			t.Errorf("tries of %s each: %d (%v), want %d", c.took, tries, err, c.want)
		}
	}
}

// Only a failure to reach the remote is tried again; any other git failure stays as it is.
func TestOtherFailuresAreNotRepeated(t *testing.T) {
	setPauses(t, 0, 0)
	for _, failure := range []error{errors.New("the branch task/1-x already exists"),
		&Error{Args: []string{"-C", "/r", "worktree", "add"}, Output: "fatal: could not create leading directories", Err: errors.New("exit status 128")}} {
		tries := 0
		if err := reach(context.Background(), nil, func() error { tries++; return failure }); err != failure || tries != 1 {
			t.Errorf("%v: %d tries, %v", failure, tries, err)
		}
	}
}

func TestRefused(t *testing.T) {
	const tail = "\nfatal: Could not read from remote repository.\n\nPlease make sure you have the correct access rights\nand the repository exists.\n"
	for _, output := range []string{
		"git@github.com: Permission denied (publickey)." + tail,
		"ERROR: Repository not found." + tail,
		"ERROR: Permission to o/r.git denied to someone." + tail,
		"ERROR: The 'o' organization has enabled or enforced SAML SSO." + tail,
		"remote: \nremote: ERROR: The project you were looking for could not be found or you don't have permission to view it.\nremote: " + tail,
		"Host key verification failed." + tail,
		"Received disconnect from 192.0.2.1 port 22:2: Too many authentication failures\nDisconnected from 192.0.2.1 port 22" + tail,
		"fatal: '/gone/origin.git' does not appear to be a git repository" + tail,
		"fatal: 'origin' does not appear to be a git repository" + tail,
		"remote: Repository not found.\nfatal: repository 'https://github.com/o/r.git/' not found\n",
		"fatal: Authentication failed for 'https://github.com/o/r.git/'\n",
		"fatal: could not read Username for 'https://github.com': terminal prompts disabled\n",
		"fatal: could not read Password for 'https://someone@example.com': terminal prompts disabled\n",
		"fatal: unable to access 'https://github.com/o/r.git/': The requested URL returned error: 401\n",
		"remote: Write access to repository not granted.\nfatal: unable to access 'https://github.com/o/r.git/': The requested URL returned error: 403\n",
		"fatal: couldn't find remote ref refs/heads/gone\n",
	} {
		if !refused(output) {
			t.Errorf("waiting cannot help, yet it would be tried again: %q", output)
		}
	}
	for _, output := range []string{
		"Connection closed by 198.18.2.165 port 443" + tail,
		"kex_exchange_identification: read: Connection reset by peer\nConnection reset by 192.0.2.1 port 22" + tail,
		"kex_exchange_identification: Connection closed by remote host" + tail,
		"ssh_dispatch_run_fatal: Connection to 192.0.2.1 port 22: Broken pipe" + tail,
		"ssh: connect to host github.com port 22: Operation timed out" + tail,
		"ssh: connect to host github.com port 22: Connection refused" + tail,
		"ssh: Could not resolve hostname github.com: nodename nor servname provided, or not known" + tail,
		"fatal: unable to access 'https://github.com/o/r.git/': Could not resolve host: github.com\n",
		"fatal: unable to access 'https://github.com/o/r.git/': Empty reply from server\n",
		"fatal: unable to access 'https://github.com/o/r.git/': Failed to connect to github.com port 443 after 75002 ms: Couldn't connect to server\n",
		"fatal: unable to access 'https://github.com/o/r.git/': The requested URL returned error: 429\n",
		"fatal: unable to access 'https://github.com/o/r.git/': The requested URL returned error: 502\n",
		"error: RPC failed; curl 18 transfer closed with outstanding read data remaining\nfatal: early EOF\nfatal: fetch-pack: invalid index-pack output\n",
		"***\nUnauthorized access is prohibited; access denied to all others.\n***\nConnection closed by 192.0.2.1 port 22" + tail,
		"",
	} {
		if refused(output) {
			t.Errorf("a moment later it can work, yet it would not be tried again: %q", output)
		}
	}
}

// The end of a task fetches as well: a dropped connection must not leave a worktree whose work is all merged behind.
func TestInspectTriesAgainWhenTheConnectionDrops(t *testing.T) {
	f := newRepo(t, true)
	ctx := context.Background()
	path := f.path("t1")
	if _, err := Create(ctx, f.git, Spec{Repository: f.repo, Path: path, Branch: "task/1-x"}); err != nil {
		t.Fatal(err)
	}
	write(t, filepath.Join(path, "work"), "work\n")
	sh(t, path, "add", ".")
	sh(t, path, "commit", "-q", "-m", "work")
	// Pushed and merged elsewhere: only a fetch tells this repository.
	sh(t, path, "push", "-q", f.remote, "HEAD:refs/heads/main")
	r := f.serveOrigin(t, func(try int) int {
		if try == 1 {
			return drop
		}
		return 0
	})
	setPauses(t, 0)
	var log logged
	st, err := Inspect(ctx, f.git, path, "main", log.logger())
	if err != nil || !st.Merged || st.UnpushedCommits != 0 {
		t.Fatalf("Inspect = %+v, %v; want everything merged", st, err)
	}
	if n := r.tries.Load(); n != 2 || len(log.lines()) != 1 {
		t.Fatalf("%d tries, log %q; want two tries and one line", n, log.lines())
	}
}
