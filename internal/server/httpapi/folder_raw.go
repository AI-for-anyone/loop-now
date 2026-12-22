package httpapi

import (
	"bytes"
	"crypto/sha256"
	_ "embed"
	"fmt"
	"io"
	"mime"
	"net/http"
	"path"
	"runtime"
	"slices"
	"strings"
	"time"
	"unicode/utf8"

	"loop-now/internal/server/apperr"
	"loop-now/internal/server/folders"
	"loop-now/internal/server/localmode"
)

// RawFileSandbox is the Content-Security-Policy of the responses of the raw file endpoints. A file in an Agent folder
// may have been written by an Agent (or by whatever it read), and it is served on the console's own host and port. The
// sandbox without allow-same-origin makes the page an opaque origin: it cannot read the console's storage, and its
// requests to the API carry "Origin: null", which cors refuses on every route. Scripts, forms, popups, dialogs and
// downloads still work, so pages and animations an Agent made run as the person expects. Video and audio files are
// the one exception (see playsInPlayer).
const RawFileSandbox = "sandbox allow-scripts allow-forms allow-popups allow-modals allow-downloads"

// rawFilePaths are the parts of the URL path the raw file endpoints have; rawHeaders recognises them by them.
var rawFilePaths = []string{"/folder/raw/", "/context-folder/raw/", "/working-folder/raw/", "/workspace/raw/", "/local-directories/raw/"}

// rawHeaders puts the sandbox headers on every response of the raw file endpoints, including the errors other
// middleware writes before the handler runs, so nothing at such a URL is ever shown without them; only rawFolderFile
// drops the sandbox, once it serves a video or audio file.
func rawHeaders(next http.Handler) http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if slices.ContainsFunc(rawFilePaths, func(p string) bool { return strings.Contains(r.URL.Path, p) }) {
			h := w.Header()
			h.Set("Content-Security-Policy", RawFileSandbox)
			h.Set("X-Content-Type-Options", "nosniff")
			h.Set("Referrer-Policy", "no-referrer")
		}
		next.ServeHTTP(w, r)
	})
}

// rawContentTypes are the types of the files a page is commonly made of; they do not depend on this computer's MIME
// tables. Other extensions fall back to mime.TypeByExtension.
var rawContentTypes = map[string]string{
	".html": "text/html; charset=utf-8", ".htm": "text/html; charset=utf-8",
	".css": "text/css; charset=utf-8",
	".js":  "text/javascript; charset=utf-8", ".mjs": "text/javascript; charset=utf-8",
	".json": "application/json", ".map": "application/json",
	".txt": "text/plain; charset=utf-8", ".md": "text/plain; charset=utf-8", ".markdown": "text/plain; charset=utf-8",
	".csv": "text/csv; charset=utf-8", ".log": "text/plain; charset=utf-8",
	".xml": "text/xml; charset=utf-8",
	".svg": "image/svg+xml", ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif",
	".webp": "image/webp", ".avif": "image/avif", ".ico": "image/x-icon", ".bmp": "image/bmp",
	".woff": "font/woff", ".woff2": "font/woff2", ".ttf": "font/ttf", ".otf": "font/otf",
	".mp4": "video/mp4", ".m4v": "video/mp4", ".webm": "video/webm", ".mov": "video/quicktime", ".ogv": "video/ogg",
	".mp3": "audio/mpeg", ".m4a": "audio/mp4", ".aac": "audio/aac", ".wav": "audio/wav", ".flac": "audio/flac",
	".ogg": "audio/ogg", ".oga": "audio/ogg", ".opus": "audio/ogg",
	".pdf": "application/pdf", ".wasm": "application/wasm",
}

