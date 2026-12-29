// Package gitworkspace creates, inspects and removes the git worktree of a task. It runs the person's own git, as the
// person (their environment and HOME), never reads a credential, and only ever touches the one worktree it is given:
// it never prunes, resets, cleans, checks out or pushes anything of the person's.
package gitworkspace

import (
	"bytes"
	"context"
	"errors"
	"fmt"
	"log/slog"
	"os"
	"os/exec"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"sync"
	"time"

	"loop-now/internal/procgroup"
)

// Timeout bounds one git command; a fetch over a slow network is the longest.
var Timeout = 5 * time.Minute

// observe, when set (by tests), sees the arguments of every git command before it runs.
var observe func(args []string)

// baseFile is kept in the worktree's own administrative folder (removed with the worktree) and records the base the
// worktree was created from, so a preparation that is run again adopts the worktree with the same result.
const baseFile = "loop-now-base"

// Spec says which worktree to create.
type Spec struct {
	// Repository is the root of the repository's main work tree (see Resolve).
	Repository string
	// Path is the folder of the new worktree; it must not exist yet unless it is this worktree already.
	Path   string
	Branch string
	// BaseBranch is empty for the remote's default branch, or the current branch without a remote.
	BaseBranch string
	// BranchGiven allows Branch to exist already (when no work tree has it checked out): it is then used as it is.
	BranchGiven bool
	// Log gets one line for each failed try to reach the remote; nil for none.
	Log *slog.Logger
}

// Result is the base a worktree was created from.
type Result struct {
	BaseBranch string
	BaseCommit string
}

// Status is what removing a worktree would lose.
type Status struct {
	// UncommittedFiles counts files with uncommitted changes, untracked files included and ignored ones not.
	UncommittedFiles int
	// UnpushedCommits counts commits of the worktree's HEAD that are on no branch of the remote and not on the branch's
	// upstream (without a remote: not in the local base). It is 0 as well when HEAD is on a branch whose changes are on
	// the remote's base or another of its branches as copies made since HEAD's commit: squash- or rebase-merged.
	UnpushedCommits int
	// Merged reports that every commit of HEAD is in the base (on the remote when there is one).
	Merged bool
	// Missing reports that the worktree folder is gone.
	Missing bool
}

// Error is a git command that failed; Error() carries git's own message.
type Error struct {
	Args   []string
	Output string
	Err    error
	// Took is how long a command run on its own took.
	Took time.Duration
}

func (e *Error) Error() string {
	msg := strings.TrimSpace(e.Output)
	if msg == "" {
		msg = e.Err.Error()
	}
	return "git " + strings.Join(subcommand(e.Args), " ") + ": " + msg
}
func (e *Error) Unwrap() error { return e.Err }

// subcommand drops "-C <dir>" so a message names what git was asked to do, not where.
func subcommand(args []string) []string {
	if len(args) >= 2 && args[0] == "-C" {
		return args[2:]
	}
	return args
}

func run(ctx context.Context, git string, args ...string) (string, error) {
	return runInput(ctx, git, "", args...)
}

// runInput runs git with input on its standard input (none when input is empty).
func runInput(ctx context.Context, git, input string, args ...string) (string, error) {
	if observe != nil {
		observe(args)
	}
	ctx, cancel := context.WithTimeout(ctx, Timeout)
	defer cancel()
	cmd := command(ctx, git, args)
	if input != "" {
		cmd.Stdin = strings.NewReader(input)
	}
	var stdout, stderr bytes.Buffer
	cmd.Stdout, cmd.Stderr = &stdout, &stderr
	began := time.Now()
	if err := procgroup.Run(cmd); err != nil {
		e := failed(ctx, args, stderr.String(), err)
		e.Took = time.Since(began)
		return "", e
	}
	return strings.TrimRight(stdout.String(), "\n"), nil
}

func command(ctx context.Context, git string, args []string) *exec.Cmd {
	cmd := exec.CommandContext(ctx, git, args...)
	cmd.Env = append(os.Environ(), "GIT_TERMINAL_PROMPT=0", "LC_ALL=C")
	// A fetch starts helpers (ssh, credential helpers): a timeout ends the whole group, not only git.
	cmd.Cancel = procgroup.Cancel(cmd)
	cmd.WaitDelay = 10 * time.Second
	return cmd
}

