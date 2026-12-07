package terminal

import (
	"context"
	"encoding/json"
	"sync"
	"time"

	"github.com/google/uuid"

	"loop-now/internal/server/browser/ws"
)

// Close codes the server ends an attach connection with (see the attachTerminal operation).
const (
	CloseNormal     = 1000 // the terminal ended
	CloseGoingAway  = 1001 // the server is stopping
	ClosePolicy     = 1008 // a message broke the rules
	CloseTooSlow    = 4001 // the connection could not keep up with the output
	CloseAccessLost = 4003 // this console may no longer use the terminal
)

// Limits of an attach connection.
const (
	// MaxInput is the longest message a console may send.
	MaxInput = 1 << 20
	// maxPending is how much output may wait for a slow console before it is dropped (on top of the recent output it
	// got when it attached).
	maxPending = 4 << 20
	// maxFrame is the most output in one message; batchDelay how long output gathers before it is sent.
	maxFrame   = 256 << 10
	batchDelay = 4 * time.Millisecond
	// pingEvery and idleAfter keep the connection alive through proxies and drop one that went silent.
	pingEvery = 25 * time.Second
	idleAfter = 75 * time.Second
)

// item is one message for a console: output bytes (binary) or a JSON text message.
type item struct {
	data []byte
	text []byte
}

func (i item) size() int { return len(i.data) + len(i.text) }

// viewer is one attached connection.
type viewer struct {
	conn *ws.Conn
	by   Actor

	// cols and rows are its last size (0 before it sent one); active is when it attached, typed or resized last.
	// Guarded by the terminal's mu.
	cols, rows int
	active     time.Time

	mu      sync.Mutex
	items   []item
	pending int
	// closing is set when the connection should close: at once (drop) or after what is queued (flush).
	closing *closeReq
	wake    chan struct{}
	stopped chan struct{}
	once    sync.Once
}

type closeReq struct {
	code   uint16
	reason string
	flush  bool
}

func newViewer(conn *ws.Conn, by Actor) *viewer {
	return &viewer{conn: conn, by: by, wake: make(chan struct{}, 1), stopped: make(chan struct{})}
}

func (v *viewer) signal() {
	select {
	case v.wake <- struct{}{}:
	default:
	}
}

// push queues a message; a console that falls more than maxPending behind is dropped (CloseTooSlow) instead of making
// anyone wait.
func (v *viewer) push(it item) {
	v.mu.Lock()
	defer v.mu.Unlock()
	if v.closing != nil {
		return
	}
	if v.pending+it.size() > maxPending {
		v.closing = &closeReq{code: CloseTooSlow, reason: "the connection could not keep up; attach again"}
		v.items, v.pending = nil, 0
		v.signal()
		return
	}
	v.items = append(v.items, it)
	v.pending += it.size()
	v.signal()
}

// closeWith closes the connection at once with code.
func (v *viewer) closeWith(code uint16, reason string) {
	v.mu.Lock()
	if v.closing == nil || v.closing.flush {
		v.closing = &closeReq{code: code, reason: reason}
		v.items, v.pending = nil, 0
	}
	v.mu.Unlock()
	v.signal()
}

// closeAfterFlush closes the connection with code once what is queued was sent.
func (v *viewer) closeAfterFlush(code uint16, reason string) {
	v.mu.Lock()
	if v.closing == nil {
		v.closing = &closeReq{code: code, reason: reason, flush: true}
	}
	v.mu.Unlock()
	v.signal()
}

// stop ends the write loop (the connection is closed by whoever calls it).
func (v *viewer) stop() { v.once.Do(func() { close(v.stopped) }) }

// writeLoop sends what is queued, gathering output for batchDelay, and pings; it closes the connection when asked
// or when a write fails.
func (v *viewer) writeLoop() {
	ping := time.NewTicker(pingEvery)
	defer ping.Stop()
	for {
		select {
		case <-v.stopped:
			return
		case <-ping.C:
			if err := v.conn.Ping(); err != nil {
				v.finish(nil)
				return
			}
			continue
		case <-v.wake:
		}
		time.Sleep(batchDelay)
		v.mu.Lock()
		items, closing := v.items, v.closing
		v.items, v.pending = nil, 0
		v.mu.Unlock()
		if closing != nil && !closing.flush {
			v.finish(closing)
			return
		}
		if err := v.send(items); err != nil {
			v.finish(nil)
			return
		}
		if closing != nil {
			v.mu.Lock()
			more := len(v.items) > 0
			v.mu.Unlock()
			if !more {
				v.finish(closing)
				return
			}
			v.signal()
		}
	}
}

