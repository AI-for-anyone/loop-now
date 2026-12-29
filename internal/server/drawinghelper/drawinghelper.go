// Package drawinghelper keeps the program that draws for Agents and makes pictures of drawings (drawing-helper/ in the
// repository: Node with Excalidraw's own code, no browser). The program starts with the first request, is asked one thing
// at a time, and ends when nobody has asked for a while. It knows no drawings and no files: a request brings the
// elements, and the answer has what changed, or a picture.
package drawinghelper

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io/fs"
	"log/slog"
	"os"
	"path"
	"path/filepath"
	"strings"
	"sync"
	"time"
)

// Options say how the program is run; zero durations take the default values.
type Options struct {
	// Command starts the program (see Command); its last part is the entry file. Without one, every request says that this
	// server has no such program.
	Command []string
	// Dir is its folder: the fonts are put into it, and it runs there.
	Dir string
	Env []string
	// Console has the console's files, the editor's fonts among them (assets/excalidraw-<version>/fonts). Fonts next to
	// the entry file come first, for a server that has no console.
	Console fs.FS

	Timeout time.Duration // for one request, default 20 seconds
	Idle    time.Duration // without a request until it ends, default 5 minutes
	Log     *slog.Logger

	started func(command []string) // for tests
}

// What can go wrong with the program itself. The messages can be shown as they are.
var (
	ErrTooLong = errors.New("the drawing program took too long and was ended")
	ErrBroken  = errors.New("the drawing program ended while it worked on this, twice")
	ErrStopped = errors.New("the server is stopping")
)

// Refusal says why something an Agent asked for cannot be done (an id that is not there, an arrow without ends): a
// sentence for the Agent.
type Refusal struct{ Msg string }

func (e *Refusal) Error() string { return e.Msg }

// Command returns the command that runs the program's entry file with node. Node is told to keep little memory: that
// makes 210 MB of 290 at the most for ordinary drawings, and the answers take no longer.
func Command(node, entry string) []string {
	return []string{node, "--max-semi-space-size=2", "--optimize-for-size", entry}
}

// Helper is the program. It runs while it is needed.
type Helper struct {
	o Options

	turn    chan struct{} // has a value while a request is worked on
	stopped chan struct{}
	stop    sync.Once

	// Of the one whose turn it is.
	process *process
	idle    *time.Timer
}

// New returns the program, which starts with the first request.
func New(o Options) *Helper {
	if o.Timeout <= 0 {
		o.Timeout = 20 * time.Second
	}
	if o.Idle <= 0 {
		o.Idle = 5 * time.Minute
	}
	if o.Log == nil {
		o.Log = slog.Default()
	}
	return &Helper{o: o, turn: make(chan struct{}, 1), stopped: make(chan struct{})}
}

// Stop ends the program at once, with what it is working on. Later requests get ErrStopped.
func (h *Helper) Stop(ctx context.Context) error {
	h.stop.Do(func() { close(h.stopped) })
	// The request being worked on sees it too, and gives its turn back.
	select {
	case h.turn <- struct{}{}:
	case <-ctx.Done():
		return ctx.Err()
	}
	h.end()
	<-h.turn
	return nil
}

// end ends the process, when there is one. Only for the one whose turn it is.
func (h *Helper) end() {
	if h.idle != nil {
		h.idle.Stop()
	}
	if h.process != nil {
		h.process.end()
		h.process = nil
	}
}

// ask sends one request and reads its result into out. Who gives up waiting gets ctx's error; the work goes on without
// them, as the program cannot be told to leave it.
func (h *Helper) ask(ctx context.Context, do string, request, out any) error {
	line, err := json.Marshal(request)
	if err != nil {
		return err
	}
	select {
	case <-h.stopped:
		return ErrStopped
	default:
	}
	select {
	case h.turn <- struct{}{}:
	case <-h.stopped:
		return ErrStopped
	case <-ctx.Done():
		return ctx.Err()
	}
	type outcome struct {
		result json.RawMessage
		err    error
	}
	done := make(chan outcome, 1)
	go func() {
		defer func() { <-h.turn }()
		started := time.Now()
		result, err := h.work(do, line)
		h.o.Log.Debug("drawing program", "do", do, "bytes", len(line), "took", time.Since(started), "err", err)
		h.rest()
		done <- outcome{result, err}
	}()
	select {
	case o := <-done:
		if o.err != nil {
			return o.err
		}
		return json.Unmarshal(o.result, out)
	case <-ctx.Done():
		return ctx.Err()
	}
}

