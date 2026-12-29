// Package modelcatalog is the model catalog: the models each runtime's CLI on this computer offers, with their
// thinking levels and image input, as the CLIs list them for their own logins (see Registry.SetLocalProviders).
package modelcatalog

import (
	"context"
	"fmt"
	"slices"
	"sort"

	"loop-now/internal/server/agentruntime"
)

// Model is one model in the catalog.
type Model struct {
	ThinkingLevels       []string `json:"thinkingLevels"`
	DefaultThinkingLevel string   `json:"defaultThinkingLevel"`
	ID                   string   `json:"id"`
	Name                 string   `json:"name"`
	Reasoning            bool     `json:"reasoning"`
	ContextWindow        int      `json:"contextWindow"`
	MaxTokens            int      `json:"maxTokens"`
	Input                []string `json:"input"`
	// ServiceTiers are the faster speeds the model has besides Standard (empty for a model with none);
	// DefaultServiceTier is the one a message runs at when the Agent has none chosen, set together with them.
	ServiceTiers       []ServiceTier `json:"serviceTiers,omitempty"`
	DefaultServiceTier string        `json:"defaultServiceTier,omitempty"`
	// FollowsLatest is set for a name that moves on to its family's newest version by itself (Claude Code's opus).
	FollowsLatest *FollowsLatest `json:"followsLatest,omitempty"`
}

// FollowsLatest says of a name which version it stands for now; Now is nil when the CLI does not say.
type FollowsLatest struct {
	Now *ModelVersion `json:"now"`
}

// ModelVersion is one version of a model, by its own id and name.
type ModelVersion struct {
	ID   string `json:"id"`
	Name string `json:"name"`
}

// StandardServiceTier is the speed every model has; the others are the ones its ServiceTiers list.
const StandardServiceTier = "default"

// ServiceTier is one of a model's faster speeds: its id (priority is Fast) and its CLI's own words for it, if any.
type ServiceTier struct {
	ID          string `json:"id"`
	Description string `json:"description,omitempty"`
}

// Provider is one provider in the catalog.
type Provider struct {
	ID string `json:"id"`
	// Name is the display name the provider gives itself; Pi's providers have none.
	Name   string  `json:"name,omitempty"`
	Models []Model `json:"models"`
}

// Catalog is an immutable model catalog.
type Catalog struct {
	Providers []Provider
	byID      map[string]*Provider
}

// Reader is the current read entry point of the model catalog; both Catalog and Registry implement it.
type Reader interface {
	Snapshot() *Catalog
	Provider(string) (*Provider, bool)
	HasModel(string, string) bool
	ResolveThinking(string, string, *string) (string, error)
	SupportsImages(string, string) bool
	// AwaitModel waits for a model that the catalog does not have while its runtime's first list is still to come, and
	// reports whether it waited (see Registry).
	AwaitModel(ctx context.Context, provider, modelID string) bool
}

// New builds a catalog from the given providers, sorted by id.
func New(providers []Provider) *Catalog {
	c := &Catalog{Providers: providers, byID: map[string]*Provider{}}
	sort.Slice(c.Providers, func(i, j int) bool { return c.Providers[i].ID < c.Providers[j].ID })
	for i := range c.Providers {
		p := &c.Providers[i]
		for j := range p.Models {
			if p.Models[j].ThinkingLevels == nil && !p.Models[j].Reasoning {
				p.Models[j].ThinkingLevels = []string{"off"}
				p.Models[j].DefaultThinkingLevel = "off"
			}
			if p.Models[j].Input == nil {
				p.Models[j].Input = []string{}
			}
		}
		c.byID[p.ID] = p
	}
	return c
}

func (c *Catalog) Snapshot() *Catalog { return c }

// NotListedError means the catalog has no model ModelID of Provider, or (Level set) has it without thinking level
// Level. For a runtime whose CLI lists its models (Codex, Antigravity), the CLI has not listed it lately: a model it
// listed before and leaves out for a while is kept (see Registry.SetLocalProviders). For Pi it may also be a provider
// the Pi on this computer does not have (any more), or Pi was not asked yet.
type NotListedError struct{ Provider, ModelID, Level string }

