package tasks

import (
	"context"
	"strings"
	"testing"

	"github.com/google/uuid"

	"loop-now/internal/server/auth"
	"loop-now/internal/server/executor"
	"loop-now/internal/server/prompts"
	"loop-now/internal/server/taskmodel"
	"loop-now/internal/server/taskruntime"
)

// A step's Agent is told which drawing is open beside its conversation in the turn that carries the message sent with it,
// and again only when it is another one than with the last message; of several messages in one turn the newest counts.
func TestAStepIsToldWhichDrawingIsOpen(t *testing.T) {
	s, id, p := fixture(t, false)
	ctx := context.Background()
	scope, e := taskruntime.TaskScope(p.ID, id)
	if e != nil {
		t.Fatal(e)
	}
	snap, e := taskruntime.Capture(scope, uuid.New(), taskruntime.CaptureInput{Configuration: taskruntime.Configuration{AgentID: p.ID, ConfigVersion: 1,
		Provider: "openai", ModelID: "fixture", Prompts: &prompts.Layers{Format: prompts.FormatV1, AgentVersion: 1}, Skills: []taskruntime.Skill{}, CLIs: []string{}},
		Credentials: taskruntime.Credentials{CLI: map[string]taskruntime.CredentialPayload{}}})
	if e != nil {
		t.Fatal(e)
	}
	encoded, e := snap.Encode()
	if e != nil {
		t.Fatal(e)
	}
	if _, e = s.Store.Pool.Exec(ctx, `UPDATE task_instances SET snapshot=$2 WHERE id=$1`, p.RuntimeID, encoded); e != nil {
		t.Fatal(e)
	}
	rec := current(t, s, id)
	node := rec.Current().ID
	var told []string
	s.Executor = &controlledExecutor{execute: func(_ context.Context, r executor.Request, sink executor.Sink) (executor.Result, error) {
		sink.Running(1, executor.Selection{})
		_, note, _ := strings.Cut(r.Message, "\nopen: ")
		told = append(told, note)
		return executor.Result{Outcome: "completed", Text: "Seen."}, nil
	}}
	s.DrawingNote = func(_ context.Context, agent, drawing uuid.UUID) string {
		if agent != p.ID {
			t.Errorf("asked for Agent %s, want the step's %s", agent, p.ID)
		}
		return "open: " + drawing.String()
	}
	send := func(drawing *uuid.UUID) {
		t.Helper()
		if _, e := s.SendNodeInboxMessage(ctx, auth.Console(), id, node, taskmodel.TaskNodeMessageInput{ActionID: uuid.New(), ExpectedAgentID: p.ID,
			ExpectedRuntimeID: p.RuntimeID, Text: "What did I write on it?", ShownDrawingID: drawing}, 65536); e != nil {
			t.Fatal(e)
		}
	}
	a, b := uuid.New(), uuid.New()
	for i, c := range []struct {
		drawings []*uuid.UUID
		want     string
	}{
		{[]*uuid.UUID{&a}, a.String()},
		{[]*uuid.UUID{&a}, ""},
		{[]*uuid.UUID{&a, &b}, b.String()},
		{[]*uuid.UUID{nil}, ""},
		{[]*uuid.UUID{&b}, b.String()},
	} {
		for _, d := range c.drawings {
			send(d)
		}
		turn, ok, e := s.Store.ClaimTaskTurn(ctx, id, p.RuntimeID)
		if e != nil || !ok {
			t.Fatalf("turn %d: %v %v", i+1, ok, e)
		}
		if _, e = s.executeTurn(ctx, turn, &turnSink{service: s, ctx: ctx, turn: turn}); e != nil {
			t.Fatal(e)
		}
		if _, e = s.Store.Pool.Exec(ctx, `UPDATE task_turns SET status='completed',ended_at=clock_timestamp() WHERE id=$1`, turn.ID); e != nil {
			t.Fatal(e)
		}
		if len(told) != i+1 || told[i] != c.want {
			t.Fatalf("turn %d: told %q, want %q", i+1, told, c.want)
		}
	}
	if shown, e := s.Store.ShownDrawing(ctx, p.ID, p.RuntimeID); e != nil || shown == nil || *shown != b {
		t.Fatalf("shown now: %v %v", shown, e)
	}
}
