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
	DefaultQueueSize = 32
	// DefaultMaxAge drops an event that waited this long: a late notification only confuses.
	DefaultMaxAge = 2 * time.Minute
	sendTimeout   = 15 * time.Second
)

// DefaultPauses are the waits before sending an event again after the relay could not be reached or failed (the
// contract's example): after the last one the event is dropped.
var DefaultPauses = []time.Duration{2 * time.Second, 10 * time.Second, 30 * time.Second}

// Notifier sends events to the relay, one at a time, in the order they came.
type Notifier struct {
	Account *relay.Account
	Client  *relay.Client
	Log     *slog.Logger
	// Pauses are the waits before each new try (nil: DefaultPauses); QueueSize how many events wait at most (more are
	// dropped); MaxAge how long one may wait. Zero means the defaults above.
	Pauses    []time.Duration
	QueueSize int
	MaxAge    time.Duration

	once   sync.Once
	queue  chan item
	ctx    context.Context
	cancel context.CancelFunc
	done   chan struct{}

	mu       sync.Mutex
	closed   bool
	pending  int
	failing  bool // the last event could not be sent; warned once until one is sent again
	dropping bool // the queue was full; warned once until an event fits again
	// holdUntil is when the relay's rate limit resets (a 429's Retry-After); events before it are dropped unsent.
	holdUntil time.Time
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
		n.queue = make(chan item, size)
		n.ctx, n.cancel = context.WithCancel(context.Background())
		n.done = make(chan struct{})
		go n.loop()
	})
}

// item is an event waiting: its kind, when it happened, and how to make it (run by the sending loop, so reading names
// from the database never holds up the caller).
type item struct {
	kind  string
	at    time.Time
	build func(ctx context.Context) (Event, bool)
}

// Wants reports whether an event of kind would be sent now: this computer is signed in and the person's notification
// settings allow the kind.
func (n *Notifier) Wants(kind string) bool {
	return n != nil && n.Account != nil && n.Account.Notify().Allows(kind) && n.Account.Credential() != ""
}

// Notify queues ev for the relay when Wants(ev.Kind); it never waits for the relay.
func (n *Notifier) Notify(ev Event) {
	n.NotifyLater(ev.Kind, func(context.Context) (Event, bool) { return ev, true })
}

// NotifyLater is Notify for an event made later, by build, in the sending loop; build returns false when there is
// nothing to send after all. It never waits for build or the relay.
func (n *Notifier) NotifyLater(kind string, build func(ctx context.Context) (Event, bool)) {
	if !n.Wants(kind) {
		return
	}
	n.start()
	n.mu.Lock()
	defer n.mu.Unlock()
	if n.closed {
		return
	}
	select {
	case n.queue <- item{kind: kind, at: time.Now().UTC(), build: build}:
		n.pending++
		n.dropping = false
	default:
		if !n.dropping {
			n.dropping = true
			n.log().Warn("too many events wait for the relay; dropping new ones until they are sent", "kind", kind)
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
		case it := <-n.queue:
			n.process(it)
			n.mu.Lock()
			n.pending--
			n.mu.Unlock()
		}
	}
}

// process makes the event and sends it.
func (n *Notifier) process(it item) {
	ctx, cancel := context.WithTimeout(n.ctx, sendTimeout)
	ev, ok := it.build(ctx)
	cancel()
	if !ok || n.ctx.Err() != nil {
		return
	}
	he := relay.HostEvent{EventID: newID(), Kind: it.kind, AgentName: Line(ev.AgentName, relay.MaxNameLength), Path: safePath(ev.Path),
		CreatedAt: it.at}
	if he.AgentName == "" {
		he.AgentName = "Agent"
	}
	if p := Line(ev.ProjectName, relay.MaxNameLength); p != "" {
		he.ProjectName = &p
	}
	if t := Line(ev.Title, relay.MaxEventTitle); t != "" {
		he.Title = &t
	}
	n.send(he)
}