func (v *viewer) send(items []item) error {
	var out []byte
	flush := func() error {
		if len(out) == 0 {
			return nil
		}
		err := v.conn.WriteBinary(out)
		out = nil
		return err
	}
	for _, it := range items {
		if it.text != nil {
			if err := flush(); err != nil {
				return err
			}
			if err := v.conn.WriteText(it.text); err != nil {
				return err
			}
			continue
		}
		for len(it.data) > 0 {
			n := min(len(it.data), maxFrame-len(out))
			out = append(out, it.data[:n]...)
			it.data = it.data[n:]
			if len(out) >= maxFrame {
				if err := flush(); err != nil {
					return err
				}
			}
		}
	}
	return flush()
}

func (v *viewer) finish(c *closeReq) {
	if c != nil {
		_ = v.conn.CloseWith(c.code, c.reason)
	} else {
		_ = v.conn.CloseWith(CloseGoingAway, "")
	}
	v.stop()
}

// clientMessage is a text message from the console.
type clientMessage struct {
	Type string `json:"type"`
	Cols int    `json:"cols"`
	Rows int    `json:"rows"`
}

// Serve runs an attach connection to terminal id until it closes: the terminal as it is, the recent output, live
// output, and the exit message once it ends; the console's input and size go to the shell. It returns when the
// connection is done. ctx ending (for example the device was removed) closes the connection with CloseAccessLost.
func (s *Service) Serve(ctx context.Context, id uuid.UUID, conn *ws.Conn, by Actor) error {
	t, err := s.get(id)
	if err != nil {
		_ = conn.CloseWith(CloseNormal, "the terminal is gone")
		return err
	}
	conn.SetIdleTimeout(idleAfter)
	conn.SetWriteTimeout(30 * time.Second)
	v := newViewer(conn, by)

	t.mu.Lock()
	snapshot := append([]byte(nil), recent(t.buf, s.o.Scrollback)...)
	truncated := t.truncated || len(snapshot) < len(t.buf)
	attached, _ := json.Marshal(map[string]any{"type": "attached", "terminal": t.infoLocked(), "truncated": truncated})
	v.items = []item{{text: attached}}
	if len(snapshot) > 0 {
		v.items = append(v.items, item{data: snapshot})
	}
	var attachEvent *Event
	if t.ended {
		v.items = append(v.items, item{text: []byte(`{"type":"live"}`)}, item{text: t.exitMessageLocked()})
		v.closing = &closeReq{code: CloseNormal, reason: "the terminal ended", flush: true}
	} else {
		if t.redraw == nil {
			t.redraw = map[*viewer]bool{}
		}
		t.redraw[v] = truncated
		now := s.now()
		v.active = now
		// The first connection is followed at once; a later one once it types or resizes. Told before live, so the
		// screen knows before it may answer.
		if t.driver == nil {
			t.driver = v
		}
		v.items = append(v.items, item{text: driverMessage(t.driver == v)}, item{text: []byte(`{"type":"live"}`)})
		t.viewers[v] = struct{}{}
		t.stopIdleLocked()
		t.lastUsed = now
		if now.Sub(t.lastAttach[by.device()]) >= attachRecordEvery {
			t.lastAttach[by.device()] = now
			attachEvent = &Event{At: now, Kind: EventAttached, By: &by, Terminal: t.id, Number: t.number}
		}
	}
	t.mu.Unlock()
	if attachEvent != nil {
		s.emit(*attachEvent)
	}
	v.signal()

	go v.writeLoop()
	stopWatch := context.AfterFunc(ctx, func() { v.closeWith(CloseAccessLost, "this console may no longer use the terminal") })
	defer stopWatch()

	for {
		isBinary, msg, err := conn.ReadMessage()
		if err != nil {
			break
		}
		if isBinary {
			if err := t.input(v, msg); err != nil {
				s.o.Log.Warn("could not write to a terminal", "terminal", t.id, "err", err)
			}
			continue
		}
		var m clientMessage
		if err := json.Unmarshal(msg, &m); err != nil || m.Type != "resize" || m.Cols < 1 || m.Cols > MaxSize || m.Rows < 1 || m.Rows > MaxSize {
			v.closeWith(ClosePolicy, "messages are input bytes or a resize with cols and rows from 1 to 1000")
			break
		}
		t.resize(v, m.Cols, m.Rows)
	}

	t.mu.Lock()
	if _, ok := t.viewers[v]; ok {
		t.leaveLocked(v)
		t.lastUsed = s.now()
		t.startIdleLocked()
	}
	t.mu.Unlock()
	v.mu.Lock()
	closing := v.closing != nil
	v.mu.Unlock()
	if closing {
		// Let the write loop send the close it was asked for.
		select {
		case <-v.stopped:
		case <-time.After(time.Second):
		}
	}
	v.stop()
	_ = conn.Close()
	return nil
}
