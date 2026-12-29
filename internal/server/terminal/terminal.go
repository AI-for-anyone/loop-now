// Package terminal runs the terminals of the console's Terminal page: the login shell of the user the server runs
// as, on a pseudo-terminal, owned by the server and independent of any connection. Consoles attach over a WebSocket
// (Serve): they get the recent output, then live output, and send input and their size. A terminal keeps running with
// nobody attached; it ends when its shell exits, when someone closes it, when the switch goes off (EndAll), when the
// server stops, or after IdleTimeout with nobody attached. Ending one ends every process of its session (SIGHUP, then
// SIGKILL after HangupGrace for those that do not ignore SIGHUP); programs that left the session keep running, as over
// SSH. Nothing it shows or is sent is written anywhere; only who used it and when (Event) goes to OnEvent.
//
// Who may use it is decided by the caller (httpapi); this package only runs terminals.
package terminal

import (
	"context"
	"errors"
	"log/slog"
	"os"
	"slices"
	"sync"
	"time"

	"github.com/google/uuid"

	"loop-now/internal/server/apperr"
)

// Defaults of Options.
const (
	DefaultMaxRunning  = 8
	DefaultScrollback  = 1 << 20
	DefaultIdleTimeout = 24 * time.Hour
	DefaultHangupGrace = 3 * time.Second
	DefaultEndedKeep   = time.Hour
	// maxEndedKept is how many ended terminals the list keeps at most.
	maxEndedKept = 16
	// MaxSize bounds cols and rows.
	MaxSize = 1000
	// MaxNameLength is the longest name a person can give a terminal; maxTitleLength the longest title kept.
	MaxNameLength  = 64
	maxTitleLength = 128
	// attachRecordEvery is how often at most an attach of one device to one terminal is recorded.
	attachRecordEvery = 10 * time.Minute
)

// EndReason is why a terminal ended (the TerminalEndReason schema).
type EndReason string

const (
	EndExited      EndReason = "exited"
	EndClosed      EndReason = "closed"
	EndIdle        EndReason = "idle"
	EndSwitchedOff EndReason = "switched_off"
	// endShutdown is the server stopping: not shown (the terminal is gone after the restart) and not recorded.
	endShutdown EndReason = "shutdown"
)

// The kinds of Actor.
const (
	ActorComputer      = "computer"
	ActorDevice        = "device"
	ActorConfiguration = "configuration"
)

// Actor is who did something (the TerminalActor schema).
type Actor struct {
	Kind       string     `json:"kind"`
	DeviceID   *uuid.UUID `json:"deviceId"`
	DeviceName *string    `json:"deviceName"`
}

// Computer is the console on this computer.
func Computer() Actor { return Actor{Kind: ActorComputer} }

// Device is a paired device at the remote door.
func Device(id uuid.UUID, name string) Actor {
	return Actor{Kind: ActorDevice, DeviceID: &id, DeviceName: &name}
}

// device is the actor's device; uuid.Nil for this computer.
func (a Actor) device() uuid.UUID {
	if a.DeviceID == nil {
		return uuid.Nil
	}
	return *a.DeviceID
}

// Info is a terminal as the API shows it (the Terminal schema).
type Info struct {
	ID         uuid.UUID  `json:"id"`
	Number     int        `json:"number"`
	Name       *string    `json:"name"`
	Title      *string    `json:"title"`
	State      string     `json:"state"`
	CreatedAt  time.Time  `json:"createdAt"`
	LastUsedAt time.Time  `json:"lastUsedAt"`
	OpenedBy   Actor      `json:"openedBy"`
	AgentID    *uuid.UUID `json:"agentId"`
	Viewers    int        `json:"viewers"`
	Cols       int        `json:"cols"`
	Rows       int        `json:"rows"`
	EndedAt    *time.Time `json:"endedAt"`
	EndReason  *EndReason `json:"endReason"`
	ExitCode   *int       `json:"exitCode"`
}

// The states of a terminal.
const (
	StateRunning = "running"
	StateEnded   = "ended"
)

// The kinds of Event.
const (
	EventOpened   = "opened"
	EventAttached = "attached"
	EventClosed   = "closed"
	EventEnded    = "ended"
)

// Event is one entry for the usage record: who opened, attached to or closed which terminal, or why it ended by
// itself. Never what was typed or shown.
type Event struct {
	At        time.Time
	Kind      string
	By        *Actor
	Terminal  uuid.UUID
	Number    int
	EndReason *EndReason
}

// Options configure the Service; zero values take the defaults.
type Options struct {
	// Shell is the login shell to run; empty: LoginShell().
	Shell string
	// Home is the home folder (HOME, and the shell's working folder unless Start.Dir names another one); User the user name (USER, LOGNAME). Empty: the
	// user the server runs as.
	Home, User string
	// Locale is LANG and LC_* for the shell ("NAME=value"); nil: Locale().
	Locale []string
	// MaxRunning terminals may run at once.
	MaxRunning int
	// Scrollback is how many bytes of recent output a terminal keeps for consoles that attach.
	Scrollback int
	// IdleTimeout ends a terminal nobody was attached to for this long.
	IdleTimeout time.Duration
	// HangupGrace is how long the processes of an ending terminal's session have after SIGHUP before SIGKILL.
	HangupGrace time.Duration
	// EndedKeep is how long an ended terminal stays on the list.
	EndedKeep time.Duration
	// OnEvent receives the usage record's entries; it must not block for long. nil drops them.
	OnEvent func(Event)
	Now     func() time.Time
	Log     *slog.Logger
}

