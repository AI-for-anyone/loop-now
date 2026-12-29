//go:build darwin || linux

package drawings

import (
	"errors"
	"os"

	"golang.org/x/sys/unix"
)

// flush gives what was written to the disk, so that a crash of the computer does not leave an empty file where the
// drawing was. It does not wait for the disk's own cache, which would take ten times as long as all the rest.
func flush(f *os.File) error { return unix.Fsync(int(f.Fd())) }

// renameError turns what a file system answers that cannot do one of these into errors.ErrUnsupported.
func renameError(err error) error {
	if errors.Is(err, unix.ENOTSUP) || errors.Is(err, unix.EOPNOTSUPP) || errors.Is(err, unix.ENOSYS) || errors.Is(err, unix.EINVAL) {
		return errors.ErrUnsupported
	}
	return err
}
