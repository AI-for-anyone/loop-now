package tasks

import (
	"context"

	"github.com/google/uuid"

	"loop-now/internal/server/store"
)

// shownDrawing is the line that tells a step's Agent which drawing the person has open beside its conversation, when it
// was not told so with the last message ("" else), and what to call when the Agent has got the turn.
func (s *Service) shownDrawing(ctx context.Context, turn store.TaskTurn, agentID uuid.UUID) (string, func()) {
	nothing := func() {}
	if s.DrawingNote == nil {
		return "", nothing
	}
	shown, before, err := s.Store.TurnDrawing(ctx, turn)
	if err != nil {
		if s.Log != nil {
			s.Log.Warn("could not read which drawing was shown; the turn goes without it", "runtimeId", turn.RuntimeID, "runId", turn.ID, "error", err)
		}
		return "", nothing
	}
	if shown == nil && before == nil {
		return "", nothing
	}
	note := ""
	if shown != nil && (before == nil || *before != *shown) {
		note = s.DrawingNote(ctx, agentID, *shown)
	}
	return note, func() {
		if err := s.Store.SawTurnDrawing(context.WithoutCancel(ctx), turn.ID); err != nil && s.Log != nil {
			s.Log.Warn("could not note that the Agent knows the shown drawing; it is told again", "runtimeId", turn.RuntimeID, "runId", turn.ID, "error", err)
		}
	}
}