// Error names the runtime and the model as a person picks them: the CLI's own model id, or the provider and the model
// for a runtime that runs many providers (Pi).
func (e *NotListedError) Error() string {
	rt := agentruntime.ForProvider(e.Provider)
	model := e.ModelID
	if !slices.Contains(rt.Providers, e.Provider) {
		model = e.Provider + "/" + e.ModelID
	}
	if e.Level != "" {
		return fmt.Sprintf("%s does not list thinking level %s for %s right now; try again shortly or choose another level.", rt.Name, e.Level, model)
	}
	return fmt.Sprintf("%s does not list %s right now; try again shortly or choose another model.", rt.Name, model)
}

// ResolveThinking returns the thinking level a model runs at: selected, else the model's default. A model the catalog
// does not have, or a level it does not have, is a *NotListedError.
func (c *Catalog) ResolveThinking(provider, modelID string, selected *string) (string, error) {
	if c == nil {
		return "", fmt.Errorf("the model catalog is not configured")
	}
	if p, ok := c.Provider(provider); ok {
		for _, m := range p.Models {
			if m.ID == modelID {
				level := m.DefaultThinkingLevel
				if selected != nil {
					level = *selected
				}
				if level != "" && slices.Contains(m.ThinkingLevels, level) {
					return level, nil
				}
				if level == "" {
					level = "(none)"
				}
				return "", &NotListedError{Provider: provider, ModelID: modelID, Level: level}
			}
		}
	}
	return "", &NotListedError{Provider: provider, ModelID: modelID}
}

// RunThinking is the thinking level a message runs at with the level saved for its Agent (nil: none). It is
// ResolveThinking, except that a name that follows the newest version never fails for its level: it can come to stand for
// a version without the saved one, and then runs at the closest lower level that version has, else at its default.
func (c *Catalog) RunThinking(provider, modelID string, saved *string) (string, error) {
	level, err := c.ResolveThinking(provider, modelID, saved)
	if err == nil || saved == nil {
		return level, err
	}
	p, ok := c.Provider(provider)
	if !ok {
		return "", err
	}
	i := slices.IndexFunc(p.Models, func(m Model) bool { return m.ID == modelID && m.FollowsLatest != nil })
	if i < 0 {
		return "", err
	}
	m := p.Models[i]
	for at := slices.Index(thinkingLevels, *saved); at > 0; at-- { // 0 is off: no level was chosen
		if slices.Contains(m.ThinkingLevels, thinkingLevels[at]) {
			return thinkingLevels[at], nil
		}
	}
	return m.DefaultThinkingLevel, nil
}

// CheckServiceTier checks that the model can run at the speed tier: Standard, or one of its ServiceTiers. A model the
// catalog does not have is a *NotListedError; a speed it does not have is an error that names the ones it has.
func (c *Catalog) CheckServiceTier(provider, modelID, tier string) error {
	if tier == StandardServiceTier {
		return nil
	}
	if p, ok := c.Provider(provider); ok {
		if i := slices.IndexFunc(p.Models, func(m Model) bool { return m.ID == modelID }); i >= 0 {
			speeds := StandardServiceTier
			for _, t := range p.Models[i].ServiceTiers {
				if t.ID == tier {
					return nil
				}
				speeds += ", " + t.ID
			}
			return fmt.Errorf("%s lists no speed %s for %s; it has: %s.", agentruntime.ForProvider(provider).Name, tier, modelID, speeds)
		}
	}
	return &NotListedError{Provider: provider, ModelID: modelID}
}

// Provider looks up a provider by ID.
func (c *Catalog) Provider(id string) (*Provider, bool) {
	p, ok := c.byID[id]
	return p, ok
}

// HasModel reports whether the model is in the catalog.
func (c *Catalog) HasModel(provider, modelID string) bool {
	p, ok := c.byID[provider]
	if !ok {
		return false
	}
	for _, m := range p.Models {
		if m.ID == modelID {
			return true
		}
	}
	return false
}

func (c *Catalog) SupportsImages(provider, modelID string) bool {
	if c == nil {
		return false
	}
	p, ok := c.byID[provider]
	if !ok {
		return false
	}
	for _, m := range p.Models {
		if m.ID == modelID {
			for _, input := range m.Input {
				if input == "image" {
					return true
				}
			}
		}
	}
	return false
}