func failed(ctx context.Context, args []string, output string, err error) *Error {
	if ctx.Err() != nil {
		err = fmt.Errorf("timed out after %s: %w", Timeout, ctx.Err())
	}
	return &Error{Args: args, Output: output, Err: err}
}

// pipe runs git with the arguments first, input on its standard input, into git with the arguments second, and returns
// what the second printed. The two are connected by an operating system pipe, so a large output is never held whole.
func pipe(ctx context.Context, git, input string, first, second []string) (string, error) {
	if observe != nil {
		observe(first)
		observe(second)
	}
	ctx, cancel := context.WithTimeout(ctx, Timeout)
	defer cancel()
	r, w, err := os.Pipe()
	if err != nil {
		return "", err
	}
	a, b := command(ctx, git, first), command(ctx, git, second)
	var errA, errB, out bytes.Buffer
	a.Stdin, a.Stdout, a.Stderr = strings.NewReader(input), w, &errA
	b.Stdin, b.Stdout, b.Stderr = r, &out, &errB
	if err := procgroup.Start(a); err != nil {
		_, _ = r.Close(), w.Close()
		return "", failed(ctx, first, "", err)
	}
	_ = w.Close() // the first git holds its own copy; the second sees the end of its input when the first exits
	if err := procgroup.Start(b); err != nil {
		_ = r.Close()
		cancel()
		_ = a.Wait()
		return "", failed(ctx, second, "", err)
	}
	_ = r.Close()
	waitA, waitB := a.Wait(), b.Wait()
	switch {
	case waitB != nil: // the first then fails only because nobody reads it
		return "", failed(ctx, second, errB.String(), waitB)
	case waitA != nil:
		return "", failed(ctx, first, errA.String(), waitA)
	}
	return strings.TrimRight(out.String(), "\n"), nil
}

// ok runs a git command whose exit status is its answer (show-ref --verify, merge-base --is-ancestor).
func ok(ctx context.Context, git string, args ...string) (bool, error) {
	_, err := run(ctx, git, args...)
	var exit *exec.ExitError
	if e, isGit := err.(*Error); isGit && errors.As(e.Err, &exit) && exit.ExitCode() == 1 {
		return false, nil
	}
	return err == nil, err
}

// locks serializes the changes made to one repository, so tasks starting at the same moment do not trip over git's
// own locks.
var locks sync.Map

func lock(repository string) func() {
	m, _ := locks.LoadOrStore(repository, &sync.Mutex{})
	mu := m.(*sync.Mutex)
	mu.Lock()
	return mu.Unlock
}

// Resolve returns the root of the main work tree of the repository path lies in, with symlinks resolved. It accepts a
// subfolder, the main work tree itself, or any linked worktree of the repository.
func Resolve(ctx context.Context, git, path string) (string, error) {
	dir, err := filepath.EvalSymlinks(path)
	if err != nil {
		return "", err
	}
	inside, err := run(ctx, git, "-C", dir, "rev-parse", "--is-inside-work-tree")
	if err != nil {
		return "", err
	}
	if inside != "true" {
		return "", fmt.Errorf("%s is not inside a git work tree", path)
	}
	trees, err := worktrees(ctx, git, dir)
	if err != nil {
		return "", err
	}
	if len(trees) == 0 || trees[0].bare {
		return "", fmt.Errorf("the repository of %s has no main work tree", path)
	}
	return filepath.EvalSymlinks(trees[0].path)
}

type worktree struct {
	path, branch string
	bare         bool
}

