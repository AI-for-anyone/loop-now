package apitypes

import (
	"time"

	"github.com/google/uuid"

	"loop-now/internal/server/agentactivity"
	"loop-now/internal/server/agentconfig"
	"loop-now/internal/server/agentruntime"
	"loop-now/internal/server/clitemplate"
	"loop-now/internal/server/sleepmodel"
	"loop-now/internal/server/store"
)

// ErrorBody mirrors the Error schema.
type ErrorBody struct {
	Error ErrorDetail `json:"error"`
}

// ErrorDetail is Error.error.
type ErrorDetail struct {
	Code    string       `json:"code"`
	Message string       `json:"message"`
	Details any          `json:"details,omitempty"`
	Fields  []FieldError `json:"fields,omitempty"`
}

// FieldError mirrors the FieldError schema.
type FieldError struct {
	Field   string `json:"field"`
	Message string `json:"message"`
}

// Context mirrors the Context schema.
type Context struct {
	Organization struct {
		ID   uuid.UUID `json:"id"`
		Name string    `json:"name"`
	} `json:"organization"`
	Project struct {
		ID             uuid.UUID `json:"id"`
		OrganizationID uuid.UUID `json:"organizationId"`
		Name           string    `json:"name"`
	} `json:"project"`
	Limits Limits `json:"limits"`
	// PathPicker says whether POST /path-picks can show this computer's own dialog; false for an external identity and
	// at the remote door.
	PathPicker bool `json:"pathPicker"`
	// Door is the listener the request came in on: local, remote or external.
	Door string `json:"door"`
}

// PathPick mirrors the PathPick schema: the chosen path, or null when the person cancelled.
type PathPick struct {
	Path *string `json:"path"`
}

// Limits mirrors the Limits schema.
type Limits struct {
	MaxMessageImages      int           `json:"maxMessageImages"`
	MaxMessageImageBytes  int64         `json:"maxMessageImageBytes"`
	MaxMessageImagePixels int64         `json:"maxMessageImagePixels"`
	MaxUploadFile         int64         `json:"maxUploadFile"`
	MaxFolderUpload       int64         `json:"maxFolderUpload"`
	MaxMessage            int64         `json:"maxMessage"`
	MaxInboxMessage       int64         `json:"maxInboxMessage"`
	MaxSkillArchive       int64         `json:"maxSkillArchive"`
	MaxSkillEntries       int           `json:"maxSkillEntries"`
	MaxCredential         int64         `json:"maxCredential"`
	TextEdit              TextEdit      `json:"textEdit"`
	Drawing               DrawingLimits `json:"drawing"`
}

// DrawingLimits is Limits.drawing.
type DrawingLimits struct {
	MaxBytes     int64 `json:"maxBytes"`
	MaxFileBytes int64 `json:"maxFileBytes"`
	MaxElements  int   `json:"maxElements"`
}

// TextEdit is Limits.textEdit.
type TextEdit struct {
	MaxBytes   int64    `json:"maxBytes"`
	Extensions []string `json:"extensions"`
}

// Health mirrors the Health schema.
type Health struct {
	OK       bool           `json:"ok"`
	Database DatabaseHealth `json:"database"`
}

// DatabaseHealth mirrors the DatabaseHealth schema.
type DatabaseHealth struct {
	OK         bool     `json:"ok"`
	Error      *string  `json:"error"`
	WALBytes   WALBytes `json:"walBytes"`
	WALWarning bool     `json:"walWarning"`
}

// WALBytes is DatabaseHealth.walBytes.
type WALBytes struct {
	Data   int64 `json:"data"`
	Events int64 `json:"events"`
}

// RedactedHealth is the health status shown to external identities: same structure, but the database part only says
// whether it is available.
type RedactedHealth struct {
	OK       bool               `json:"ok"`
	Database RedactedDependency `json:"database"`
}

// RedactedDependency only says whether a dependency is available.
type RedactedDependency struct {
	OK bool `json:"ok"`
}

// Redacted returns the health status without the raw error text and the WAL information.
func (h Health) Redacted() RedactedHealth {
	return RedactedHealth{OK: h.OK, Database: RedactedDependency{OK: h.Database.OK}}
}

