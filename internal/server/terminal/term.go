package terminal

import (
	"bytes"
	"encoding/json"
	"errors"
	"io"
	"os"
	"os/exec"
	"sync"
	"time"

	"github.com/google/uuid"
)

// term is one terminal.
type term struct {
	s         *Service
	id        uuid.UUID
	number    int
	createdAt time.Time
	openedBy  Actor
	agentID   *uuid.UUID

	// Set once by Create before the loops start.
	cmd    *exec.Cmd
	master *os.File
	pid    int // the shell, which leads the terminal's session

	// inMu serializes writes to the shell.
	inMu sync.Mutex

	mu         sync.Mutex
	name       *string
	title      *string
	titles     titleParser
	lastUsed   time.Time
	cols, rows int
	buf        []byte // recent output, at most Scrollback (plus slack before trimming)
	truncated  bool   // older output than buf was dropped
	viewers    map[*viewer]struct{}
	idle       *time.Timer
	lastAttach map[uuid.UUID]time.Time
	// ending is set once the end was asked for (reason and who); ended once the shell is gone and the session cleaned up.
	ending    bool
	endReason EndReason
	endBy     *Actor
	ended     bool
	endedAt   time.Time
	exit      *int
	// done is closed when the terminal has ended; readDone when the output reader stopped.
	done     chan struct{}
	readDone chan struct{}
	// driver is the connection the terminal follows: it typed or resized last, or, when it left, the remaining one
	// active last. Only its screen answers the program's questions (each connection is told, see setDriverLocked).
	driver *viewer
	// redraw asks for a size change round trip on the next resize, so full-screen programs draw again for a console
	// whose recent output did not start at the beginning.
	redraw map[*viewer]bool
}

func (t *term) isEnded() bool {
	t.mu.Lock()
	defer t.mu.Unlock()
	return t.ended
}

func (t *term) info() Info {
	t.mu.Lock()
	defer t.mu.Unlock()
	return t.infoLocked()
}

func (t *term) infoLocked() Info {
	i := Info{ID: t.id, Number: t.number, Name: t.name, Title: t.title, State: StateRunning, CreatedAt: t.createdAt, LastUsedAt: t.lastUsed,
		OpenedBy: t.openedBy, AgentID: t.agentID, Viewers: len(t.viewers), Cols: t.cols, Rows: t.rows}
	if t.ended {
		at, reason := t.endedAt, t.endReason
		i.State, i.EndedAt, i.EndReason, i.ExitCode = StateEnded, &at, &reason, t.exit
		i.Viewers = 0
	}
	return i
}

// startIdleLocked starts the idle timer while nobody is attached.
func (t *term) startIdleLocked() {
	if t.idle != nil || t.ending || len(t.viewers) > 0 {
		return
	}
	t.idle = time.AfterFunc(t.s.o.IdleTimeout, func() { t.requestEnd(EndIdle, nil) })
}

func (t *term) stopIdleLocked() {
	if t.idle != nil {
		t.idle.Stop()
		t.idle = nil
	}
}

// readLoop copies the shell's output to the recent output and to every attached console, until the pseudo-terminal
// closes. It never waits for a console.
func (t *term) readLoop() {
	defer close(t.readDone)
	buf := make([]byte, 32<<10)
	for {
		n, err := t.master.Read(buf)
		if n > 0 {
			t.output(buf[:n])
		}
		if err != nil {
			return
		}
	}
}

func (t *term) output(p []byte) {
	t.mu.Lock()
	defer t.mu.Unlock()
	if title, ok := t.titles.feed(p); ok {
		t.title = title
	}
	t.buf = append(t.buf, p...)
	max := t.s.o.Scrollback
	if len(t.buf) > max+max/4 {
		t.buf = append([]byte(nil), recent(t.buf, max)...)
		t.truncated = true
	}
	for v := range t.viewers {
		v.push(item{data: bytes.Clone(p)})
	}
}

// recent returns the last max bytes of b, starting after a line break when one is near, so a replay rarely starts in
// the middle of an escape sequence or a character.
func recent(b []byte, max int) []byte {
	if len(b) <= max {
		return b
	}
	cut := len(b) - max
	if i := bytes.IndexByte(b[cut:min(len(b), cut+4096)], '\n'); i >= 0 {
		cut += i + 1
	}
	return b[cut:]
}

// waitLoop waits for the shell to exit, cleans up its session and ends the terminal.
func (t *term) waitLoop() {
	_ = t.cmd.Wait()
	code := exitCode(t.cmd.ProcessState)
	// Background jobs and anything else still in the session end with it, as when it was closed.
	endSession(t.pid, t.s.o.HangupGrace)
	// Let the reader take what the shell wrote last, then close the pseudo-terminal: that also stops the reader when
	// a program that left the session still holds the other side open.
	select {
	case <-t.readDone:
	case <-time.After(500 * time.Millisecond):
	}
	_ = t.master.Close()
	<-t.readDone

	t.mu.Lock()
	reason, by := EndExited, (*Actor)(nil)
	if t.ending {
		reason, by = t.endReason, t.endBy
	}
	t.ending, t.ended, t.endReason, t.endedAt = true, true, reason, t.s.now()
	if reason == EndExited {
		t.exit = code
	}
	t.stopIdleLocked()
	viewers := make([]*viewer, 0, len(t.viewers))
	for v := range t.viewers {
		viewers = append(viewers, v)
	}
	clear(t.viewers)
	t.driver = nil
	exitMsg := t.exitMessageLocked()
	endedAt := t.endedAt
	t.mu.Unlock()

	for _, v := range viewers {
		if reason == endShutdown {
			v.closeWith(CloseGoingAway, "the server is stopping")
			continue
		}
		v.push(item{text: exitMsg})
		v.closeAfterFlush(CloseNormal, "the terminal ended")
	}
	close(t.done)
	t.s.o.Log.Info("a terminal ended", "terminal", t.id, "number", t.number, "reason", string(reason))
	switch reason {
	case endShutdown:
		t.s.remove(t)
		return
	case EndClosed:
		t.s.emit(Event{At: endedAt, Kind: EventClosed, By: by, Terminal: t.id, Number: t.number, EndReason: &reason})
	default:
		t.s.emit(Event{At: endedAt, Kind: EventEnded, Terminal: t.id, Number: t.number, EndReason: &reason})
	}
	t.s.keepEnded(t)
}