// worktrees lists the work trees of the repository dir is in; the first is the main one.
func worktrees(ctx context.Context, git, dir string) ([]worktree, error) {
	out, err := run(ctx, git, "-C", dir, "worktree", "list", "--porcelain", "-z")
	if err != nil {
		return nil, err
	}
	var list []worktree
	for _, line := range strings.Split(out, "\x00") {
		switch {
		case strings.HasPrefix(line, "worktree "):
			list = append(list, worktree{path: strings.TrimPrefix(line, "worktree ")})
		case len(list) == 0:
		case strings.HasPrefix(line, "branch "):
			list[len(list)-1].branch = strings.TrimPrefix(line, "branch refs/heads/")
		case line == "bare":
			list[len(list)-1].bare = true
		}
	}
	return list, nil
}

func samePath(a, b string) bool {
	if a == b {
		return true
	}
	ra, ea := filepath.EvalSymlinks(a)
	rb, eb := filepath.EvalSymlinks(b)
	return ea == nil && eb == nil && ra == rb
}

// BranchName is the generated branch of a task: task/<number>-<slug>, where the slug keeps lower-case ASCII letters
// and digits of the title, turns every other run into one "-", and is at most 40 characters; task/<number> when the
// title has no ASCII letter or digit.
func BranchName(number int, title string) string {
	var b strings.Builder
	dash := false
	for _, r := range strings.ToLower(title) {
		if r >= 'a' && r <= 'z' || r >= '0' && r <= '9' {
			if dash && b.Len() > 0 {
				b.WriteByte('-')
			}
			dash = false
			b.WriteRune(r)
			continue
		}
		dash = true
	}
	slug := b.String()
	if len(slug) > 40 {
		slug = strings.TrimRight(slug[:40], "-")
	}
	if slug == "" {
		return "task/" + strconv.Itoa(number)
	}
	return "task/" + strconv.Itoa(number) + "-" + slug
}

// ValidBranch applies the rules of `git check-ref-format --branch` without calling git; HEAD is refused too.
func ValidBranch(name string) bool {
	if name == "" || name == "@" || name == "HEAD" || strings.HasPrefix(name, "-") || strings.HasPrefix(name, "/") ||
		strings.HasSuffix(name, "/") || strings.HasSuffix(name, ".") || strings.Contains(name, "..") ||
		strings.Contains(name, "//") || strings.Contains(name, "@{") {
		return false
	}
	for _, r := range name {
		if r < 0x20 || r == 0x7f || strings.ContainsRune(" ~^:?*[\\", r) {
			return false
		}
	}
	for _, part := range strings.Split(name, "/") {
		if strings.HasPrefix(part, ".") || strings.HasSuffix(part, ".lock") {
			return false
		}
	}
	return true
}

// remote is the remote a repository's base comes from: origin when there is one, else the first; "" without one.
func remote(ctx context.Context, git, repository string) (string, error) {
	out, err := run(ctx, git, "-C", repository, "remote")
	if err != nil {
		return "", err
	}
	names := strings.Fields(out)
	if len(names) == 0 {
		return "", nil
	}
	if slices.Contains(names, "origin") {
		return "origin", nil
	}
	slices.Sort(names)
	return names[0], nil
}

func refExists(ctx context.Context, git, dir, ref string) (bool, error) {
	return ok(ctx, git, "-C", dir, "show-ref", "--verify", "--quiet", ref)
}