// ModelProviderList mirrors the ModelProviderList schema.
type ModelProviderList struct {
	Providers []ModelProvider `json:"providers"`
}

// ModelProvider mirrors the ModelProvider schema.
type ModelProvider struct {
	ID         string  `json:"id"`
	Name       *string `json:"name"`
	Runtime    string  `json:"runtime"`
	ModelCount int     `json:"modelCount"`
	// Models is set only with include=models.
	Models []Model `json:"models,omitempty"`
}

// ModelList mirrors the ModelList schema.
type ModelList struct {
	ProviderID string  `json:"providerId"`
	Models     []Model `json:"models"`
}

// Model mirrors the Model schema.
type Model struct {
	ThinkingLevels       []string `json:"thinkingLevels,omitempty"`
	DefaultThinkingLevel string   `json:"defaultThinkingLevel,omitempty"`
	ID                   string   `json:"id"`
	Name                 string   `json:"name"`
	Reasoning            bool     `json:"reasoning"`
	ContextWindow        int      `json:"contextWindow"`
	MaxTokens            int      `json:"maxTokens"`
	Input                []string `json:"input"`
	// ServiceTiers and DefaultServiceTier are given together, for a model with faster speeds than Standard.
	ServiceTiers       []ModelServiceTier `json:"serviceTiers,omitempty"`
	DefaultServiceTier string             `json:"defaultServiceTier,omitempty"`
	// FollowsLatest is set for a name that moves on to its family's newest version by itself.
	FollowsLatest *ModelFollowsLatest `json:"followsLatest,omitempty"`
}

// ModelFollowsLatest mirrors Model.followsLatest: Now is the version the name stands for, nil when the CLI does not say.
type ModelFollowsLatest struct {
	Now *ModelVersion `json:"now"`
}

// ModelVersion mirrors the ModelVersion schema.
type ModelVersion struct {
	ID   string `json:"id"`
	Name string `json:"name"`
}

// ModelServiceTier mirrors the ModelServiceTier schema.
type ModelServiceTier struct {
	ID          string  `json:"id"`
	Description *string `json:"description"`
}

// CliTemplate mirrors the CliTemplate schema.
type CliTemplate struct {
	Name      string                `json:"name"`
	Version   string                `json:"version"`
	Fields    []clitemplate.Field   `json:"fields"`
	Injection string                `json:"injection"`
	Install   CliInstall            `json:"install"`
	Warnings  []clitemplate.Warning `json:"warnings"`
}

// CliInstall is CliTemplate.install.
type CliInstall struct {
	Status string  `json:"status"`
	Error  *string `json:"error"`
}

// ModelRef mirrors the ModelRef schema.
type ModelRef struct {
	Provider string `json:"provider"`
	ModelID  string `json:"modelId"`
}

// AgentListItem mirrors the AgentListItem schema.
type AgentListItem struct {
	ServiceTier   *string            `json:"serviceTier"`
	ThinkingLevel *string            `json:"thinkingLevel"`
	Sleep         *sleepmodel.Record `json:"sleep"`
	SleepRevision int64              `json:"sleepRevision"`
	ID            uuid.UUID          `json:"id"`
	Scope         string             `json:"scope"`
	ProjectID     *uuid.UUID         `json:"projectId"`
	IsManager     bool               `json:"isManager"`
	Name          string             `json:"name"`
	Address       *string            `json:"address"`
	Model         ModelRef           `json:"model"`
	Runtime       string             `json:"runtime"`
	ConfigVersion int64              `json:"configVersion"`
	Busy          bool               `json:"busy"`
	// BackgroundTaskCount is how many background tasks run on the Agent's runtime process.
	BackgroundTaskCount int           `json:"backgroundTaskCount"`
	Activity            AgentActivity `json:"activity"`
	// TaskSteps are the steps the Agent has in tasks now; the fields above are about its own conversation.
	TaskSteps    []AgentTaskStep `json:"taskSteps"`
	SessionState string          `json:"sessionState"`
	CreatedAt    time.Time       `json:"createdAt"`
	UpdatedAt    time.Time       `json:"updatedAt"`
}

