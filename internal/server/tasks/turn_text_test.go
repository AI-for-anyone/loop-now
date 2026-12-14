package tasks

import (
	"context"
	"encoding/json"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"

	"loop-now/internal/server/coord"
	"loop-now/internal/server/executor"
	"loop-now/internal/server/store"
	"loop-now/internal/server/taskmodel"
)

// A long streamed reply is written a few times, not once per chunk: the task document (its version) does not change
// per chunk, the task's events keep at most one row holding the reply's text so far while it streams, the console's
// message read shows the text streamed so far, and the end writes the whole reply.
func TestStreamedTurnTextIsWrittenInFewRows(t *testing.T) {
	s, id, p := fixture(t, false)
	ctx := context.Background()
	s.Options.TextWriteInterval = 20 * time.Millisecond
	if e := s.blockTask(ctx, id, uuid.Nil, taskmodel.ReasonRunFailed, "needs a retry"); e != nil {
		t.Fatal(e)
	}
	before := current(t, s, id)
	if e := s.DeliverInbox(ctx, store.NewInboxMessage{ID: uuid.New(), From: store.ConsoleParty, To: store.Party{Kind: "agent", ID: p.ID, RuntimeID: p.RuntimeID}, Text: "Explain where things stand", WhenBusy: "queue"}); e != nil {
		t.Fatal(e)
	}
	textEvents := func(turn uuid.UUID) (rows int, last string) {
		t.Helper()
		r, e := s.Store.Pool.Query(ctx, `SELECT data FROM task_events WHERE task_id=$1 AND type='message.created' ORDER BY id`, id)
		if e != nil {
			t.Fatal(e)
		}
		defer r.Close()
		for r.Next() {
			var raw []byte
			if e := r.Scan(&raw); e != nil {
				t.Fatal(e)
			}
			var m taskmodel.Message
			if e := json.Unmarshal(raw, &m); e != nil {
				t.Fatal(e)
			}
			if m.RunID == turn && m.Role == "assistant" && m.Text != "" {
				rows++
				last = m.Text
			}
		}
		return rows, last
	}
	const chunks = 400
	var full strings.Builder
	var midRows int
	var midText, midRead string
	s.Executor = &controlledExecutor{execute: func(ctx context.Context, r executor.Request, sink executor.Sink) (executor.Result, error) {
		sink.Running(1, executor.Selection{})
		for i := range chunks {
			chunk := "word" + strings.Repeat("x", i%7) + " "
			full.WriteString(chunk)
			sink.TextDelta(chunk)
			time.Sleep(200 * time.Microsecond)
			if i == chunks/2 {
				time.Sleep(100 * time.Millisecond)
				turn := r.RunID
				midRows, midText = textEvents(turn)
				page, e := s.Store.TaskNodeMessages(ctx, id, before.Current().ID, "", 20)
				if e != nil {
					return executor.Result{}, e
				}
				for _, m := range page.Messages {
					if m.Role == "assistant" {
						midRead = m.Text
					}
				}
			}
		}
		return executor.Result{Outcome: "completed", Text: full.String()}, nil
	}}
	if e := s.driveInbox(ctx, p.RuntimeID); e != nil {
		t.Fatal(e)
	}
	after := current(t, s, id)
	if grew := after.View.Task.Version - before.View.Task.Version; grew > 10 {
		t.Fatalf("the task document was rewritten %d times for one reply of %d chunks", grew, chunks)
	}
	if midRows != 1 || midText == "" || !strings.HasPrefix(full.String(), midText) {
		t.Fatalf("while streaming: %d text events, last %q", midRows, midText)
	}
	if midRead == "" || !strings.HasPrefix(full.String(), midRead) {
		t.Fatalf("while streaming the message read shows %q", midRead)
	}
	messages, e := s.Store.TaskNodeMessages(ctx, id, before.Current().ID, "", 20)
	if e != nil || len(messages.Messages) != 2 || messages.Messages[1].Text != full.String() || messages.Messages[1].Status != "completed" {
		t.Fatalf("final messages %v %+v", e, messages)
	}
	turn := messages.Messages[1].RunID
	rows, last := textEvents(turn)
	if rows != 1 || last != full.String() {
		t.Fatalf("after the reply: %d text events, last %q", rows, last)
	}
}

// A reply that keeps streaming text marks its task as changed now and then (TaskTouchInterval), not once per chunk: the
// task list sorts by the time of the last change and shows it.
func TestStreamingTurnTouchesItsTaskNowAndThen(t *testing.T) {
	s, id, p := fixture(t, false)
	ctx := context.Background()
	s.Options.TextWriteInterval = 10 * time.Millisecond
	s.Options.TaskTouchInterval = 100 * time.Millisecond
	if e := s.blockTask(ctx, id, uuid.Nil, taskmodel.ReasonRunFailed, "needs a retry"); e != nil {
		t.Fatal(e)
	}
	if e := s.DeliverInbox(ctx, store.NewInboxMessage{ID: uuid.New(), From: store.ConsoleParty, To: store.Party{Kind: "agent", ID: p.ID, RuntimeID: p.RuntimeID}, Text: "Explain where things stand", WhenBusy: "queue"}); e != nil {
		t.Fatal(e)
	}
	var running, streamed taskmodel.Record
	s.Executor = &controlledExecutor{execute: func(ctx context.Context, r executor.Request, sink executor.Sink) (executor.Result, error) {
		sink.Running(1, executor.Selection{})
		running = current(t, s, id)
		for range 100 {
			sink.TextDelta("more ")
			time.Sleep(5 * time.Millisecond)
		}
		time.Sleep(50 * time.Millisecond)
		streamed = current(t, s, id)
		return executor.Result{Outcome: "completed", Text: strings.Repeat("more ", 100)}, nil
	}}
	if e := s.driveInbox(ctx, p.RuntimeID); e != nil {
		t.Fatal(e)
	}
	touches := streamed.View.Task.Version - running.View.Task.Version
	if touches < 2 || touches > 10 || !streamed.View.Task.UpdatedAt.After(running.View.Task.UpdatedAt) {
		t.Fatalf("half a second of streaming marked the task changed %d times (updated %v -> %v)", touches, running.View.Task.UpdatedAt, streamed.View.Task.UpdatedAt)
	}
}

// After a start the relay goes on from the newest task event: events kept from before are not read into memory again.
func TestEventRelayStartsFromTheNewestEvent(t *testing.T) {
	s, id, _ := fixture(t, false)
	ctx := context.Background()
	s.Coord = coord.New(coord.Options{StreamMaxLen: 100})
	before, err := s.Store.TaskEventPosition(ctx, nil, nil)
	if err != nil || before == 0 {
		t.Fatalf("the fixture should have events: %d %v", before, err)
	}
	s.mirrorEvents()
	if err := s.Store.AppendTaskEvent(ctx, id, "task.node.call.updated", map[string]any{"taskId": id}); err != nil {
		t.Fatal(err)
	}
	s.mirrorEvents()
	events, err := s.Coord.ReadEvents(ctx, coord.TaskStream(id.String()), "0-0", 1000, 0)
	if err != nil || len(events) != 1 {
		t.Fatalf("relayed %d events %v, want only the one written after the start", len(events), err)
	}
	var relayed StreamEvent
	if err := json.Unmarshal(events[0].Data, &relayed); err != nil || relayed.ID <= before {
		t.Fatalf("relayed %+v %v", relayed, err)
	}
}