// base resolves the base branch and its commit: from the freshly fetched remote when there is one, else locally.
func base(ctx context.Context, git, repository, branch string) (Result, error) {
	r, err := remote(ctx, git, repository)
	if err != nil {
		return Result{}, err
	}
	if r == "" {
		if branch == "" {
			current, e := run(ctx, git, "-C", repository, "symbolic-ref", "--quiet", "--short", "HEAD")
			if e != nil {
				return Result{}, fmt.Errorf("the repository has no remote and its checkout is not on a branch; name a base branch")
			}
			branch = current
		}
		commit, e := run(ctx, git, "-C", repository, "rev-parse", "--verify", "--quiet", "refs/heads/"+branch+"^{commit}")
		if e != nil {
			return Result{}, fmt.Errorf("the base branch %s does not exist", branch)
		}
		return Result{BaseBranch: branch, BaseCommit: commit}, nil
	}
	if _, err := run(ctx, git, "-C", repository, "fetch", "--quiet", "--no-tags", r); err != nil {
		return Result{}, err
	}
	if branch == "" {
		head, e := run(ctx, git, "-C", repository, "symbolic-ref", "--quiet", "refs/remotes/"+r+"/HEAD")
		if e == nil {
			branch = strings.TrimPrefix(head, "refs/remotes/"+r+"/")
		} else {
			out, e := run(ctx, git, "-C", repository, "ls-remote", "--symref", r, "HEAD")
			if e != nil {
				return Result{}, e
			}
			for _, line := range strings.Split(out, "\n") {
				if rest, found := strings.CutPrefix(line, "ref: refs/heads/"); found {
					branch, _, _ = strings.Cut(rest, "\t")
				}
			}
			if branch == "" {
				return Result{}, fmt.Errorf("the remote %s has no default branch; name a base branch", r)
			}
		}
	}
	commit, err := run(ctx, git, "-C", repository, "rev-parse", "--verify", "--quiet", "refs/remotes/"+r+"/"+branch+"^{commit}")
	if err != nil {
		return Result{}, fmt.Errorf("the base branch %s is not on the remote %s", branch, r)
	}
	return Result{BaseBranch: branch, BaseCommit: commit}, nil
}

// Create creates the worktree at spec.Path on spec.Branch, starting from the base. When spec.Path is already a work tree
// of the repository on spec.Branch (a preparation run again after a restart), it returns the base recorded when it was
// created, without touching it. When the remote cannot be reached it tries again for a while (see reach).
func Create(ctx context.Context, git string, spec Spec) (Result, error) {
	if !filepath.IsAbs(spec.Path) || !ValidBranch(spec.Branch) || spec.BaseBranch != "" && !ValidBranch(spec.BaseBranch) {
		return Result{}, fmt.Errorf("invalid worktree request")
	}
	var res Result
	err := reach(ctx, spec.Log, func() (err error) {
		res, err = create(ctx, git, spec)
		return err
	})
	return res, err
}

// create is one try of Create. It holds the repository's lock and looks at everything anew: other tasks may have
// changed the repository since an earlier try.
func create(ctx context.Context, git string, spec Spec) (Result, error) {
	defer lock(spec.Repository)()
	trees, err := worktrees(ctx, git, spec.Repository)
	if err != nil {
		return Result{}, err
	}
	if _, err := os.Lstat(spec.Path); err == nil {
		for _, w := range trees {
			if samePath(w.path, spec.Path) && w.branch == spec.Branch {
				return recorded(ctx, git, spec.Path)
			}
		}
		return Result{}, fmt.Errorf("%s already exists and is not this task's worktree", spec.Path)
	}
	for _, w := range trees {
		if w.branch == spec.Branch {
			return Result{}, fmt.Errorf("the branch %s is checked out in %s", spec.Branch, w.path)
		}
	}
	exists, err := refExists(ctx, git, spec.Repository, "refs/heads/"+spec.Branch)
	if err != nil {
		return Result{}, err
	}
	if exists && !spec.BranchGiven {
		return Result{}, fmt.Errorf("the branch %s already exists", spec.Branch)
	}
	res, err := base(ctx, git, spec.Repository, spec.BaseBranch)
	if err != nil {
		return Result{}, err
	}
	if err := os.MkdirAll(filepath.Dir(spec.Path), 0o700); err != nil {
		return Result{}, err
	}
	args := []string{"-C", spec.Repository, "worktree", "add", "--quiet"}
	if exists {
		args = append(args, spec.Path, spec.Branch)
	} else {
		args = append(args, "--no-track", "-b", spec.Branch, spec.Path, res.BaseCommit)
	}
	if _, err := run(ctx, git, args...); err != nil {
		return Result{}, err
	}
	admin, err := adminDir(ctx, git, spec.Path)
	if err == nil {
		err = os.WriteFile(filepath.Join(admin, baseFile), []byte(res.BaseBranch+"\n"+res.BaseCommit+"\n"), 0o600)
	}
	if err != nil {
		_, _ = run(ctx, git, "-C", spec.Repository, "worktree", "remove", "--force", spec.Path)
		return Result{}, err
	}
	return res, nil
}