// States of an Agent's activity (AgentActivity.state).
const (
	ActivityWaiting = agentactivity.StateWaiting
	ActivityBusy    = agentactivity.StateBusy
	ActivityFailed  = agentactivity.StateFailed
	ActivityDone    = agentactivity.StateDone
	ActivityNone    = agentactivity.StateNone
)

// What the text of an Agent's activity names (AgentActivity.kind).
const (
	ActivityApproval = agentactivity.KindApproval
	ActivityQuestion = agentactivity.KindQuestion
	ActivityCommand  = agentactivity.KindCommand
	ActivityTool     = agentactivity.KindTool
)

// AgentActivity mirrors the AgentActivity schema: what an Agent does now or did last in its own conversation.
type AgentActivity struct {
	State  string     `json:"state"`
	Kind   *string    `json:"kind"`
	At     *time.Time `json:"at"`
	Text   *string    `json:"text"`
	RunID  *uuid.UUID `json:"runId"`
	Unseen bool       `json:"unseen"`
}

// AgentTaskStep mirrors the AgentTaskStep schema.
type AgentTaskStep struct {
	TaskID    uuid.UUID `json:"taskId"`
	Number    int64     `json:"number"`
	Title     string    `json:"title"`
	StepTitle string    `json:"stepTitle"`
	Waiting   bool      `json:"waiting"`
}

// FromAgentActivity converts an Agent's activity.
func FromAgentActivity(a agentactivity.Activity) AgentActivity {
	return AgentActivity{State: a.State, Kind: nonEmpty(a.Kind), At: a.At, Text: nonEmpty(a.Text), RunID: a.RunID, Unseen: a.Unseen}
}

// AgentSeen mirrors the AgentSeen schema (markAgentSeen).
type AgentSeen struct {
	RunID uuid.UUID `json:"runId"`
}

// Agent mirrors the Agent schema.
type Agent struct {
	ServiceTier   *string    `json:"serviceTier"`
	ThinkingLevel *string    `json:"thinkingLevel"`
	ID            uuid.UUID  `json:"id"`
	Scope         string     `json:"scope"`
	ProjectID     *uuid.UUID `json:"projectId"`
	IsManager     bool       `json:"isManager"`
	Name          string     `json:"name"`
	Address       *string    `json:"address"`
	Model         ModelRef   `json:"model"`
	Runtime       string     `json:"runtime"`
	Prompt        string     `json:"prompt"`
	PromptVersion int64      `json:"promptVersion"`
	ConfigVersion int64      `json:"configVersion"`
	Busy          bool       `json:"busy"`
	// BackgroundTaskCount is how many background tasks run on the Agent's runtime process.
	BackgroundTaskCount int           `json:"backgroundTaskCount"`
	Session             SessionInfo   `json:"session"`
	Clis                []AgentCli    `json:"clis"`
	WorkingDirectory    *string       `json:"workingDirectory"`
	UseLocalConfig      bool          `json:"useLocalConfig"`
	ChromeAccess        bool          `json:"chromeAccess"`
	PermissionMode      string        `json:"permissionMode"`
	ImportedFrom        *ImportedFrom `json:"importedFrom"`
	CreatedAt           time.Time     `json:"createdAt"`
	UpdatedAt           time.Time     `json:"updatedAt"`
}

// CredentialMeta mirrors the CredentialMeta schema.
type CredentialMeta struct {
	ProjectID  *uuid.UUID            `json:"projectId,omitempty"`
	AccountID  *uuid.UUID            `json:"accountId,omitempty"`
	VersionID  *uuid.UUID            `json:"versionId,omitempty"`
	Status     string                `json:"status"`
	UpdatedAt  string                `json:"updatedAt"`
	FieldNames []string              `json:"fieldNames"`
	EnvNames   []string              `json:"envNames"`
	FilePaths  []string              `json:"filePaths"`
	Warnings   []clitemplate.Warning `json:"warnings"`
}

// AgentCli mirrors the AgentCli schema.
type AgentCli struct {
	Name        string          `json:"name"`
	HasTemplate bool            `json:"hasTemplate"`
	Credential  *CredentialMeta `json:"credential"`
}