// Service holds the terminals.
type Service struct {
	o Options

	mu     sync.Mutex
	terms  map[uuid.UUID]*term
	next   int
	closed bool
}

// New makes a Service; nothing runs until Create.
func New(o Options) *Service {
	if o.MaxRunning <= 0 {
		o.MaxRunning = DefaultMaxRunning
	}
	if o.Scrollback <= 0 {
		o.Scrollback = DefaultScrollback
	}
	if o.IdleTimeout <= 0 {
		o.IdleTimeout = DefaultIdleTimeout
	}
	if o.HangupGrace <= 0 {
		o.HangupGrace = DefaultHangupGrace
	}
	if o.EndedKeep <= 0 {
		o.EndedKeep = DefaultEndedKeep
	}
	if o.Now == nil {
		o.Now = time.Now
	}
	if o.Log == nil {
		o.Log = slog.New(slog.DiscardHandler)
	}
	return &Service{o: o, terms: map[uuid.UUID]*term{}}
}

func (s *Service) now() time.Time { return s.o.Now().UTC() }

func (s *Service) emit(e Event) {
	if s.o.OnEvent != nil {
		s.o.OnEvent(e)
	}
}

// notFound is the error for a terminal that does not exist (or was taken off the list).
func notFound() error { return apperr.NotFound("Terminal") }

// List returns the running terminals, oldest first, then the ended ones still kept, newest first.
func (s *Service) List() []Info {
	s.mu.Lock()
	terms := make([]*term, 0, len(s.terms))
	for _, t := range s.terms {
		terms = append(terms, t)
	}
	s.mu.Unlock()
	var running, ended []Info
	for _, t := range terms {
		i := t.info()
		if i.State == StateRunning {
			running = append(running, i)
		} else {
			ended = append(ended, i)
		}
	}
	slices.SortFunc(running, func(a, b Info) int { return a.Number - b.Number })
	slices.SortFunc(ended, func(a, b Info) int { return b.EndedAt.Compare(*a.EndedAt) })
	// Never nil: the list is an array in the API even when empty.
	return append(append(make([]Info, 0, len(running)+len(ended)), running...), ended...)
}

func (s *Service) get(id uuid.UUID) (*term, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	t, ok := s.terms[id]
	if !ok {
		return nil, notFound()
	}
	return t, nil
}

// Get returns one terminal.
func (s *Service) Get(id uuid.UUID) (Info, error) {
	t, err := s.get(id)
	if err != nil {
		return Info{}, err
	}
	return t.info(), nil
}

// limitError is returned by Create when MaxRunning terminals run.
func limitError() error {
	return apperr.Conflict(apperr.CodeTerminalLimit, "The most terminals that may run at once are running. Close one first.")
}

// Start is what a new terminal starts with.
type Start struct {
	// Cols and Rows are its size; 80 × 24 when 0.
	Cols, Rows int
	// Dir is the folder its shell starts in; empty: the home folder.
	Dir string
	// AgentID is the Agent it is opened for (Dir is that Agent's folder then); nil: none.
	AgentID *uuid.UUID
}

// Create starts a terminal, opened by by.
func (s *Service) Create(by Actor, start Start) (Info, error) {
	cols, rows, dir := start.Cols, start.Rows, start.Dir
	if dir == "" {
		dir = s.home()
	}
	if cols <= 0 {
		cols = 80
	}
	if rows <= 0 {
		rows = 24
	}
	cols, rows = min(cols, MaxSize), min(rows, MaxSize)
	s.mu.Lock()
	if s.closed {
		s.mu.Unlock()
		return Info{}, apperr.Conflict(apperr.CodeTerminalUnavailable, "The server is stopping.")
	}
	running := 0
	for _, t := range s.terms {
		if !t.isEnded() {
			running++
		}
	}
	if running >= s.o.MaxRunning {
		s.mu.Unlock()
		return Info{}, limitError()
	}
	s.next++
	number := s.next
	now := s.now()
	t := &term{s: s, id: uuid.Must(uuid.NewV7()), number: number, createdAt: now, lastUsed: now, openedBy: by, agentID: start.AgentID, cols: cols, rows: rows,
		viewers: map[*viewer]struct{}{}, done: make(chan struct{}), readDone: make(chan struct{}), lastAttach: map[uuid.UUID]time.Time{}}
	// Reserve the slot while the shell starts.
	s.terms[t.id] = t
	s.mu.Unlock()

	cmd, master, err := startShell(shellConfig{shell: s.shell(), dir: dir, env: s.env(), cols: cols, rows: rows})
	if err != nil {
		s.mu.Lock()
		delete(s.terms, t.id)
		s.mu.Unlock()
		close(t.done)
		s.o.Log.Error("could not start a terminal", "err", err)
		return Info{}, err
	}
	t.mu.Lock()
	t.cmd, t.master, t.pid = cmd, master, cmd.Process.Pid
	t.startIdleLocked()
	// An end asked for while the shell started (the switch went off) happens now.
	endNow := t.ending
	t.mu.Unlock()
	if endNow {
		go endSession(cmd.Process.Pid, s.o.HangupGrace)
	}
	go t.readLoop()
	go t.waitLoop()
	s.o.Log.Info("opened a terminal", "terminal", t.id, "number", number, "by", by.Kind)
	s.emit(Event{At: now, Kind: EventOpened, By: &by, Terminal: t.id, Number: number})
	return t.info(), nil
}