// send tries ev a few times, pausing longer after each failure that may pass by itself (the relay could not be reached
// or failed), then drops it. A retry sends the same eventId, so the relay sends it once. It never resends an event the
// relay refused: on 429 it holds every event back until the limit resets, on 401 it signs this computer out, and on 404
// (this computer's host was released) it registers again and sends once more.
func (n *Notifier) send(ev relay.HostEvent) {
	pauses, maxAge := n.Pauses, n.MaxAge
	if pauses == nil {
		pauses = DefaultPauses
	}
	if maxAge <= 0 {
		maxAge = DefaultMaxAge
	}
	var err error
	registered := false
	for try := 0; ; try++ {
		if time.Since(ev.CreatedAt) > maxAge {
			err = errors.New("the event waited too long")
			break
		}
		// Signed out or turned off meanwhile: nothing to send.
		cred := n.Account.Credential()
		if cred == "" || !n.Account.Notify().Allows(ev.Kind) {
			return
		}
		n.mu.Lock()
		hold := n.holdUntil
		n.mu.Unlock()
		if time.Now().Before(hold) {
			n.log().Debug("the relay's limit for events has not reset; dropped an event", "kind", ev.Kind)
			return
		}
		var hostID string
		hostID, err = n.sendOnce(cred, ev)
		if err == nil {
			n.sent()
			return
		}
		if n.ctx.Err() != nil {
			return
		}
		var re *relay.Error
		errors.As(err, &re)
		switch {
		case relay.Code(err) == relay.CodeUnauthorized:
			n.Account.Forget(cred)
		case re != nil && re.Status == http.StatusTooManyRequests:
			wait := re.RetryAfter
			if wait <= 0 {
				wait = time.Minute
			}
			n.mu.Lock()
			n.holdUntil = time.Now().Add(wait)
			n.mu.Unlock()
		case relay.Code(err) == relay.CodeNotFound && hostID != "" && !registered:
			// The relay no longer knows this computer's host (released): register again and resend at once.
			registered = true
			n.log().Info("the relay no longer knows this computer's host; registering again", "hostId", hostID)
			if id, _ := n.Account.Host(); id == hostID {
				if e := n.Account.SetHost("", ""); e != nil {
					err = e
					break
				}
			}
			try--
			continue
		case retryable(err) && try < len(pauses):
			t := time.NewTimer(pauses[try])
			select {
			case <-n.ctx.Done():
				t.Stop()
				return
			case <-t.C:
			}
			continue
		}
		break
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

// sendOnce sends ev for this computer's host, registering it first when it has none; it returns the host id it used.
func (n *Notifier) sendOnce(cred string, ev relay.HostEvent) (string, error) {
	ctx, cancel := context.WithTimeout(n.ctx, sendTimeout)
	defer cancel()
	hostID, err := n.Account.EnsureHost(ctx, cred)
	if err != nil {
		return "", err
	}
	return hostID, n.Client.SendEvent(ctx, cred, hostID, ev)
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

// retryable reports whether a failure may pass by itself: the relay could not be reached or failed (5xx), or this
// computer could not keep its registration.
func retryable(err error) bool {
	var re *relay.Error
	if errors.As(err, &re) {
		return re.Status == 0 || re.Status >= 500 || re.Code == relay.CodeBusy || re.Status == http.StatusRequestTimeout
	}
	return true
}

func newID() string {
	if id, err := uuid.NewV7(); err == nil {
		return id.String()
	}
	return uuid.NewString()
}

// Line is the first non-blank line of s, its white space and control characters collapsed to single spaces, without
// text-direction controls, at most max characters (cut with an ellipsis): the contract's rules for names and titles.
func Line(s string, max int) string {
	s = strings.ToValidUTF8(s, "")
	for _, l := range strings.FieldsFunc(s, func(r rune) bool { return r == '\n' || r == '\r' || r == 0x2028 || r == 0x2029 }) {
		// Text-direction controls could make a name read as another; control characters and white space become one space.
		l = strings.Map(func(r rune) rune {
			if r >= 0x202A && r <= 0x202E || r >= 0x2066 && r <= 0x2069 {
				return -1
			}
			return r
		}, l)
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

// maxPath is the longest path the relay takes.
const maxPath = 512

// safePath is path when it keeps the contract's rules (starts with / but not //, at most 512 characters of printable
// ASCII without spaces, backslashes, quotes, angle brackets, backticks, braces, | or ^), else the overview, /.
func safePath(path string) string {
	if len(path) > maxPath || !strings.HasPrefix(path, "/") || strings.HasPrefix(path, "//") {
		return "/"
	}
	for i := 0; i < len(path); i++ {
		if c := path[i]; c <= ' ' || c >= 0x7f || strings.IndexByte("\\\"<>`{}|^", c) >= 0 {
			return "/"
		}
	}
	return path
}
