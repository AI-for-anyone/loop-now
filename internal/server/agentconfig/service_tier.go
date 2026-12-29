package agentconfig

import (
	"loop-now/internal/server/agentruntime"
	"loop-now/internal/server/apperr"
)

// piCodexProvider is Pi's own Codex provider; the Codex CLI is another one (agentruntime.CodexProvider).
const piCodexProvider = "openai-codex"

// ResolveServiceTier returns the service tier a round runs at. On Pi's Codex provider none chosen is an explicit
// Standard. On a runtime with speeds of its own (the Codex CLI) none chosen stays nil: the round runs at the speed of the
// person's own settings, also in a task, whose snapshot keeps the nil. Other providers, and task snapshots from before
// there were tiers, have none.
func ResolveServiceTier(provider string, selected *string) (*string, error) {
	if selected != nil {
		if provider != piCodexProvider && !agentruntime.ForProvider(provider).Capabilities.ServiceTiers {
			return nil, apperr.Invalid("serviceTier", "Only Codex (codex-cli, or openai-codex in Pi) has a service tier.")
		}
		switch *selected {
		case "default", "priority", "ultrafast":
		default:
			return nil, apperr.Invalid("serviceTier", "Must be default, priority, ultrafast or null.")
		}
	}
	if provider != piCodexProvider {
		return selected, nil
	}
	value := "default"
	if selected != nil {
		value = *selected
	}
	return &value, nil
}

// checkServiceTier checks the service tier chosen for a model: its provider must have tiers and, on a runtime whose CLI
// lists each model's speeds, the model must have this one.
func (s *Service) checkServiceTier(provider, modelID string, tier *string) error {
	if _, err := ResolveServiceTier(provider, tier); err != nil || tier == nil {
		return err
	}
	if !agentruntime.ForProvider(provider).Capabilities.ServiceTiers {
		return nil
	}
	if err := s.Models.Snapshot().CheckServiceTier(provider, modelID, *tier); err != nil {
		return apperr.Invalid("serviceTier", err.Error())
	}
	return nil
}