// Rename gives a terminal a name; nil takes it away.
func (s *Service) Rename(id uuid.UUID, name *string) (Info, error) {
	t, err := s.get(id)
	if err != nil {
		return Info{}, err
	}
	t.mu.Lock()
	t.name = name
	t.mu.Unlock()
	return t.info(), nil
}

// Close ends a running terminal (EndClosed, by by) and waits until it has ended or ctx ends; an ended one is taken
// off the list.
func (s *Service) Close(ctx context.Context, id uuid.UUID, by Actor) error {
	t, err := s.get(id)
	if err != nil {
		return err
	}
	if t.isEnded() {
		s.remove(t)
		return nil
	}
	t.requestEnd(EndClosed, &by)
	select {
	case <-t.done:
		return nil
	case <-ctx.Done():
		return ctx.Err()
	}
}

func (s *Service) remove(t *term) {
	s.mu.Lock()
	if s.terms[t.id] == t {
		delete(s.terms, t.id)
	}
	s.mu.Unlock()
}

// EndAll ends every running terminal (EndSwitchedOff when the switch went off) and waits until they ended or ctx
// ends.
func (s *Service) EndAll(ctx context.Context, reason EndReason) {
	s.mu.Lock()
	var terms []*term
	for _, t := range s.terms {
		terms = append(terms, t)
	}
	s.mu.Unlock()
	for _, t := range terms {
		t.requestEnd(reason, nil)
	}
	for _, t := range terms {
		select {
		case <-t.done:
		case <-ctx.Done():
			return
		}
	}
}

// Shutdown ends every terminal for the server's stop: their connections close with 1001 (going away), and nothing
// is recorded. No terminal can be opened afterwards.
func (s *Service) Shutdown(ctx context.Context) {
	s.mu.Lock()
	s.closed = true
	s.mu.Unlock()
	s.EndAll(ctx, endShutdown)
}

// DropViewers closes the connections whose viewer's device matches with 4003 (this console may no longer use the
// terminal): for a device removed, its permission taken back, or this computer leaving the account it paired through.
// match is asked once per device (uuid.Nil for this computer), with no lock held.
func (s *Service) DropViewers(match func(device uuid.UUID) bool) {
	s.mu.Lock()
	var terms []*term
	for _, t := range s.terms {
		terms = append(terms, t)
	}
	s.mu.Unlock()
	var viewers []*viewer
	for _, t := range terms {
		t.mu.Lock()
		for v := range t.viewers {
			viewers = append(viewers, v)
		}
		t.mu.Unlock()
	}
	lost := map[uuid.UUID]bool{}
	for _, v := range viewers {
		d := v.by.device()
		drop, seen := lost[d]
		if !seen {
			drop = match(d)
			lost[d] = drop
		}
		if drop {
			v.closeWith(CloseAccessLost, "this console may no longer use the terminal")
		}
	}
}

// Running reports how many terminals run now.
func (s *Service) Running() int {
	s.mu.Lock()
	defer s.mu.Unlock()
	n := 0
	for _, t := range s.terms {
		if !t.isEnded() {
			n++
		}
	}
	return n
}

func (s *Service) shell() string {
	if s.o.Shell != "" {
		return s.o.Shell
	}
	return LoginShell()
}

func (s *Service) home() string {
	if s.o.Home != "" {
		return s.o.Home
	}
	home, _ := currentUser()
	return home
}

func (s *Service) env() []string {
	home, user := currentUser()
	if s.o.Home != "" {
		home = s.o.Home
	}
	if s.o.User != "" {
		user = s.o.User
	}
	locale := s.o.Locale
	if locale == nil {
		locale = Locale()
	}
	return shellEnv(home, user, s.shell(), locale)
}

// errUnsupported is the error of startShell where there are no terminals.
var errUnsupported = errors.New("terminals are not supported on this system")

// shellConfig is what startShell needs.
type shellConfig struct {
	shell, dir string
	env        []string
	cols, rows int
}

// exitCode is the shell's exit status when it exited by itself; nil when a signal ended it.
func exitCode(state *os.ProcessState) *int {
	if state == nil || !state.Exited() {
		return nil
	}
	code := state.ExitCode()
	return &code
}
