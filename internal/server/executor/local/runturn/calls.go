package runturn

import (
	"sync"
	"sync/atomic"
	"time"
)

// Call is one model call of a turn as its CLI reports it: when it began, gave its first output and ended, and its
// token counts. A figure the CLI does not give is nil; none is estimated. The same call may be reported more than once
// (at its first output, at its end) under one Key.
type Call struct {
	// Key tells the calls of a process apart; a call reported again keeps its key.
	Key                              uint64
	StartedAt, FirstTokenAt, EndedAt *time.Time
	Input, CacheRead, CacheWrite     *int64
	Output                           *int64
	Context, Window                  *int64
}

// CallCounts are the counts a CLI gives of a call; nil fields leave what the call has.
type CallCounts struct {
	Input, CacheRead, CacheWrite, Output *int64
	// Context is the context the CLI states for the call; when nil it is input with cache reads and writes, once all
	// three are known.
	Context *int64
	Window  *int64
}

// ModelCall tells sink, when it keeps model calls, of a call of the turn.
func ModelCall(sink any, c Call) {
	if s, ok := sink.(interface{ ModelCall(Call) }); ok {
		s.ModelCall(c)
	}
}

// Clock tells a runtime client when it saw something: a message (line) it read from the CLI, or, with a nil line, a
// moment of its own such as handing a message over. The times of model calls come from it. A nil Clock is the wall
// clock; a test gives one that tells which line a recorded time belongs to.
type Clock func(line []byte) time.Time

// At is when line was read (nil: now).
func (c Clock) At(line []byte) time.Time {
	if c == nil {
		return time.Now()
	}
	return c(line)
}

var callKeys atomic.Uint64

// Calls numbers and times the model calls of one turn for a runtime client. A call starts when the message reached
// the CLI (the turn's first call), at the last tool result that came back after the previous call ended, or else at
// that call's end; a turn the CLI began by itself has no start for its first call. A nil Calls does nothing.
type Calls struct {
	mu    sync.Mutex
	sink  any
	since *time.Time
	cur   *Call
	last  *Call
	ended int
	// quiet: a call is reported only once it ended (see NewQuietCalls).
	quiet bool
}

// NewCalls tracks the calls of a turn whose calls go to sink; since is when the message reached the CLI, nil when the
// CLI began the turn by itself.
func NewCalls(sink any, since *time.Time) *Calls {
	return &Calls{sink: sink, since: since}
}

// NewQuietCalls is NewCalls for a CLI that may make calls it never reports one by one (Grok gives a prompt's call count
// only): a call is reported once its end came, not at its first output, so one the CLI never ends leaves nothing behind.
func NewQuietCalls(sink any, since *time.Time) *Calls {
	return &Calls{sink: sink, since: since, quiet: true}
}

// Since moves the start of the next call to at, when the CLI says when it begins one (Pi's turn_start).
func (c *Calls) Since(at time.Time) {
	if c == nil {
		return
	}
	c.mu.Lock()
	if c.cur == nil {
		c.since = &at
	}
	c.mu.Unlock()
}

// Open makes sure a call is open: the CLI said a call began (Claude Code's message_start), before any output.
func (c *Calls) Open() {
	if c == nil {
		return
	}
	c.mu.Lock()
	c.open()
	c.mu.Unlock()
}

func (c *Calls) open() *Call {
	if c.cur == nil {
		c.cur = &Call{Key: callKeys.Add(1), StartedAt: c.since}
	}
	return c.cur
}

// Set merges counts the CLI gave of the open call (opening one if none is), without reporting it.
func (c *Calls) Set(n CallCounts) {
	if c == nil {
		return
	}
	c.mu.Lock()
	merge(c.open(), n)
	c.mu.Unlock()
}

// Output notes output of the open call (text, thinking or a tool call), opening one if none is; the first output
// stamps the call's first token and reports it.
func (c *Calls) Output(at time.Time) {
	if c == nil {
		return
	}
	c.mu.Lock()
	call := c.open()
	if call.FirstTokenAt != nil {
		c.mu.Unlock()
		return
	}
	call.FirstTokenAt = &at
	snap, quiet := *call, c.quiet
	c.mu.Unlock()
	if !quiet {
		ModelCall(c.sink, snap)
	}
}

// End ends the open call at at with the counts given (opening one if none is) and reports it.
func (c *Calls) End(at time.Time, n CallCounts) {
	if c == nil {
		return
	}
	c.mu.Lock()
	call := c.open()
	merge(call, n)
	call.EndedAt = &at
	c.cur, c.last, c.since = nil, call, &at
	c.ended++
	snap := *call
	c.mu.Unlock()
	ModelCall(c.sink, snap)
}

// Amend merges counts that came after the last call ended into it and reports it again; false when no call ended.
func (c *Calls) Amend(n CallCounts) bool {
	if c == nil {
		return false
	}
	c.mu.Lock()
	call := c.last
	if call == nil {
		c.mu.Unlock()
		return false
	}
	merge(call, n)
	snap := *call
	c.mu.Unlock()
	ModelCall(c.sink, snap)
	return true
}

// Ended reports how many calls of the turn have ended and whether one is open.
func (c *Calls) Ended() (ended int, open bool) {
	if c == nil {
		return 0, false
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.ended, c.cur != nil
}

// ToolEnded notes a tool result coming back at at: with no call open, the next call starts no earlier.
func (c *Calls) ToolEnded(at time.Time) {
	if c == nil {
		return
	}
	c.mu.Lock()
	if c.cur == nil {
		c.since = &at
	}
	c.mu.Unlock()
}

func merge(call *Call, n CallCounts) {
	for _, f := range []struct {
		to   **int64
		from *int64
	}{{&call.Input, n.Input}, {&call.CacheRead, n.CacheRead},
		{&call.CacheWrite, n.CacheWrite}, {&call.Output, n.Output}, {&call.Window, n.Window}} {
		if f.from != nil {
			v := *f.from
			*f.to = &v
		}
	}
	switch {
	case n.Context != nil:
		v := *n.Context
		call.Context = &v
	case call.Input != nil && call.CacheRead != nil && call.CacheWrite != nil:
		v := *call.Input + *call.CacheRead + *call.CacheWrite
		call.Context = &v
	}
}
