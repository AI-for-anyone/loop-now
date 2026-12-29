//go:build !darwin && !linux

package drawings

import (
	"errors"
	"os"
)

// This system cannot do either in one step; files.go does it in two then.

func exchange(*os.File, string, string) error { return errors.ErrUnsupported }

func renameNew(*os.File, string, *os.File, string) error { return errors.ErrUnsupported }