// rawContentType chooses the type from the extension, text in UTF-8. A file with an unknown extension is shown as plain
// text when its start is UTF-8 text and offered as bytes otherwise; its content never makes it HTML.
func rawContentType(name string, head []byte) string {
	ext := strings.ToLower(path.Ext(name))
	if t, ok := rawContentTypes[ext]; ok {
		return t
	}
	if t := mime.TypeByExtension(ext); t != "" {
		if strings.HasPrefix(t, "text/") && !strings.Contains(t, "charset") {
			t += "; charset=utf-8"
		}
		return t
	}
	if looksLikeText(head) {
		return "text/plain; charset=utf-8"
	}
	return "application/octet-stream"
}

// playsInPlayer reports whether a file of this content type opens in the browser's own video or audio player. That
// player runs nothing from the file, and with nosniff the browser never takes such a file for a page, so it needs no
// sandbox; sandboxed, the player is an opaque origin and asks for the file again with "Origin: null", which cors (and
// the remote door) refuse, and the video stays at 0:00.
func playsInPlayer(contentType string) bool {
	return strings.HasPrefix(contentType, "video/") || strings.HasPrefix(contentType, "audio/")
}

//go:embed folder_raw_frame.js
var frameScriptSource string

// frameScript is what an HTML file has at its end when a frame asks for it (see folder_raw_frame.js), and
// frameScriptTag its part of that page's ETag, so a new version of the script reaches a browser that holds the page.
var (
	frameScript    = "<script>" + frameScriptSource + "</script>"
	frameScriptTag = fmt.Sprintf("%x", sha256.Sum256([]byte(frameScript)))[:8]
)

// askedByFrame reports whether a browser asks for the file to show it in a frame.
func askedByFrame(r *http.Request) bool { return r.Header.Get("Sec-Fetch-Dest") == "iframe" }

// isUTF16 reports whether a page starts with a UTF-16 byte order mark, which a browser believes over the charset of the
// Content-Type.
func isUTF16(head []byte) bool {
	return bytes.HasPrefix(head, []byte{0xff, 0xfe}) || bytes.HasPrefix(head, []byte{0xfe, 0xff})
}

// looksLikeText reports whether b is UTF-8 without NUL bytes; a character cut at the end of b does not count against it.
func looksLikeText(b []byte) bool {
	for len(b) > 0 {
		r, n := utf8.DecodeRune(b)
		if r == 0 || (r == utf8.RuneError && n == 1 && (len(b) >= utf8.UTFMax || utf8.FullRune(b))) {
			return false
		}
		b = b[n:]
	}
	return true
}

// rawFolderFile serves one file of a folder as itself for a browser tab (getAgentFolderRawFile,
// getAgentWorkingFolderRawFile, getTaskNodeFolderRawFile, getTaskNodeWorkspaceRawFile and the context folders' raw
// views). The path comes from the URL path, so a page's relative URLs resolve beside it; the folder's own rules keep it
// inside the folder (no "..", no symlink out), and files above the preview limit are refused, except video and audio.
func (s *Server) rawFolderFile(of folderOf) http.HandlerFunc {
	return s.rawFile(func(r *http.Request) (folders.Folder, string, error) {
		f, err := of(r)
		return f, r.PathValue("path"), err
	})
}

// projectLocalFile is the file of getProjectLocalDirectoryRawFile: the absolute path in the URL, inside one of the
// project's local directories whose status is ok, as a path within that directory.
func (s *Server) projectLocalFile(r *http.Request) (folders.Folder, string, error) {
	id, err := pathUUID(r, "projectId")
	if err != nil {
		return folders.Folder{}, "", err
	}
	windows := runtime.GOOS == "windows"
	want := urlPath(r.PathValue("path"), windows)
	if slices.Contains(strings.Split(want, "/"), "..") {
		return folders.Folder{}, "", apperr.NotFound("File")
	}
	dirs, err := s.LocalMode.ProjectDirectories(r.Context(), id)
	if err != nil {
		return folders.Folder{}, "", err
	}
	for _, d := range dirs.Directories {
		if d.Status != localmode.StatusOK {
			continue
		}
		if rel, ok := inDirectory(d.Path, want, windows); ok {
			return folders.Folder{Dir: d.Path, Existing: true}, rel, nil
		}
	}
	return folders.Folder{}, "", apperr.NotFound("File")
}

