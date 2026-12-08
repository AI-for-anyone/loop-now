// Package runturntest helps test runtime clients.
package runturntest

import (
	"fmt"
	"strings"
	"sync"
	"testing"
	"time"

	"loop-now/internal/server/executor/local/runturn"
)

// LineClock is a runturn.Clock for tests: each line a client reads, and each moment of its own, comes one second after
// the one before, and the clock remembers what came when. A test checks a recorded time against the line it should
// come from (Line) or the message being handed over (Own), so nothing depends on how fast the machine runs.
type LineClock struct {
	mu   sync.Mutex
	seen []seen
}

type seen struct {
	line string
	own  bool
}

var start = time.Date(2026, time.January, 1, 0, 0, 0, 0, time.UTC)

func tick(i int) time.Time { return start.Add(time.Duration(i+1) * time.Second) }

// Clock is the clock to give the client.
func (c *LineClock) Clock() runturn.Clock { return c.at }

func (c *LineClock) at(line []byte) time.Time {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.seen = append(c.seen, seen{line: string(line), own: line == nil})
	return tick(len(c.seen) - 1)
}

// Own is the time of the client's n-th moment of its own (from 1); the zero time when it had fewer.
func (c *LineClock) Own(n int) time.Time {
	c.mu.Lock()
	defer c.mu.Unlock()
	for i, s := range c.seen {
		if s.own {
			if n--; n == 0 {
				return tick(i)
			}
		}
	}
	return time.Time{}
}

// Line is the time of the first line read after after that holds every one of parts; the zero time when none did.
func (c *LineClock) Line(after time.Time, parts ...string) time.Time {
	c.mu.Lock()
	defer c.mu.Unlock()
next:
	for i, s := range c.seen {
		if s.own || !tick(i).After(after) {
			continue
		}
		for _, p := range parts {
			if !strings.Contains(s.line, p) {
				continue next
			}
		}
		return tick(i)
	}
	return time.Time{}
}

// What tells what came at at: the line read then, or the client's own moment.
func (c *LineClock) What(at *time.Time) string {
	if at == nil {
		return "none"
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	for i, s := range c.seen {
		if !tick(i).Equal(*at) {
			continue
		}
		if s.own {
			return fmt.Sprintf("%s (own moment)", at.Format(time.TimeOnly))
		}
		line := s.line
		if len(line) > 300 {
			line = line[:300] + "..."
		}
		return fmt.Sprintf("%s (line %s)", at.Format(time.TimeOnly), line)
	}
	return at.String() + " (not from this clock)"
}

// Expect fails t when got is not want, a time this clock gave; what names the time in the message.
func (c *LineClock) Expect(t testing.TB, what string, got *time.Time, want time.Time) {
	t.Helper()
	if want.IsZero() {
		t.Errorf("%s: the line it should come from was not read", what)
		return
	}
	if got == nil || !got.Equal(want) {
		t.Errorf("%s at %s, want %s", what, c.What(got), c.What(&want))
	}
}
