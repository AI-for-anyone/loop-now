// Package drawingactions runs the tools Agents draw with (internal/drawingtools) for the instance that calls them, on the
// drawings of its Agent's project (internal/server/drawings).
//
// So far this is the interface only: a call is checked, and answered that nothing can be drawn yet.
package drawingactions

import (
	"context"
	"encoding/json"
	"errors"

	"github.com/google/uuid"

	"loop-now/internal/drawingtools"
	"loop-now/internal/server/apitypes"
	"loop-now/internal/server/apperr"
	"loop-now/internal/server/store"
)

// Who is the identity of a call: the instance (the Agent itself for its chat, the task instance for a task step) and
// the Agent it runs.
type Who struct {
	Instance uuid.UUID
	Agent    uuid.UUID
	// ToolCallID is the CLI's id of this call when it gave one; what the call did is kept with it in the run record.
	ToolCallID string
}

// Service runs the tools.
type Service struct {
	Store *store.Store
}

// Run runs one tool. What goes wrong with a drawing is a result with IsError, for the Agent to read; an error is
// returned only for a tool or an input the list of tools does not have, and for an Agent that has no project.
func (s *Service) Run(ctx context.Context, who Who, tool string, input json.RawMessage) (apitypes.DrawingActionResult, error) {
	agent, err := s.Store.GetAgent(ctx, who.Agent)
	if err != nil {
		return apitypes.DrawingActionResult{}, err
	}
	if agent.ProjectID == nil {
		return apitypes.DrawingActionResult{}, apperr.Forbidden("Drawings belong to projects, and an Agent of the platform has no project.")
	}
	if _, _, err := drawingtools.Parse(tool, input); err != nil {
		var wrong *drawingtools.InputError
		if errors.As(err, &wrong) {
			return apitypes.DrawingActionResult{}, apperr.Invalid("input", wrong.Msg)
		}
		return apitypes.DrawingActionResult{}, err
	}
	return failed("Loop Now's drawing tools cannot draw yet."), nil
}

// failed is the result of a call that did not do what was asked.
func failed(why string) apitypes.DrawingActionResult {
	return apitypes.DrawingActionResult{IsError: true, Content: []apitypes.DrawingActionContent{{Type: "text", Text: why}}}
}