// adminDir is the worktree's own folder inside the repository's git directory.
func adminDir(ctx context.Context, git, path string) (string, error) {
	return run(ctx, git, "-C", path, "rev-parse", "--path-format=absolute", "--git-dir")
}

func recorded(ctx context.Context, git, path string) (Result, error) {
	admin, err := adminDir(ctx, git, path)
	if err != nil {
		return Result{}, err
	}
	data, err := os.ReadFile(filepath.Join(admin, baseFile))
	if err != nil {
		return Result{}, fmt.Errorf("%s is a worktree Loop Now did not finish creating: %w", path, err)
	}
	lines := strings.Split(strings.TrimSpace(string(data)), "\n")
	if len(lines) != 2 {
		return Result{}, fmt.Errorf("the base recorded for %s cannot be read", path)
	}
	return Result{BaseBranch: lines[0], BaseCommit: lines[1]}, nil
}

// Inspect says what removing the worktree at path would lose. With a remote it fetches first, trying again for a while
// when the remote cannot be reached (see reach; log gets a line for each failed try, nil for none); when the fetch
// fails it counts with what is known locally, which can only make it keep more. It only reads the repository: besides
// that fetch, nothing is written to it.
func Inspect(ctx context.Context, git, path, baseBranch string, log *slog.Logger) (Status, error) {
	if _, err := os.Stat(path); errors.Is(err, os.ErrNotExist) {
		return Status{Missing: true}, nil
	} else if err != nil {
		return Status{}, err
	}
	if baseBranch == "" {
		// A task cancelled before its record said which base it took: the worktree knows.
		if res, err := recorded(ctx, git, path); err == nil {
			baseBranch = res.BaseBranch
		}
	}
	var st Status
	var err error
	if st.UncommittedFiles, err = Uncommitted(ctx, git, path); err != nil {
		return Status{}, err
	}
	r, err := remote(ctx, git, path)
	if err != nil {
		return Status{}, err
	}
	var baseRef, branch string
	var own []string
	if b, e := run(ctx, git, "-C", path, "symbolic-ref", "--quiet", "--short", "HEAD"); e == nil {
		branch = b // "" for a detached HEAD
	}
	if r == "" {
		baseRef = "refs/heads/" + baseBranch
	} else {
		_ = reach(ctx, log, func() error {
			_, err := run(ctx, git, "-C", path, "fetch", "--quiet", "--no-tags", r)
			return err
		})
		baseRef = "refs/remotes/" + r + "/" + baseBranch
		if branch != "" {
			own = append(own, "refs/remotes/"+r+"/"+branch)
			if up, e := run(ctx, git, "-C", path, "rev-parse", "--symbolic-full-name", "--verify", "--quiet", "@{upstream}"); e == nil && up != "" {
				own = append(own, up)
			}
		}
	}
	notIn := []string{}
	if baseBranch == "" || !ValidBranch(baseBranch) {
		baseRef = "" // no known base: every commit counts as existing only here
	} else if found, err := refExists(ctx, git, path, baseRef); err != nil {
		return Status{}, err
	} else if found {
		notIn = append(notIn, baseRef)
	} else {
		baseRef = ""
	}
	merged, err := count(ctx, git, path, notIn)
	if err != nil {
		return Status{}, err
	}
	st.Merged = merged == 0 && len(notIn) == 1
	for _, ref := range own {
		if found, err := refExists(ctx, git, path, ref); err != nil {
			return Status{}, err
		} else if found && !slices.Contains(notIn, ref) {
			notIn = append(notIn, ref)
		}
	}
	if r != "" {
		// A commit on any branch of the remote is pushed: a pull request merged into another branch than the base
		// (and its own branch deleted) loses nothing either. Without a remote only the base counts, never another
		// local branch.
		notIn = append(notIn, "--remotes="+r)
	}
	if st.UnpushedCommits, err = count(ctx, git, path, notIn); err != nil {
		return Status{}, err
	}
	if st.UnpushedCommits > 0 && branch != "" {
		// A detached HEAD is left out: its commits are on no branch at all.
		found, err := copied(ctx, git, path, r, baseRef, branch, notIn)
		if err != nil {
			return Status{}, err
		}
		if found {
			st.UnpushedCommits = 0
		}
	}
	return st, nil
}