// work asks the process, starting it when it does not run. When it dies over the request, the request gets a second try:
// the program also ends by itself, after a very large picture, perhaps just as it is asked something.
func (h *Helper) work(do string, request []byte) (json.RawMessage, error) {
	if h.idle != nil {
		h.idle.Stop()
	}
	for try := 1; ; try++ {
		select {
		case <-h.stopped:
			return nil, ErrStopped
		default:
		}
		if h.process != nil && h.process.ended() {
			h.end()
		}
		if h.process == nil {
			p, err := h.start()
			if err != nil {
				return nil, err
			}
			h.process = p
		}
		answer, err := h.process.ask(do, request, h.o.Timeout, h.stopped)
		if err == nil {
			return answer.outcome()
		}
		h.process.end()
		said := h.process.said()
		h.process = nil
		if errors.Is(err, ErrStopped) {
			return nil, err
		}
		h.o.Log.Warn("the drawing program did not answer", "do", do, "bytes", len(request), "try", try, "err", err, "stderr", said)
		if errors.Is(err, ErrTooLong) {
			return nil, err
		}
		if try == 2 {
			return nil, ErrBroken
		}
	}
}

// rest ends the process when nobody asks anything for a while.
func (h *Helper) rest() {
	h.idle = time.AfterFunc(h.o.Idle, func() {
		select {
		case h.turn <- struct{}{}:
			h.end()
			<-h.turn
		default: // asked again just now
		}
	})
}

func (h *Helper) start() (*process, error) {
	if len(h.o.Command) == 0 {
		return nil, errors.New("this server has no drawing program (LOOP_NOW_DRAWING_HELPER)")
	}
	if err := os.MkdirAll(h.o.Dir, 0o700); err != nil {
		return nil, err
	}
	fonts, err := h.fonts()
	if err != nil {
		return nil, fmt.Errorf("the drawing program has no fonts: %w", err)
	}
	command := append(append([]string(nil), h.o.Command...), "--fonts", fonts)
	if h.o.started != nil {
		h.o.started(command)
	}
	p, err := startProcess(command, h.o.Dir, h.o.Env)
	if err != nil {
		return nil, fmt.Errorf("start the drawing program: %w", err)
	}
	return p, nil
}

// fonts returns the folder with the editor's fonts. The console has them already, so they are not in the packages a
// second time: they are written into the program's folder once, and again with another version of the editor.
func (h *Helper) fonts() (string, error) {
	own := filepath.Join(filepath.Dir(h.o.Command[len(h.o.Command)-1]), "fonts")
	if st, err := os.Stat(own); err == nil && st.IsDir() {
		return own, nil
	}
	if h.o.Console == nil {
		return "", errors.New("this server has no console, and none are next to the program")
	}
	found, err := fs.Glob(h.o.Console, "assets/excalidraw-*/fonts")
	if err != nil || len(found) == 0 {
		return "", errors.New("the console has none (assets/excalidraw-*/fonts)")
	}
	from := found[len(found)-1]
	name := "fonts-" + strings.TrimPrefix(path.Base(path.Dir(from)), "excalidraw-")
	folder := filepath.Join(h.o.Dir, name)
	if _, err := os.Stat(folder); err == nil {
		return folder, nil
	}
	written, err := os.MkdirTemp(h.o.Dir, "new-")
	if err != nil {
		return "", err
	}
	defer os.RemoveAll(written)
	files, err := fs.Sub(h.o.Console, from)
	if err != nil {
		return "", err
	}
	if err := os.CopyFS(written, files); err != nil {
		return "", err
	}
	// All of them or none: a server that ends in the middle leaves no half a folder under the name.
	if err := os.Rename(written, folder); err != nil {
		return "", err
	}
	entries, _ := os.ReadDir(h.o.Dir)
	for _, e := range entries {
		if e.Name() != name && (strings.HasPrefix(e.Name(), "fonts-") || strings.HasPrefix(e.Name(), "new-")) {
			_ = os.RemoveAll(filepath.Join(h.o.Dir, e.Name()))
		}
	}
	return folder, nil
}
