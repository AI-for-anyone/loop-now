// Package preflight checks the runtime dependencies before the server starts serving, and derives the configuration
// defaults that depend on the local machine.
package preflight

import (
	"context"
	"fmt"
	"os"
	"os/exec"
	"os/user"
	"path/filepath"
	"slices"
	"strings"

	"loop-now/internal/execenv"
	"loop-now/internal/privatefs"
)

// Resolved holds the absolute local paths and derived values obtained once the checks pass.
type Resolved struct {
	// NodeBin is the node Loop Now runs its own work with (the plugin host, plugin npm, CLI verification): the bundled
	// one in a release. It is not given to Agents.
	NodeBin string
	GitBin  string
	// ExecBasePath is the base part of an Agent's run PATH: the common host directories, git's directory and the system
	// directories (Agents use the node of the person's own PATH, like their terminal).
	ExecBasePath string
	// ToolPath is the PATH of Loop Now's own Node work: NodeBin's directory first, then ExecBasePath.
	ToolPath string
	WorkRoot string // absolute path with symlinks resolved
}

// HostCommonDirs are the common host machine directories that come before the system directories in the run PATH
// (only those that exist are added); taken per platform from execenv.
var HostCommonDirs = execenv.HostCommonDirs()

// SystemDirs are the system directories at the end of the run PATH; taken per platform from execenv.
var SystemDirs = execenv.SystemDirs()

// Options is the input the checks need.
type Options struct {
	NodeBin      string
	ExecBasePath string // derived when empty
	WorkRoot     string
	// HomeDirs are the home directories that must not contain the work root; when empty, the current user's home is
	// used.
	HomeDirs []string
}

// Resolve checks node, git and the work root, and derives the run PATHs. Agent runtimes (Pi among them) are CLIs on the
// person's computer, checked when they are used, not here.
func Resolve(_ context.Context, o Options) (*Resolved, error) {
	r := &Resolved{}
	var err error

	if r.NodeBin, err = lookPath(o.NodeBin); err != nil {
		return nil, fmt.Errorf("cannot find node (%s): %w", o.NodeBin, err)
	}
	if r.GitBin, err = lookPath("git"); err != nil {
		return nil, fmt.Errorf("cannot find git: %w", err)
	}

	r.ExecBasePath = o.ExecBasePath
	if r.ExecBasePath == "" {
		r.ExecBasePath = DeriveExecBasePath(r.GitBin)
	}
	r.ToolPath = ToolPath(r.NodeBin, r.ExecBasePath)

	homes := o.HomeDirs
	if len(homes) == 0 {
		homes = currentHomes()
	}
	if r.WorkRoot, err = PrepareWorkRoot(o.WorkRoot, homes); err != nil {
		return nil, err
	}
	return r, nil
}

func lookPath(name string) (string, error) {
	p, err := exec.LookPath(name)
	if err != nil {
		return "", err
	}
	return filepath.Abs(p)
}

// realDir is the directory of bin with symlinks resolved; empty when it cannot be resolved.
func realDir(bin string) string {
	if real, err := filepath.EvalSymlinks(bin); err == nil {
		return filepath.Dir(real)
	}
	return ""
}

// DeriveExecBasePath builds the base part of an Agent's run PATH in the order "common host directories -> git's real
// directory -> system directories".
func DeriveExecBasePath(gitBin string) string {
	var dirs []string
	add := func(d string) {
		if d != "" && !slices.Contains(dirs, d) {
			dirs = append(dirs, d)
		}
	}
	for _, d := range HostCommonDirs {
		if fi, err := os.Stat(d); err == nil && fi.IsDir() {
			add(d)
		}
	}
	add(realDir(gitBin))
	for _, d := range SystemDirs {
		add(d)
	}
	return strings.Join(dirs, string(os.PathListSeparator))
}

// ToolPath is the PATH of Loop Now's own Node work (the plugin host, plugin npm, CLI verification): node's real
// directory first, so the configured (or bundled) node is not shadowed by another node on the host, then base. A node
// inside a system directory adds nothing: base has it, after the common host directories.
func ToolPath(nodeBin, base string) string {
	dir := realDir(nodeBin)
	if dir == "" || slices.Contains(SystemDirs, dir) || slices.Contains(filepath.SplitList(base), dir) {
		return base
	}
	return dir + string(os.PathListSeparator) + base
}

func currentHomes() []string {
	var homes []string
	if h, err := os.UserHomeDir(); err == nil {
		homes = append(homes, h)
	}
	if u, err := user.Current(); err == nil && u.HomeDir != "" {
		homes = append(homes, u.HomeDir)
	}
	return homes
}

// ContextFileNames are the context files Pi (and other CLIs) load from the working directory and its parent
// directories.
var ContextFileNames = []string{"AGENTS.md", "CLAUDE.md"}

// PrepareWorkRoot validates and prepares the work root and returns its absolute path with symlinks resolved:
// it must not be inside any of the homes directories; neither it nor its parent directories may contain
// AGENTS.md/CLAUDE.md; it is created with mode 0700 when missing.
func PrepareWorkRoot(workRoot string, homes []string) (string, error) {
	abs, err := filepath.Abs(workRoot)
	if err != nil {
		return "", err
	}
	real, err := resolveExisting(abs)
	if err != nil {
		return "", err
	}
	for _, h := range homes {
		hr, err := resolveExisting(h)
		if err != nil {
			continue
		}
		if within(real, hr) {
			return "", fmt.Errorf("work root %s is inside the user home (%s): Pi loads AGENTS.md/CLAUDE.md from the working directory and all its parent directories; use a directory outside home", real, hr)
		}
	}
	for dir := real; ; dir = filepath.Dir(dir) {
		for _, name := range ContextFileNames {
			p := filepath.Join(dir, name)
			if _, err := os.Stat(p); err == nil {
				return "", fmt.Errorf("a parent directory of the work root contains %s: Pi would load it into the context of every Agent; move the file away or use another work root", p)
			}
		}
		if dir == filepath.Dir(dir) {
			break
		}
	}
	if err := os.MkdirAll(real, 0o700); err != nil {
		return "", fmt.Errorf("create the work root: %w", err)
	}
	fi, err := os.Stat(real)
	if err != nil {
		return "", err
	}
	if !fi.IsDir() {
		return "", fmt.Errorf("work root %s is not a directory", real)
	}
	if !privatefs.IsPrivate(real, fi) {
		if err := privatefs.MakePrivate(real); err != nil {
			return "", fmt.Errorf("make the work root accessible only to the current user: %w", err)
		}
	}
	return real, nil
}

// resolveExisting resolves symlinks in the part of the path that exists, then appends the part that does not exist
// yet.
func resolveExisting(p string) (string, error) {
	p = filepath.Clean(p)
	var rest []string
	for {
		if real, err := filepath.EvalSymlinks(p); err == nil {
			for i := len(rest) - 1; i >= 0; i-- {
				real = filepath.Join(real, rest[i])
			}
			return real, nil
		}
		parent := filepath.Dir(p)
		if parent == p {
			return "", fmt.Errorf("cannot resolve path %s", p)
		}
		rest = append(rest, filepath.Base(p))
		p = parent
	}
}

func within(p, dir string) bool {
	rel, err := filepath.Rel(dir, p)
	return err == nil && rel != ".." && !strings.HasPrefix(rel, ".."+string(filepath.Separator))
}
