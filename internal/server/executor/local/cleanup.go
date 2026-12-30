package local

import (
	"context"
	"errors"
	"os"
	"path/filepath"

	"github.com/google/uuid"
)

// localFolderOwners finds built-in folders that contain a directory chosen by the user, even through a path
// alias. Check both spellings so neither a selected link nor its target is lost. Read the list once per sweep.
func (e *Executor) localFolderOwners(ctx context.Context) (map[uuid.UUID]bool, error) {
	if e.src == nil {
		return nil, nil
	}
	paths, err := e.src.LocalDirectoryPaths(ctx)
	if err != nil {
		return nil, err
	}
	owners := make(map[uuid.UUID]bool)
	agents := filepath.Join(e.o.WorkRoot, "agents")
	for _, path := range paths {
		resolved, _ := filepath.EvalSymlinks(path)
		for _, dir := range []string{path, resolved} {
			for dir != filepath.Dir(dir) {
				parent := filepath.Dir(dir)
				if id, err := uuid.Parse(filepath.Base(dir)); err == nil && sameDirectory(parent, agents) {
					owners[id] = true
					break
				}
				dir = parent
			}
		}
	}
	return owners, nil
}

func sameDirectory(a, b string) bool {
	if a == b {
		return true
	}
	one, err := os.Stat(a)
	if err != nil {
		return false
	}
	two, err := os.Stat(b)
	return err == nil && os.SameFile(one, two)
}

// Before reading a PID or unlinking old provider links by name, reject links in the managed path. The recursive
// removal itself uses directory handles and checks ownership at every level.
func checkCleanupPath(d agentDirs) error {
	agents := filepath.Dir(d.root)
	for _, path := range []string{filepath.Dir(agents), agents, d.root, d.home} {
		info, err := os.Lstat(path)
		if errors.Is(err, os.ErrNotExist) {
			return nil
		}
		if err != nil {
			return err
		}
		if !info.IsDir() || isLink(path, info) {
			return errors.New("invalid directory in execution cleanup path")
		}
	}
	return nil
}