// count counts the commits of HEAD that are in none of refs (refs or --remotes=<remote>).
func count(ctx context.Context, git, path string, refs []string) (int, error) {
	args := append([]string{"-C", path, "rev-list", "--count", "HEAD"}, "--not")
	args = append(args, refs...)
	out, err := run(ctx, git, args...)
	if err != nil {
		return 0, err
	}
	return strconv.Atoi(strings.TrimSpace(out))
}

// Bounds of the search for copies of unpushed commits. They keep it quick in a large repository; a copy beyond them
// is not found, which only keeps a worktree.
const (
	maxTargets    = 30  // branches looked in, the most recently updated first
	maxUnpushed   = 200 // unpushed commits; with more, no copy is looked for
	maxPaths      = 200 // paths that pick the candidate commits on a branch
	maxCandidates = 200 // candidate commits looked at on one branch
)

// copied reports whether the changes of HEAD's unpushed commits (those of HEAD in none of notIn) are on a target
// branch as copies: one commit holding the change of the whole branch since it forked from the target (a squash
// merge), or one commit with the change of each unpushed commit (a rebase merge). The targets are the base and the
// remote's other branches updated since HEAD's commit, the branch's own remote ref aside; without a remote only the
// local base. A copy counts only when it was committed no earlier than HEAD, so a commit added after the merge keeps
// the worktree even when its change is empty. An empty change never matches. Changes are compared by their patch ids,
// which git computes from diffs without writing anything.
func copied(ctx context.Context, git, path, r, baseRef, branch string, notIn []string) (bool, error) {
	out, err := run(ctx, git, append([]string{"-C", path, "rev-list", "--topo-order", "--timestamp", "--parents", "HEAD", "--not"}, notIn...)...)
	if err != nil || out == "" {
		return false, err
	}
	lines := strings.Split(out, "\n")
	if len(lines) > maxUnpushed {
		return false, nil
	}
	// In topological order HEAD comes first: every other unpushed commit is its ancestor.
	since, _, _ := strings.Cut(lines[0], " ")
	if _, err := strconv.ParseInt(since, 10, 64); err != nil {
		return false, fmt.Errorf("unexpected rev-list output %q", lines[0])
	}
	var single []string // the unpushed commits with one parent: those a rebase copies
	for _, line := range lines {
		f := strings.Fields(line)
		if len(f) == 3 {
			single = append(single, f[1])
		}
	}
	if len(single) == 0 {
		return false, nil
	}
	targets, err := copyTargets(ctx, git, path, r, baseRef, branch, since)
	if err != nil || len(targets) == 0 {
		return false, err
	}
	// The candidates on a target change one of the paths the unpushed commits change.
	out, err = runInput(ctx, git, strings.Join(single, "\n")+"\n",
		"-C", path, "diff-tree", "--stdin", "--no-commit-id", "-r", "--name-only", "--no-renames", "-z")
	if err != nil {
		return false, err
	}
	var paths []string
	for _, p := range strings.Split(out, "\x00") {
		if p != "" && !strings.Contains(p, "\n") && !slices.Contains(paths, p) && len(paths) < maxPaths {
			paths = append(paths, p)
		}
	}
	if len(paths) == 0 {
		return false, nil
	}
	// The paths go on standard input, so their number is not limited by a command line; git before 2.42 takes no
	// options there, hence ^HEAD rather than --not.
	pathspec := "--\n" + strings.Join(paths, "\n") + "\n"
	candidates := map[string][]string{} // target → its candidates, newest first
	bases := map[string]string{}        // target → where HEAD forked from it
	for _, t := range targets {
		// Commits of the target that HEAD does not have, made since HEAD's commit, each changing one of the paths.
		out, err := runInput(ctx, git, t+"\n^HEAD\n"+pathspec, "-C", path, "--literal-pathspecs", "rev-list", "--stdin",
			"--no-merges", "--full-history", "--max-age="+since, "--max-count="+strconv.Itoa(maxCandidates))
		if err != nil {
			return false, err
		}
		if out == "" {
			continue
		}
		base, err := run(ctx, git, "-C", path, "merge-base", t, "HEAD")
		var exit *exec.ExitError
		if e, isGit := err.(*Error); isGit && errors.As(e.Err, &exit) && exit.ExitCode() == 1 {
			continue // no common history
		} else if err != nil {
			return false, err
		}
		candidates[t], bases[t] = strings.Split(out, "\n"), base
	}
	if len(candidates) == 0 {
		return false, nil
	}
	// The change of the branch since each fork point is a diff of two trees.
	var forks []string
	for _, t := range targets {
		if b, found := bases[t]; found && !slices.Contains(forks, b) {
			forks = append(forks, b)
		}
	}
	args := []string{"-C", path, "rev-parse", "HEAD^{tree}"}
	for _, b := range forks {
		args = append(args, b+"^{tree}")
	}
	out, err = run(ctx, git, args...)
	if err != nil {
		return false, err
	}
	trees := strings.Split(out, "\n")
	if len(trees) != len(forks)+1 {
		return false, fmt.Errorf("unexpected rev-parse output %q", out)
	}
	head, forkTree := trees[0], map[string]string{}
	var input strings.Builder
	seen := map[string]bool{}
	for i, b := range forks {
		forkTree[b] = trees[i+1]
		if trees[i+1] != head && !seen[trees[i+1]] {
			seen[trees[i+1]] = true
			input.WriteString(trees[i+1] + " " + head + "\n")
		}
	}
	for _, t := range targets {
		for _, c := range candidates[t] {
			if !seen[c] {
				seen[c] = true
				input.WriteString(c + "\n")
			}
		}
	}
	for _, c := range single {
		input.WriteString(c + "\n")
	}
	out, err = pipe(ctx, git, input.String(),
		[]string{"-C", path, "diff-tree", "--stdin", "-r", "-p", "--no-renames", "--full-index", "--no-color"},
		[]string{"-C", path, "patch-id", "--stable"})
	if err != nil {
		return false, err
	}
	ids := map[string]string{} // commit, or tree of a fork point → patch id of its change
	for _, line := range strings.Split(out, "\n") {
		if id, of, found := strings.Cut(line, " "); found && strings.Trim(id, "0") != "" {
			ids[of] = id
		}
	}
	rebase := len(single) == len(lines)
	for _, t := range targets {
		if len(candidates[t]) == 0 {
			continue
		}
		on := map[string]bool{}
		for _, c := range candidates[t] {
			if id := ids[c]; id != "" {
				on[id] = true
			}
		}
		if id := ids[forkTree[bases[t]]]; id != "" && on[id] {
			return true, nil // squash merge
		}
		all := rebase
		for _, c := range single {
			all = all && ids[c] != "" && on[ids[c]]
		}
		if all {
			return true, nil // rebase merge
		}
	}
	return false, nil
}

