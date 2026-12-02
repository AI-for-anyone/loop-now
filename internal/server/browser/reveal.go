package browser

import (
	"context"
	"os/exec"
	"runtime"
	"time"
)

// RevealInFileManager shows a folder selected in this computer's file manager: Finder on macOS, Explorer on Windows,
// the folder's parent opened elsewhere.
func RevealInFileManager(path string) error {
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	var cmd *exec.Cmd
	switch runtime.GOOS {
	case "darwin":
		cmd = exec.CommandContext(ctx, "open", "-R", path)
	case "windows":
		cmd = exec.CommandContext(ctx, "explorer", "/select,", path)
		// Explorer exits with 1 even when it showed the folder.
		_ = cmd.Run()
		return nil
	default:
		cmd = exec.CommandContext(ctx, "xdg-open", path)
	}
	return cmd.Run()
}
