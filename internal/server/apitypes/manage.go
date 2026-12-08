package apitypes

import (
	"time"

	"github.com/google/uuid"

	"loop-now/internal/server/agentruntime"
	"loop-now/internal/server/store"
)

// ManagedAgent mirrors the ManagedAgent schema: an Agent as the Agent API's manage operations show it.
type ManagedAgent struct {
	ID               uuid.UUID  `json:"id"`
	Scope            string     `json:"scope"`
	ProjectID        *uuid.UUID `json:"projectId"`
	ProjectName      *string    `json:"projectName"`
	IsManager        bool       `json:"isManager"`
	Name             string     `json:"name"`
	Address          *string    `json:"address"`
	Model            ModelRef   `json:"model"`
	Runtime          string     `json:"runtime"`
	Prompt           string     `json:"prompt"`
	PromptVersion    int64      `json:"promptVersion"`
	WorkingDirectory *string    `json:"workingDirectory"`
	UseLocalConfig   bool       `json:"useLocalConfig"`
	ChromeAccess     bool       `json:"chromeAccess"`
	PermissionMode   string     `json:"permissionMode"`
	ThinkingLevel    *string    `json:"thinkingLevel"`
	ServiceTier      *string    `json:"serviceTier"`
	Busy             bool       `json:"busy"`
	CreatedAt        time.Time  `json:"createdAt"`
	UpdatedAt        time.Time  `json:"updatedAt"`
}

// ManagedAgentList mirrors the ManagedAgentList schema.
type ManagedAgentList struct {
	Agents []ManagedAgent `json:"agents"`
}

// FromManagedAgent converts an Agent; isManager is whether it is its project's Manager now.
func FromManagedAgent(a store.Agent, isManager, busy bool) ManagedAgent {
	out := ManagedAgent{ID: a.ID, Scope: ScopeOf(a.ProjectID), ProjectID: a.ProjectID, IsManager: isManager, Name: a.Name, Address: AgentAddress(a),
		Model: ModelRef{a.ModelProvider, a.ModelID}, Runtime: agentruntime.ForProvider(a.ModelProvider).ID, Prompt: a.Prompt,
		PromptVersion: a.PromptVersion, WorkingDirectory: a.WorkingDirectory, UseLocalConfig: a.UseLocalConfig, ChromeAccess: a.ChromeAccess,
		PermissionMode: a.PermissionMode, ThinkingLevel: a.ThinkingLevel, ServiceTier: a.ServiceTier, Busy: busy, CreatedAt: a.CreatedAt,
		UpdatedAt: a.UpdatedAt}
	if a.ProjectID != nil {
		name := a.ProjectName
		out.ProjectName = &name
	}
	return out
}
