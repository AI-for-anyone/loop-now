package codexapp

import (
	"testing"

	"loop-now/internal/server/executor/local/runturn"
)

type compactionCounter struct {
	count int
}

func (*compactionCounter) Usage(Usage, bool)              {}
func (*compactionCounter) RateLimit(map[string]any, bool) {}
func (o *compactionCounter) Compaction(runturn.Compaction, bool) {
	o.count++
}

func TestCompactionFromAnotherThreadIsIgnored(t *testing.T) {
	s := newScriptedCodex(t)
	observer := &compactionCounter{}
	s.c.SetObserver(observer)
	s.on = func(method string, id int64, _ map[string]any) {
		if method != "turn/start" {
			t.Fatalf("unexpected request %s", method)
		}
		s.reply(id, map[string]any{"turn": map[string]any{"id": "t1"}})
		s.turnStarted("t1")
		s.send(map[string]any{"method": "item/completed", "params": map[string]any{
			"threadId": "other-thread", "turnId": "other-turn",
			"item": map[string]any{"type": "contextCompaction", "id": "c1"},
		}})
		s.turnCompleted("t1", "completed")
	}
	if r, err := s.c.Turn(t.Context(), "hello", TurnOptions{ThreadID: "th"}, nil); err != nil || r.Outcome != runturn.OutcomeCompleted {
		t.Fatalf("turn: %+v, %v", r, err)
	}
	if observer.count != 0 {
		t.Fatalf("reported %d compactions from another thread, want 0", observer.count)
	}
}
