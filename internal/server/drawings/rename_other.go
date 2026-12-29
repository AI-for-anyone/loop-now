//go:build !darwin && !linux

package drawings

import (
	"errors"
	"os"
)

// flush gives what was written to the disk, so that a crash of the computer does not leave an empty file where the
// drawing was.
func flush(f *os.File) error { return f.Sync() }

// This system cannot do either in one step; files.go does it in two then.

func exchange(*os.File, string, string) error { return errors.ErrUnsupported }

func renameNew(*os.File, string, *os.File, string) error { return errors.ErrUnsupported }
