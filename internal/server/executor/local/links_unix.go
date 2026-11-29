//go:build !windows

package local

import (
	"io/fs"
)

// isLink reports whether path is the link itself.
func isLink(_ string, info fs.FileInfo) bool { return info.Mode()&fs.ModeSymlink != 0 }
