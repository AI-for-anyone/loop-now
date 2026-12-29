package conversation

import (
	"context"

	"github.com/google/uuid"
)

// drawingNote says which drawing is open beside the conversation: the line for a message, with its line end ("" when none
// is), and whether the Agent knows already.
type drawingNote struct {
	line  string
	known bool
}

// news is the line for an Agent that goes on with its conversation: "" when it knows.
func (n drawingNote) news() string {
	if n.known {
		return ""
	}
	return n.line
}

// shownDrawing returns the note for a message, and what to call when the Agent has got it.
func (s *Service) shownDrawing(ctx context.Context, agentID, message uuid.UUID) (drawingNote, func()) {
	nothing := func() {}
	if s.DrawingNote == nil {
		return drawingNote{}, nothing
	}
	shown, before, err := s.st.MessageDrawing(ctx, message)
	if err != nil {
		s.log.Warn("could not read which drawing was shown; the message goes without it", "agentId", agentID, "messageId", message, "err", err)
		return drawingNote{}, nothing
	}
	var note drawingNote
	if shown != nil {
		if line := s.DrawingNote(ctx, agentID, *shown); line != "" {
			note = drawingNote{line: line + "\n", known: before != nil && *before == *shown}
		}
	}
	if shown == nil && before == nil {
		return note, nothing // nothing to remember either
	}
	return note, func() {
		if err := s.st.SawMessageDrawing(context.WithoutCancel(ctx), message); err != nil {
			s.log.Warn("could not note that the Agent knows the shown drawing; it is told again", "agentId", agentID, "messageId", message, "err", err)
		}
	}
}
