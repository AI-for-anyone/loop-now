// Package push tells the Loop Now relay when something on this computer needs the person (an approval, a question, a
// task that finished or blocked, a long reply that ended), so the relay can notify the account's phones. It sends who
// and where, never what was said: an Agent's and project's name, one short line and the console route that opens the
// place. Sending is best effort: Notify never blocks, a few retries follow a failure, then the event is dropped.
package push

import (
	"context"
	"errors"
	"log/slog"
	"net/http"
	"strings"
	"sync"
	"time"
	"unicode"
	"unicode/utf8"

	"github.com/google/uuid"

	"loop-now/internal/server/relay"
)

// Event is one thing the person's phones hear about.
type Event struct {
	// Kind is one of the relay.Kind… constants.
	Kind string
	// AgentName is the Agent that needs the person; ProjectName its project, empty for a platform Agent.
	AgentName   string
	ProjectName string
	// Title is a short line; only its first line is sent, at most relay.MaxEventTitle characters.
	Title string
	// Path is the console route that opens the place.
	Path string
}

// Notifier defaults.
const (
	DefaultTries     = 4
	DefaultBackoff   = time.Second
	DefaultQueueSize = 32
	// DefaultMaxAge drops an event that waited this long: a late notification only confuses.
	DefaultMaxAge = 2 * time.Minute
	sendTimeout   = 15 * time.Second
)

// Notifier sends events to the relay, one at a time, in the order they came.
type Notifier struct {
	Account *relay.Account
	Client  *relay.Client
	Log     *slog.Logger
	// Tries is how often an event is sent before it is dropped; Backoff the first wait between tries (doubled after
	// each); QueueSize how many events wait at most (more are dropped); MaxAge how long one may wait. Zero means the
	// defaults above.
	Tries     int
	Backoff   time.Duration
	QueueSize int
	MaxAge    time.Duration

	once   sync.Once
	queue  chan relay.HostEvent
	ctx    context.Context
	cancel context.CancelFunc
	done   chan struct{}

	mu       sync.Mutex
	closed   bool
	pending  int
	failing  bool // the last event could not be sent; warned once until one is sent again
	dropping bool // the queue was full; warned once until an event fits again
}

func (n *Notifier) log() *slog.Logger {
	if n.Log != nil {
		return n.Log
	}
	return slog.New(slog.DiscardHandler)
}

func (n *Notifier) start() {
	n.once.Do(func() {
		size := n.QueueSize
		if size <= 0 {
			size = DefaultQueueSize
		}
		n.queue = make(chan relay.HostEvent, size)
		n.ctx, n.cancel = context.WithCancel(context.Background())
		n.done = make(chan struct{})
		go n.loop()
	})
}

// Notify queues ev for the relay when this computer is signed in and the person's notify settings allow its kind; it
// never waits for the relay.
func (n *Notifier) Notify(ev Event) {
	if n == nil || n.Account == nil || !n.Account.Notify().Allows(ev.Kind) || n.Account.Credential() == "" {
		return
	}
	he := relay.HostEvent{EventID: newID(), Kind: ev.Kind, AgentName: ev.AgentName, Title: Line(ev.Title, relay.MaxEventTitle),
		Path: ev.Path, CreatedAt: time.Now().UTC()}
	if ev.ProjectName != "" {
		p := ev.ProjectName
		he.ProjectName = &p
	}
	n.start()
	n.mu.Lock()
	defer n.mu.Unlock()
	if n.closed {
		return
	}
	select {
	case n.queue <- he:
		n.pending++
		if n.dropping {
			n.dropping = false
		}
	default:
		if !n.dropping {
			n.dropping = true
			n.log().Warn("too many events wait for the relay; dropping new ones until they are sent", "kind", ev.Kind)
		}
	}
}

// Pending is how many events wait or are being sent.
func (n *Notifier) Pending() int {
	n.mu.Lock()
	defer n.mu.Unlock()
	return n.pending
}