// SkillFile mirrors the SkillFile schema.
type SkillFile struct {
	Path   string `json:"path"`
	Size   int64  `json:"size"`
	SHA256 string `json:"sha256"`
}

// SkillTemplateSummary mirrors the SkillTemplateSummary schema.
type SkillTemplateSummary struct {
	ID          uuid.UUID `json:"id"`
	Name        string    `json:"name"`
	Description string    `json:"description"`
	FileCount   int       `json:"fileCount"`
	CreatedAt   time.Time `json:"createdAt"`
	UpdatedAt   time.Time `json:"updatedAt"`
}

// SkillTemplate mirrors the SkillTemplate schema.
type SkillTemplate struct {
	ID          uuid.UUID   `json:"id"`
	Name        string      `json:"name"`
	Description string      `json:"description"`
	Files       []SkillFile `json:"files"`
	SkillMD     string      `json:"skillMd"`
	CreatedAt   time.Time   `json:"createdAt"`
	UpdatedAt   time.Time   `json:"updatedAt"`
}

// AgentSkillSummary mirrors the AgentSkillSummary schema.
type AgentSkillSummary struct {
	ID               uuid.UUID  `json:"id"`
	Name             string     `json:"name"`
	Description      string     `json:"description"`
	SourceTemplateID *uuid.UUID `json:"sourceTemplateId"`
	FileCount        int        `json:"fileCount"`
	CopiedAt         time.Time  `json:"copiedAt"`
	UpdatedAt        time.Time  `json:"updatedAt"`
}

// AgentSkill mirrors the AgentSkill schema.
type AgentSkill struct {
	ID               uuid.UUID   `json:"id"`
	Name             string      `json:"name"`
	Description      string      `json:"description"`
	SourceTemplateID *uuid.UUID  `json:"sourceTemplateId"`
	Files            []SkillFile `json:"files"`
	SkillMD          string      `json:"skillMd"`
	CopiedAt         time.Time   `json:"copiedAt"`
	UpdatedAt        time.Time   `json:"updatedAt"`
}

// MessagePage mirrors the MessagePage schema.
type MessagePage struct {
	Messages     []Message `json:"messages"`
	HasMore      bool      `json:"hasMore"`
	HasMoreAfter bool      `json:"hasMoreAfter"`
	TurnsBefore  int64     `json:"turnsBefore"`
	TurnsTotal   int64     `json:"turnsTotal"`
}

// SendMessageResult mirrors the SendMessageResult schema.
type SendMessageResult struct {
	Message Message `json:"message"`
	Run     Run     `json:"run"`
}

// ---- Conversions ----

// AgentAddress returns the Agent's address; nil when the name does not satisfy the naming rules.
func AgentAddress(a store.Agent) *string {
	if addr, ok := a.Address(); ok {
		return &addr
	}
	return nil
}

// FromAgentListItem converts a list item with what the Agent does now or did last, and its steps in tasks.
func FromAgentListItem(a store.AgentListItem, activity agentactivity.Activity, steps []agentactivity.TaskStep) AgentListItem {
	taskSteps := make([]AgentTaskStep, len(steps))
	for i, s := range steps {
		taskSteps[i] = AgentTaskStep(s)
	}
	return AgentListItem{Sleep: a.Sleep, SleepRevision: a.SleepRevision, ID: a.ID, Scope: ScopeOf(a.ProjectID), ProjectID: a.ProjectID, IsManager: a.IsManager,
		Name: a.Name, Address: AgentAddress(a.Agent), Model: ModelRef{a.ModelProvider, a.ModelID}, Runtime: agentruntime.ForProvider(a.ModelProvider).ID, ConfigVersion: a.ConfigVersion, ThinkingLevel: a.ThinkingLevel, ServiceTier: a.ServiceTier,
		Busy: a.Busy, BackgroundTaskCount: a.BackgroundTasks, Activity: FromAgentActivity(activity), TaskSteps: taskSteps, SessionState: a.SessionState, CreatedAt: a.CreatedAt, UpdatedAt: a.UpdatedAt}
}