// copyTargets lists the branches copied looks in: the base first, then the remote's branches whose tip was committed
// no earlier than since (HEAD's commit time), the branch's own remote ref aside; without a remote only the base.
func copyTargets(ctx context.Context, git, path, r, baseRef, branch, since string) ([]string, error) {
	var targets []string
	if baseRef != "" {
		targets = append(targets, baseRef)
	}
	if r == "" {
		return targets, nil
	}
	out, err := run(ctx, git, "-C", path, "for-each-ref", "--sort=-committerdate", "--format=%(committerdate:raw) %(refname)", "refs/remotes/"+r+"/")
	if err != nil {
		return nil, err
	}
	after, _ := strconv.ParseInt(since, 10, 64)
	for _, line := range strings.Split(out, "\n") {
		f := strings.Fields(line)
		if len(f) != 3 {
			continue
		}
		if when, err := strconv.ParseInt(f[0], 10, 64); err != nil || when < after {
			break // sorted newest first
		}
		ref := f[2]
		if ref == "refs/remotes/"+r+"/HEAD" || ref == "refs/remotes/"+r+"/"+branch || slices.Contains(targets, ref) {
			continue
		}
		if len(targets) >= maxTargets {
			break
		}
		targets = append(targets, ref)
	}
	return targets, nil
}