// Close stops sending, for server shutdown; events still waiting are dropped.
func (n *Notifier) Close() {
	n.mu.Lock()
	n.closed = true
	n.mu.Unlock()
	n.once.Do(func() {}) // no loop starts after this
	if n.cancel == nil {
		return
	}
	n.cancel()
	<-n.done
}

func (n *Notifier) loop() {
	defer close(n.done)
	for {
		select {
		case <-n.ctx.Done():
			return
		case ev := <-n.queue:
			n.send(ev)
			n.mu.Lock()
			n.pending--
			n.mu.Unlock()
		}
	}
}

// send tries ev a few times, waiting longer after each failure, unless the failure cannot pass by itself.
func (n *Notifier) send(ev relay.HostEvent) {
	tries, wait, maxAge := n.Tries, n.Backoff, n.MaxAge
	if tries <= 0 {
		tries = DefaultTries
	}
	if wait <= 0 {
		wait = DefaultBackoff
	}
	if maxAge <= 0 {
		maxAge = DefaultMaxAge
	}
	var err error
	for try := 1; ; try++ {
		if time.Since(ev.CreatedAt) > maxAge {
			err = errors.New("the event waited too long")
			break
		}
		// Signed out or turned off meanwhile: nothing to send.
		cred := n.Account.Credential()
		if cred == "" || !n.Account.Notify().Allows(ev.Kind) {
			return
		}
		err = n.sendOnce(cred, ev)
		if err == nil {
			n.sent()
			return
		}
		if n.ctx.Err() != nil {
			return
		}
		if relay.Code(err) == relay.CodeUnauthorized {
			n.Account.Forget(cred)
			break
		}
		if try >= tries || !retryable(err) {
			break
		}
		t := time.NewTimer(wait)
		select {
		case <-n.ctx.Done():
			t.Stop()
			return
		case <-t.C:
		}
		wait *= 2
	}
	n.mu.Lock()
	warn := !n.failing
	n.failing = true
	n.mu.Unlock()
	if warn {
		n.log().Warn("could not tell the relay about an event for the account's phones; dropped it (warning again only after one gets through)",
			"kind", ev.Kind, "err", err)
	}
}

func (n *Notifier) sendOnce(cred string, ev relay.HostEvent) error {
	ctx, cancel := context.WithTimeout(n.ctx, sendTimeout)
	defer cancel()
	hostID, err := n.Account.EnsureHost(ctx, cred)
	if err != nil {
		return err
	}
	return n.Client.SendEvent(ctx, cred, hostID, ev)
}

func (n *Notifier) sent() {
	n.mu.Lock()
	was := n.failing
	n.failing = false
	n.mu.Unlock()
	if was {
		n.log().Info("events reach the relay again")
	}
}

// retryable reports whether a failure may pass by itself: the relay could not be reached, was busy or failed, or this
// computer could not keep its registration.
func retryable(err error) bool {
	var re *relay.Error
	if errors.As(err, &re) {
		return relay.Retryable(err) || re.Status == http.StatusRequestTimeout
	}
	return true
}

func newID() string {
	if id, err := uuid.NewV7(); err == nil {
		return id.String()
	}
	return uuid.NewString()
}

// Line is the first non-blank line of s, its white space collapsed to single spaces, at most max characters (cut with
// an ellipsis).
func Line(s string, max int) string {
	s = strings.ToValidUTF8(s, "")
	for _, l := range strings.FieldsFunc(s, func(r rune) bool { return r == '\n' || r == '\r' || r == 0x2028 || r == 0x2029 }) {
		l = strings.Join(strings.FieldsFunc(l, func(r rune) bool { return unicode.IsSpace(r) || unicode.IsControl(r) }), " ")
		if l == "" {
			continue
		}
		if utf8.RuneCountInString(l) > max {
			r := []rune(l)
			l = strings.TrimSpace(string(r[:max-1])) + "…"
		}
		return l
	}
	return ""
}