// keepEnded keeps an ended terminal on the list for EndedKeep, and at most maxEndedKept of them.
func (s *Service) keepEnded(t *term) {
	time.AfterFunc(s.o.EndedKeep, func() { s.remove(t) })
	s.mu.Lock()
	defer s.mu.Unlock()
	var ended []*term
	for _, o := range s.terms {
		if o != t && o.isEnded() {
			ended = append(ended, o)
		}
	}
	for len(ended) >= maxEndedKept {
		oldest := 0
		for i, o := range ended {
			if o.endedTime().Before(ended[oldest].endedTime()) {
				oldest = i
			}
		}
		delete(s.terms, ended[oldest].id)
		ended = append(ended[:oldest], ended[oldest+1:]...)
	}
}

func (t *term) endedTime() time.Time {
	t.mu.Lock()
	defer t.mu.Unlock()
	return t.endedAt
}

// requestEnd ends a running terminal for reason (by is who asked; nil for nobody): its session gets SIGHUP, then
// SIGKILL after the grace. The first reason asked for wins.
func (t *term) requestEnd(reason EndReason, by *Actor) {
	t.mu.Lock()
	if t.ending {
		t.mu.Unlock()
		return
	}
	t.ending, t.endReason, t.endBy = true, reason, by
	t.stopIdleLocked()
	pid := t.pid
	t.mu.Unlock()
	// A shell still starting has no process yet; Create ends it once it has.
	if pid > 0 {
		go endSession(pid, t.s.o.HangupGrace)
	}
}

func (t *term) exitMessageLocked() []byte {
	reason := t.endReason
	if reason == endShutdown {
		reason = EndClosed
	}
	b, _ := json.Marshal(map[string]any{"type": "exit", "reason": reason, "exitCode": t.exit})
	return b
}

// input writes what a console typed to the shell; the size then follows that console when it differs.
func (t *term) input(v *viewer, p []byte) error {
	t.mu.Lock()
	if t.ending {
		t.mu.Unlock()
		return nil
	}
	t.lastUsed = t.s.now()
	v.active = t.lastUsed
	t.setDriverLocked(v)
	if v.cols > 0 && (v.cols != t.cols || v.rows != t.rows) {
		t.resizeLocked(v.cols, v.rows)
	}
	t.mu.Unlock()
	t.inMu.Lock()
	defer t.inMu.Unlock()
	for len(p) > 0 {
		n, err := t.master.Write(p)
		if err != nil {
			if errors.Is(err, os.ErrClosed) || errors.Is(err, io.ErrClosedPipe) {
				return nil
			}
			return err
		}
		p = p[n:]
	}
	return nil
}

// resize sets the size a console asked for; the size follows whoever resized last.
func (t *term) resize(v *viewer, cols, rows int) {
	t.mu.Lock()
	defer t.mu.Unlock()
	v.cols, v.rows = cols, rows
	if t.ending {
		return
	}
	v.active = t.s.now()
	t.setDriverLocked(v)
	if t.redraw[v] {
		delete(t.redraw, v)
		if cols == t.cols && rows == t.rows {
			// Same size: a round trip through another size still makes full-screen programs draw again.
			other := rows - 1
			if other < 1 {
				other = rows + 1
			}
			_ = setSize(t.master, cols, other)
			t.cols, t.rows = 0, 0
		}
	}
	t.resizeLocked(cols, rows)
}

func driverMessage(you bool) []byte {
	if you {
		return []byte(`{"type":"driver","you":true}`)
	}
	return []byte(`{"type":"driver","you":false}`)
}

// setDriverLocked makes v (nil: none) the connection the terminal follows and tells every connection whether it is
// that one, when it changed.
func (t *term) setDriverLocked(v *viewer) {
	if t.driver == v {
		return
	}
	t.driver = v
	for o := range t.viewers {
		o.push(item{text: driverMessage(o == v)})
	}
}

// leaveLocked takes v off the connections; when the terminal followed it, it follows the remaining one active last.
func (t *term) leaveLocked(v *viewer) {
	delete(t.viewers, v)
	delete(t.redraw, v)
	if t.driver != v {
		return
	}
	var next *viewer
	for o := range t.viewers {
		if next == nil || o.active.After(next.active) {
			next = o
		}
	}
	t.driver = nil
	t.setDriverLocked(next)
}

func (t *term) resizeLocked(cols, rows int) {
	if cols == t.cols && rows == t.rows {
		return
	}
	if err := setSize(t.master, cols, rows); err != nil {
		t.s.o.Log.Warn("could not resize a terminal", "terminal", t.id, "err", err)
		return
	}
	t.cols, t.rows = cols, rows
	msg, _ := json.Marshal(map[string]any{"type": "size", "cols": cols, "rows": rows})
	for o := range t.viewers {
		o.push(item{text: msg})
	}
}
