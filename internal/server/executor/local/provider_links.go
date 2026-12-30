package local

import (
	"encoding/json"
	"errors"
	"io/fs"
	"os"
	"path/filepath"
	"strings"
)

// Versions before 2026-11-28 linked a plugin provider's subscription account into the Agent directory before Pi
// started (auth.json in the Pi directory and paths under the Agent HOME, pointing into
// <work root>/platform/provider-states/), and recorded the links in the Agent directory. Plugins no longer register
// model providers and those state directories are deleted, so the recorded links are removed before every start and
// before the Agent directory is released or cleaned up: a dangling link must not receive the next auth.json, and
// deleting the Agent directory must not follow one.

// providerLinksFile records the links an earlier version created (absolute paths).
const providerLinksFile = "provider-links.json"

// clearProviderLinks deletes the recorded links: only the links themselves in the Agent HOME and the Pi directory (on
// Windows auth.json was a hard link, which is deleted too); it neither follows them nor touches what they point to.
func clearProviderLinks(d agentDirs) error {
	root, err := os.OpenRoot(d.root)
	if errors.Is(err, fs.ErrNotExist) {
		return nil
	}
	if err != nil {
		return err
	}
	defer root.Close()
	b, err := root.ReadFile(providerLinksFile)
	if errors.Is(err, fs.ErrNotExist) {
		return nil
	}
	if err != nil {
		return err
	}
	var links []string
	if json.Unmarshal(b, &links) == nil {
		for _, l := range links {
			if !within(d.home, l) && l != filepath.Join(d.pi, "auth.json") {
				continue
			}
			// A parent of the recorded link may itself have become a link since it was saved.
			name, err := filepath.Rel(d.root, l)
			if err != nil {
				continue
			}
			info, err := root.Lstat(name)
			if err != nil {
				continue
			}
			if isLink(l, info) || (l == filepath.Join(d.pi, "auth.json") && info.Mode().IsRegular()) {
				if err := root.Remove(name); err != nil && !errors.Is(err, fs.ErrNotExist) {
					return err
				}
			}
		}
	}
	return root.Remove(providerLinksFile)
}

func within(dir, path string) bool {
	rel, err := filepath.Rel(dir, path)
	return err == nil && rel != "." && rel != ".." && !strings.HasPrefix(rel, ".."+string(filepath.Separator)) && !filepath.IsAbs(rel)
}
