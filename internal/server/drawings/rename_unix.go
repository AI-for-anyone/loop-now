//go:build darwin || linux

package drawings

import (
	"errors"

	"golang.org/x/sys/unix"
)

// renameError turns what a file system answers that cannot do one of these into errors.ErrUnsupported.
func renameError(err error) error {
	if errors.Is(err, unix.ENOTSUP) || errors.Is(err, unix.EOPNOTSUPP) || errors.Is(err, unix.ENOSYS) || errors.Is(err, unix.EINVAL) {
		return errors.ErrUnsupported
	}
	return err
}