// SaveDetached keeps the commits of a worktree whose HEAD is detached and holds commits that are not on its task
// branch: it creates the new local branch <branch>-detached-<short sha> (the first free name) at HEAD, only creating a
// ref. It returns the branch created, or "" when nothing needed saving.
func SaveDetached(ctx context.Context, git, repository, path, branch string) (string, error) {
	if _, err := run(ctx, git, "-C", path, "symbolic-ref", "--quiet", "HEAD"); err == nil {
		return "", nil // on a branch: its commits are on that branch
	}
	head, err := run(ctx, git, "-C", path, "rev-parse", "--verify", "--quiet", "HEAD^{commit}")
	if err != nil {
		return "", nil // no commit at all
	}
	refs := []string{}
	if found, err := refExists(ctx, git, path, "refs/heads/"+branch); err != nil {
		return "", err
	} else if found {
		refs = append(refs, "refs/heads/"+branch)
	}
	extra, err := count(ctx, git, path, refs)
	if err != nil || extra == 0 {
		return "", err
	}
	defer lock(repository)()
	name := branch + "-detached-" + head[:min(len(head), 7)]
	for i := 2; ; i++ {
		found, err := refExists(ctx, git, repository, "refs/heads/"+name)
		if err != nil {
			return "", err
		}
		if !found {
			break
		}
		name = fmt.Sprintf("%s-detached-%s-%d", branch, head[:min(len(head), 7)], i)
	}
	// An empty old value makes git refuse when the ref appeared in the meantime.
	if _, err := run(ctx, git, "-C", repository, "update-ref", "refs/heads/"+name, head, ""); err != nil {
		return "", err
	}
	return name, nil
}

// Remove removes the one worktree at path with `git worktree remove`; force also removes uncommitted changes. A
// worktree that is already gone (its folder and git's record of it) is not an error.
func Remove(ctx context.Context, git, repository, path string, force bool) error {
	defer lock(repository)()
	trees, err := worktrees(ctx, git, repository)
	if err != nil {
		return err
	}
	listed := false
	for _, w := range trees[min(1, len(trees)):] {
		if samePath(w.path, path) || w.path == path {
			listed = true
		}
	}
	if !listed {
		if _, err := os.Lstat(path); err == nil {
			return fmt.Errorf("%s is not a worktree of %s", path, repository)
		}
		return nil
	}
	args := []string{"-C", repository, "worktree", "remove"}
	if force {
		args = append(args, "--force")
	}
	_, err = run(ctx, git, append(args, path)...)
	return err
}

// DeleteBranch deletes a local branch only when every commit of it is in the base (on the remote when the repository
// has one); the deletion is conditional on the branch still pointing where it was checked, and a branch checked out in
// any work tree is refused.
func DeleteBranch(ctx context.Context, git, repository, branch, baseBranch string) error {
	defer lock(repository)()
	trees, err := worktrees(ctx, git, repository)
	if err != nil {
		return err
	}
	for _, w := range trees {
		if w.branch == branch {
			return fmt.Errorf("the branch %s is checked out in %s", branch, w.path)
		}
	}
	tip, err := run(ctx, git, "-C", repository, "rev-parse", "--verify", "--quiet", "refs/heads/"+branch)
	if err != nil {
		return fmt.Errorf("the branch %s does not exist", branch)
	}
	r, err := remote(ctx, git, repository)
	if err != nil {
		return err
	}
	baseRef := "refs/heads/" + baseBranch
	if r != "" {
		baseRef = "refs/remotes/" + r + "/" + baseBranch
	}
	merged, err := ok(ctx, git, "-C", repository, "merge-base", "--is-ancestor", tip, baseRef)
	if err != nil {
		return err
	}
	if !merged {
		return fmt.Errorf("the branch %s is not merged into %s", branch, baseRef)
	}
	_, err = run(ctx, git, "-C", repository, "update-ref", "-d", "refs/heads/"+branch, tip)
	return err
}
