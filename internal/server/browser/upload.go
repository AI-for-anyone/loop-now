package browser

import (
	"errors"
	"fmt"
	"io/fs"
	"os"
	"path/filepath"
	"strconv"
	"strings"
)

// uploadSince is the first extension version that knows upload_file (and catches every file chooser an Agent's action
// opens, so no system window opens over the person's Chrome).
const uploadSince = "0.3.3"

// upload is a file upload_file puts into a page.
type upload struct {
	Path string
	Size int64
}

// checkFiles checks that each path is a file this computer has and can read (Chrome reads it, as the same person), and
// returns the files with their sizes; the error says what is wrong with the first that is not.
func checkFiles(paths []string) ([]upload, error) {
	out := make([]upload, 0, len(paths))
	for _, p := range paths {
		fi, err := os.Stat(p)
		switch {
		case errors.Is(err, fs.ErrNotExist):
			return nil, fmt.Errorf("There is no file %s.", p)
		case err != nil:
			return nil, fmt.Errorf("The file %s cannot be read: %v.", p, err)
		case fi.IsDir():
			return nil, fmt.Errorf("%s is a folder, not a file: upload_file takes files.", p)
		case !fi.Mode().IsRegular():
			return nil, fmt.Errorf("%s is not a regular file, so it cannot be uploaded.", p)
		}
		f, err := os.Open(p)
		if err != nil {
			return nil, fmt.Errorf("The file %s cannot be read: %v.", p, err)
		}
		_ = f.Close()
		out = append(out, upload{Path: p, Size: fi.Size()})
	}
	return out, nil
}

// uploadNames names the files with their sizes: "clip.mp4 (2.4 MB), cover.jpg (1.5 KB)".
func uploadNames(files []upload) string {
	names := make([]string, 0, len(files))
	for _, f := range files {
		names = append(names, fmt.Sprintf("%s (%s)", filepath.Base(f.Path), size(f.Size)))
	}
	return strings.Join(names, ", ")
}

// uploadSummary is the files in a few words: "clip.mp4 (2.4 MB)", or "2 files (2.4 MB)".
func uploadSummary(files []upload) string {
	if len(files) == 1 {
		return uploadNames(files)
	}
	var total int64
	for _, f := range files {
		total += f.Size
	}
	return fmt.Sprintf("%d files (%s)", len(files), size(total))
}

// size is a file size as Finder says it (1 KB is 1000 bytes).
func size(n int64) string {
	if n < 1000 {
		return fmt.Sprintf("%d bytes", n)
	}
	f := float64(n)
	for _, unit := range []string{"KB", "MB", "GB"} {
		f /= 1000
		if f < 1000 || unit == "GB" {
			return strconv.FormatFloat(f, 'f', 1, 64) + " " + unit
		}
	}
	return ""
}

// atLeast reports whether version (such as 0.3.2) is want or later; a version that cannot be read is not.
func atLeast(version, want string) bool {
	have, ok := versionParts(version)
	need, _ := versionParts(want)
	if !ok {
		return false
	}
	for i := range need {
		var h int
		if i < len(have) {
			h = have[i]
		}
		if h != need[i] {
			return h > need[i]
		}
	}
	return true
}

func versionParts(v string) ([]int, bool) {
	if v == "" {
		return nil, false
	}
	var out []int
	for _, p := range strings.Split(v, ".") {
		n, err := strconv.Atoi(p)
		if err != nil || n < 0 {
			return nil, false
		}
		out = append(out, n)
	}
	return out, true
}

// tooOldToUpload is what the Agent is told when the extension in Chrome does not know upload_file.
func (s *Service) tooOldToUpload(version string) string {
	if version == "" {
		version = "unknown"
	}
	how := "in chrome://extensions, click the reload button on Loop Now after Loop Now has updated its extension folder"
	if s.Folder != "" && atLeast(s.Bundled, uploadSince) {
		how = "in chrome://extensions, click the reload button on Loop Now (Loop Now's extension folder " + s.Folder + " already has " + s.Bundled + ")"
	}
	return fmt.Sprintf("The Loop Now extension in the person's Chrome is version %s, which cannot upload files: upload_file needs %s or later. "+
		"Tell the person to update it: %s, or, when it came from the Chrome Web Store, wait for Chrome to update it. "+
		"Until then do not click upload buttons: with this version they open a system file window over the person's Chrome, which you cannot close.",
		version, uploadSince, how)
}
