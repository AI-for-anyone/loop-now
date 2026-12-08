package agentconfig

import (
	"context"

	"loop-now/internal/server/apperr"
)

// The checks an Agent's manage request is put through before the person is asked about it, so they are not asked about
// something that would fail anyway. The same checks run again when the change is made.

// CheckNewAgent checks a new Agent's name, model, and folder and permission mode against its runtime.
func (s *Service) CheckNewAgent(name, provider, modelID string, workingDirectory *string, mode string) error {
	if err := collect(s.validateName(name), s.validateModel(provider, modelID)); err != nil {
		return err
	}
	return validateSettings(provider, workingDirectory, mode)
}

// CheckAgentChange checks the changed fields of an Agent and the settings it ends up with.
func (s *Service) CheckAgentChange(name, provider, modelID *string, finalProvider string, workingDirectory *string, mode string) error {
	var errs []*apperr.FieldError
	if name != nil {
		errs = append(errs, s.validateName(*name))
	}
	if provider != nil && modelID != nil {
		errs = append(errs, s.validateModel(*provider, *modelID))
	}
	if err := collect(errs...); err != nil {
		return err
	}
	if mode != "" && !validMode(mode) {
		return apperr.Invalid("permissionMode", "Must be supervised, accept_edits, auto or full.")
	}
	return validateSettings(finalProvider, workingDirectory, mode)
}

// CheckProjectName checks a project name.
func CheckProjectName(name string) error { return validateProjectName(name) }

// ModeFor is the permission mode a new Agent of provider gets: asked, or the default where the runtime offers it.
func (s *Service) ModeFor(ctx context.Context, provider string, asked *string) (string, error) {
	return s.modeFor(ctx, provider, asked)
}