// urlPath is an absolute path in the form getProjectLocalDirectoryRawFile's URL writes it: levels separated by "/"
// (on Windows a "\" too), without the slashes in front, so /Users/me/x is Users/me/x, C:\Users\me\x is C:/Users/me/x
// and \\server\share\x is server/share/x.
func urlPath(p string, windows bool) string {
	if windows {
		p = strings.ReplaceAll(p, `\`, "/")
	}
	return strings.TrimLeft(p, "/")
}

// inDirectory is the path of want (see urlPath) inside dir, a local directory as stored (its native absolute path),
// when want is inside it. On Windows letter case does not count, as there.
func inDirectory(dir, want string, windows bool) (string, bool) {
	prefix := strings.TrimRight(urlPath(dir, windows), "/") + "/"
	if prefix == "/" { // the root folder
		prefix = ""
	}
	if len(want) <= len(prefix) {
		return "", false
	}
	if head := want[:len(prefix)]; head != prefix && !(windows && strings.EqualFold(head, prefix)) {
		return "", false
	}
	return want[len(prefix):], true
}

// rawFile serves the file that of finds in a folder.
func (s *Server) rawFile(of func(r *http.Request) (folders.Folder, string, error)) http.HandlerFunc {
	return func(w http.ResponseWriter, r *http.Request) {
		f, name, err := of(r)
		if err != nil {
			s.fail(w, r, err)
			return
		}
		file, info, err := f.Open(name)
		if err != nil {
			s.fail(w, r, err)
			return
		}
		defer file.Close()
		head := make([]byte, 512)
		n, _ := file.ReadAt(head, 0)
		contentType := rawContentType(name, head[:n])
		// Video and audio have no size limit: the player asks for byte ranges as it plays, so a long video streams.
		if max := s.O.Limits.TextEdit.MaxBytes; max > 0 && info.Size() > max && !playsInPlayer(contentType) {
			s.fail(w, r, apperr.TooLarge("The file is larger than the preview limit (Context.limits.textEdit.maxBytes)."))
			return
		}
		w.Header().Set("Content-Type", contentType)
		// The file may change while its tab is open; reloading shows the current content.
		w.Header().Set("Cache-Control", "no-cache")
		modTime := info.ModTime()
		// Two versions written within one second have the same date but not the same ETag.
		version := fmt.Sprintf("%x-%x", modTime.UnixNano(), info.Size())
		var content io.ReadSeeker = file
		if playsInPlayer(contentType) {
			w.Header().Del("Content-Security-Policy")
			// Earlier versions served video and audio sandboxed, with a Last-Modified date, and a browser keeps the
			// cached headers when a revalidation answers 304 (or 206 to its If-Range), sandbox included. So these are
			// validated by ETag only: without a date, ServeContent ignores If-Modified-Since and answers a date
			// If-Range with the whole file, and such a cached copy is replaced.
			modTime = time.Time{}
		}
		if strings.HasPrefix(contentType, "text/html") {
			w.Header().Add("Vary", "Sec-Fetch-Dest")
			if askedByFrame(r) && !isUTF16(head[:n]) {
				page, err := io.ReadAll(file)
				if err != nil {
					s.fail(w, r, err)
					return
				}
				content = bytes.NewReader(append(page, frameScript...))
				// The page has an ETag of its own, and no date: earlier versions gave frames the file without the
				// script, and a 304 to such a copy's date would keep it.
				version += "-" + frameScriptTag
				modTime = time.Time{}
			}
		}
		w.Header().Set("ETag", `"`+version+`"`)
		http.ServeContent(w, r, "", modTime, content)
	}
}
