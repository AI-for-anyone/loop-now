package runturn

import (
	"testing"
	"time"
)

type callSink struct {
	nopSinkForTest
	got []Call
}

type nopSinkForTest struct{}

func (nopSinkForTest) TextDelta(string)               {}
func (nopSinkForTest) ToolStarted(string, string)     {}
func (nopSinkForTest) ToolEnded(string, string, bool) {}
func (s *callSink) ModelCall(c Call)                  { s.got = append(s.got, c) }
func at(base time.Time, ms int) time.Time             { return base.Add(time.Duration(ms) * time.Millisecond) }
func n(v int64) *int64                                { return &v }
func eqTime(a *time.Time, b time.Time) bool           { return a != nil && a.Equal(b) }
func eqCount(a *int64, b int64) bool                  { return a != nil && *a == b }

// The first call starts when the message reached the CLI; a later one starts at the last tool result after the
// previous call ended; each call is reported at its first output and at its end, under one key.
func TestCallsTimesAndReports(t *testing.T) {
	base := time.Date(2026, 12, 8, 10, 0, 0, 0, time.UTC)
	sink := &callSink{}
	c := NewCalls(sink, &base)
	c.Open()
	c.Set(CallCounts{Input: n(100), CacheRead: n(900), CacheWrite: n(0)})
	c.Output(at(base, 1500))
	c.Output(at(base, 1600)) // later output changes nothing
	c.End(at(base, 3500), CallCounts{Output: n(300)})
	c.ToolEnded(at(base, 4000))
	c.ToolEnded(at(base, 4200)) // the last tool result is the next call's start
	c.Output(at(base, 5200))
	c.End(at(base, 6200), CallCounts{Input: n(50), CacheRead: n(1300), CacheWrite: n(20), Output: n(40), Window: n(200000)})

	if len(sink.got) != 4 {
		t.Fatalf("reports = %d, want 4 (first output and end of each call): %+v", len(sink.got), sink.got)
	}
	first, firstEnd, second := sink.got[0], sink.got[1], sink.got[3]
	if first.Key != firstEnd.Key || first.Key == second.Key {
		t.Fatalf("keys: %d %d %d", first.Key, firstEnd.Key, second.Key)
	}
	if !eqTime(first.StartedAt, base) || !eqTime(first.FirstTokenAt, at(base, 1500)) || first.EndedAt != nil {
		t.Fatalf("first report: %+v", first)
	}
	if !eqCount(first.Context, 1000) || first.Output != nil {
		t.Fatalf("first report counts: context %v output %v", first.Context, first.Output)
	}
	if !eqTime(firstEnd.EndedAt, at(base, 3500)) || !eqCount(firstEnd.Output, 300) || !eqCount(firstEnd.Input, 100) {
		t.Fatalf("first end: %+v", firstEnd)
	}
	if !eqTime(second.StartedAt, at(base, 4200)) || !eqTime(second.FirstTokenAt, at(base, 5200)) || !eqTime(second.EndedAt, at(base, 6200)) {
		t.Fatalf("second call times: %+v", second)
	}
	if !eqCount(second.Context, 1370) || !eqCount(second.Window, 200000) {
		t.Fatalf("second call counts: context %v window %v", second.Context, second.Window)
	}
}

// A call with no tool after the previous one starts at its end; a tool that ends while a call is still giving output
// does not move that call's start; a turn the CLI began by itself has no start for its first call.
func TestCallsStartWithoutTools(t *testing.T) {
	base := time.Date(2026, 12, 8, 10, 0, 0, 0, time.UTC)
	sink := &callSink{}
	c := NewCalls(sink, nil)
	c.Output(at(base, 100))
	c.ToolEnded(at(base, 150))
	c.End(at(base, 200), CallCounts{})
	c.Output(at(base, 900))
	c.End(at(base, 1000), CallCounts{})
	if got := sink.got[1]; got.StartedAt != nil {
		t.Fatalf("self turn's first call start = %v, want none", got.StartedAt)
	}
	if got := sink.got[3]; !eqTime(got.StartedAt, at(base, 200)) {
		t.Fatalf("second call start = %v, want the first one's end", got.StartedAt)
	}
}

// Context is given only when every part is known, or when the CLI states it; an end with no open call opens one.
func TestCallsContextAndEndWithoutOutput(t *testing.T) {
	base := time.Date(2026, 12, 8, 10, 0, 0, 0, time.UTC)
	sink := &callSink{}
	c := NewCalls(sink, &base)
	c.End(at(base, 500), CallCounts{Input: n(10), CacheRead: n(5)})
	if len(sink.got) != 1 {
		t.Fatalf("reports = %d, want 1", len(sink.got))
	}
	got := sink.got[0]
	if got.Context != nil || got.FirstTokenAt != nil || !eqTime(got.StartedAt, base) || !eqTime(got.EndedAt, at(base, 500)) {
		t.Fatalf("call: %+v", got)
	}
	c.End(at(base, 900), CallCounts{Context: n(4242), Window: n(1000000)})
	if got := sink.got[1]; !eqCount(got.Context, 4242) || got.Input != nil {
		t.Fatalf("stated context: %+v", got)
	}
}

// Amend changes the last ended call (counts that come after its end) and reports it again under the same key.
func TestCallsAmendLast(t *testing.T) {
	base := time.Date(2026, 12, 8, 10, 0, 0, 0, time.UTC)
	sink := &callSink{}
	c := NewCalls(sink, &base)
	c.Output(at(base, 100))
	c.End(at(base, 200), CallCounts{Context: n(500)})
	if !c.Amend(CallCounts{Output: n(7)}) {
		t.Fatal("Amend found no call")
	}
	last := sink.got[len(sink.got)-1]
	if last.Key != sink.got[0].Key || !eqCount(last.Output, 7) || !eqCount(last.Context, 500) {
		t.Fatalf("amended: %+v", last)
	}
	if NewCalls(sink, nil).Amend(CallCounts{}) {
		t.Fatal("Amend with no call reported one")
	}
}

// A sink that keeps no calls is fine; a nil Calls does nothing.
func TestCallsWithoutCallSink(t *testing.T) {
	c := NewCalls(nopSinkForTest{}, nil)
	c.Output(time.Now())
	c.End(time.Now(), CallCounts{})
	var none *Calls
	none.Open()
	none.Output(time.Now())
	none.ToolEnded(time.Now())
	none.End(time.Now(), CallCounts{})
}

// A quiet clock reports a call only at its end: a call the CLI never ends leaves nothing.
func TestQuietCallsReportOnlyEnded(t *testing.T) {
	base := time.Date(2026, 12, 8, 10, 0, 0, 0, time.UTC)
	sink := &callSink{}
	c := NewQuietCalls(sink, &base)
	c.Output(at(base, 100))
	if len(sink.got) != 0 {
		t.Fatalf("reported before its end: %+v", sink.got)
	}
	c.End(at(base, 300), CallCounts{Context: n(10)})
	c.Output(at(base, 400)) // a call that never ends
	if len(sink.got) != 1 || !eqTime(sink.got[0].FirstTokenAt, at(base, 100)) || !eqTime(sink.got[0].EndedAt, at(base, 300)) {
		t.Fatalf("reports: %+v", sink.got)
	}
	if ended, open := c.Ended(); ended != 1 || !open {
		t.Fatalf("ended %d open %v", ended, open)
	}
}