// FromAgentDetail converts Agent details.
func FromAgentDetail(d agentconfig.AgentDetail) Agent {
	out := Agent{ID: d.Agent.ID, Scope: ScopeOf(d.Agent.ProjectID), ProjectID: d.Agent.ProjectID, IsManager: d.Agent.IsManager, Name: d.Agent.Name, Address: AgentAddress(d.Agent), Model: ModelRef{d.Agent.ModelProvider, d.Agent.ModelID}, Runtime: agentruntime.ForProvider(d.Agent.ModelProvider).ID,
		Prompt: d.Agent.Prompt, PromptVersion: d.Agent.PromptVersion, ConfigVersion: d.Agent.ConfigVersion, Busy: d.Busy, BackgroundTaskCount: d.BackgroundTasks, ThinkingLevel: d.Agent.ThinkingLevel, ServiceTier: d.Agent.ServiceTier,
		Session: SessionInfo{State: d.Session.State, Epoch: d.Session.Epoch}, Clis: []AgentCli{},
		CreatedAt: d.Agent.CreatedAt, UpdatedAt: d.Agent.UpdatedAt,
		WorkingDirectory: d.Agent.WorkingDirectory, UseLocalConfig: d.Agent.UseLocalConfig, PermissionMode: d.Agent.PermissionMode,
		ChromeAccess: d.Agent.ChromeAccess}
	if f := d.Agent.ImportedFrom; f != nil {
		out.ImportedFrom = &ImportedFrom{CLI: f.CLI, SessionID: f.SessionID, Path: f.Path, ImportedAt: f.ImportedAt}
	}
	for _, c := range d.CLIs {
		out.Clis = append(out.Clis, FromCLI(c))
	}
	return out
}

// FromCLI converts an available CLI.
func FromCLI(c agentconfig.CLIView) AgentCli {
	return AgentCli{Name: c.Name, HasTemplate: c.HasTemplate, Credential: FromCredential(c.Credential)}
}

// FromCredential converts credential metadata.
func FromCredential(v *agentconfig.CredentialView) *CredentialMeta {
	if v == nil {
		return nil
	}
	return &CredentialMeta{ProjectID: v.ProjectID, AccountID: v.AccountID, VersionID: v.VersionID, Status: v.Status, UpdatedAt: v.UpdatedAt, FieldNames: v.FieldNames, EnvNames: v.EnvNames, FilePaths: v.FilePaths, Warnings: v.Warnings}
}

func skillFiles(files []store.SkillFile) []SkillFile {
	out := make([]SkillFile, 0, len(files))
	for _, f := range files {
		out = append(out, SkillFile{Path: f.Path, Size: f.Size, SHA256: f.SHA256})
	}
	return out
}

// FromTemplateSummary converts a template list item.
func FromTemplateSummary(t store.SkillTemplate) SkillTemplateSummary {
	return SkillTemplateSummary{ID: t.ID, Name: t.Name, Description: t.Description, FileCount: t.FileCount, CreatedAt: t.CreatedAt, UpdatedAt: t.UpdatedAt}
}

// FromTemplate converts template details.
func FromTemplate(t agentconfig.TemplateDetail) SkillTemplate {
	return SkillTemplate{ID: t.ID, Name: t.Name, Description: t.Description, Files: skillFiles(t.Files), SkillMD: t.SkillMD, CreatedAt: t.CreatedAt, UpdatedAt: t.UpdatedAt}
}

// FromAgentSkillSummary converts a list item of an Agent's Skill copy.
func FromAgentSkillSummary(k store.AgentSkill) AgentSkillSummary {
	return AgentSkillSummary{ID: k.ID, Name: k.Name, Description: k.Description, SourceTemplateID: k.SourceTemplateID, FileCount: k.FileCount, CopiedAt: k.CopiedAt, UpdatedAt: k.UpdatedAt}
}

// FromAgentSkill converts the details of an Agent's Skill copy.
func FromAgentSkill(k agentconfig.AgentSkillDetail) AgentSkill {
	return AgentSkill{ID: k.ID, Name: k.Name, Description: k.Description, SourceTemplateID: k.SourceTemplateID, Files: skillFiles(k.Files), SkillMD: k.SkillMD, CopiedAt: k.CopiedAt, UpdatedAt: k.UpdatedAt}
}
