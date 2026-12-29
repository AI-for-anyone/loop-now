package drawings

import (
	"os"

	"golang.org/x/sys/unix"
)

// exchange lets two names of a folder swap their files in one step.
func exchange(dir *os.File, a, b string) error {
	return renameError(unix.Renameat2(int(dir.Fd()), a, int(dir.Fd()), b, unix.RENAME_EXCHANGE))
}

// renameNew moves a file to a name that must be free (fs.ErrExist when it is not).
func renameNew(from *os.File, name string, to *os.File, next string) error {
	return renameError(unix.Renameat2(int(from.Fd()), name, int(to.Fd()), next, unix.RENAME_NOREPLACE))
}
