//go:build windows

package local

import (
	"io/fs"
	"os"
)

// isLink reports whether path is the link itself (a symlink or a directory junction).
func isLink(path string, info fs.FileInfo) bool {
	if info.Mode()&(fs.ModeSymlink|fs.ModeIrregular) != 0 {
		return true
	}
	_, err := os.Readlink(path)
	return err == nil
}
