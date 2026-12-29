package drawings

import (
	"os"

	"golang.org/x/sys/unix"
)

// exchange lets two names of a folder swap their files in one step.
func exchange(dir *os.File, a, b string) error {
	return renameError(unix.RenameatxNp(int(dir.Fd()), a, int(dir.Fd()), b, unix.RENAME_SWAP))
}

// renameNew moves a file to a name that must be free (fs.ErrExist when it is not).
func renameNew(from *os.File, name string, to *os.File, next string) error {
	return renameError(unix.RenameatxNp(int(from.Fd()), name, int(to.Fd()), next, unix.RENAME_EXCL))
}
