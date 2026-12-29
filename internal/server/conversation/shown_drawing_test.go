package conversation_test

import (
	"context"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"

	"loop-now/internal/server/apitypes"
	"loop-now/internal/server/conversation"
)

// drawingNote stands for the drawings: it knows every drawing but gone.
func drawingNote(gone uuid.UUID) func(context.Context, uuid.UUID, uuid.UUID) string {
	return func(_ context.Context, _, drawing uuid.UUID) string {
		if drawing == gone {
			return ""
		}
		return "open: " + drawing.String()
	}
}

func (e *env) sendWith(text, whenBusy string, drawing *uuid.UUID) apitypes.Message {
	e.t.Helper()
	m, err := e.svc.SendMessage(context.Background(), e.agent, conversation.Outgoing{Text: text, WhenBusy: whenBusy, ShownDrawing: drawing})
	if err != nil {
		e.t.Fatalf("sending %q failed: %v", text, err)
	}
	return m
}

// The Agent is told which drawing is open beside the conversation with the first message that has it, and again only when
// it is another one than with the last message; a message without one, or with one that is gone, says nothing. The person's
// message stays as it was written.
func TestTheAgentIsToldWhichDrawingIsOpen(t *testing.T) {
	e := newEnv(t)
	a, b, gone := uuid.New(), uuid.New(), uuid.New()
	e.svc.DrawingNote = drawingNote(gone)
	for _, c := range []struct {
		text    string
		drawing *uuid.UUID
		want    string
	}{
		{"one", nil, "one"},
		{"two", &a, "open: " + a.String() + "\ntwo"},
		{"three", &a, "three"},
		{"four", &b, "open: " + b.String() + "\nfour"},
		{"five", nil, "five"},
		{"six", &b, "open: " + b.String() + "\nsix"},
		{"seven", &gone, "seven"},
	} {
		e.sendWith(c.text, "", c.drawing)
		e.waitStarted(c.want)
		e.waitIdle()
	}
	if h := e.history(); h[2].Text != "two" {
		t.Fatalf("the person's message: %q", h[2].Text)
	}
}

// A message that waits in the queue keeps the drawing that was open when it was sent.
func TestAQueuedMessageKeepsItsDrawing(t *testing.T) {
	e := newEnv(t)
	e.svc.DrawingNote = drawingNote(uuid.Nil)
	a, b := uuid.New(), uuid.New()
	e.sendWith("block slow one", "", &a)
	e.waitStarted("open: " + a.String() + "\nblock slow one")
	e.sendWith("two", "queue", &b)
	e.ex.signal(e.agent, "release")
	e.waitStarted("open: " + b.String() + "\ntwo")
	e.waitIdle()
}

// A command goes to the CLI as it was typed, so the next message still says which drawing is open.
func TestACommandDoesNotTellTheDrawing(t *testing.T) {
	e := newEnv(t)
	e.svc.DrawingNote = drawingNote(uuid.Nil)
	e.switchModel("claude-code", "sonnet")
	e.ex.list(e.agent, "claude-code", claudeList()...)
	a := uuid.New()
	e.sendWith("/review src/a.go", "", &a)
	e.waitStarted("/review src/a.go")
	e.waitIdle()
	e.sendWith("two", "", &a)
	e.waitStarted("open: " + a.String() + "\ntwo")
	e.waitIdle()
}

// A new conversation has not been told anything.
func TestANewConversationIsToldAgain(t *testing.T) {
	e := newEnv(t)
	e.svc.DrawingNote = drawingNote(uuid.Nil)
	a := uuid.New()
	e.sendWith("one", "", &a)
	e.waitStarted("open: " + a.String() + "\none")
	e.waitIdle()
	if _, err := e.st.ResetSession(context.Background(), e.agent); err != nil {
		t.Fatal(err)
	}
	e.sendWith("two", "", &a)
	e.waitStarted("open: " + a.String() + "\ntwo")
	e.waitIdle()
}

// Another CLI that goes on with the conversation reads what was said, which does not name the drawing: it is told.
func TestAnotherCLIIsToldTheDrawing(t *testing.T) {
	e := newEnv(t)
	e.ex.sessions = e.st
	e.svc.DrawingNote = drawingNote(uuid.Nil)
	a := uuid.New()
	e.sendWith("one", "", &a)
	e.waitStarted("open: " + a.String() + "\none")
	e.waitIdle()
	e.switchModel("claude-code", "sonnet")
	e.sendWith("two", "", &a)
	select {
	case got := <-e.ex.started:
		if _, after, ok := strings.Cut(got, "</conversation-handoff>"); !ok || strings.TrimLeft(after, "\n") != "open: "+a.String()+"\ntwo" {
			t.Fatalf("the first prompt of the other CLI: %q", got)
		}
	case <-time.After(5 * time.Second):
		t.Fatal("the message did not start")
	}
	e.waitIdle()
	e.sendWith("three", "", &a)
	e.waitStarted("three")
	e.waitIdle()
}
