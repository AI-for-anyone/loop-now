package codexapp

import (
	"context"
	"encoding/json"
	"errors"
	"maps"
	"slices"
)

// InitializeResult is what initialize reports.
type InitializeResult struct {
	UserAgent string `json:"userAgent"`
	CodexHome string `json:"codexHome"`
}

// Initialize opens the connection (initialize, then initialized). It does not ask for the experimental API.
func (c *Client) Initialize(ctx context.Context, name, version string) (InitializeResult, error) {
	var out InitializeResult
	params := map[string]any{"clientInfo": map[string]any{"name": name, "title": name, "version": version},
		"capabilities": map[string]any{"experimentalApi": true}}
	if err := c.Call(ctx, "initialize", params, &out); err != nil {
		return out, err
	}
	if err := c.notify("initialized", nil); err != nil {
		return out, ErrExited
	}
	return out, nil
}

// ThreadOptions are the settings a thread starts, continues or forks with. Prompts are always off: approval policy
// never (the granular form needs the experimental API) and full access.
type ThreadOptions struct {
	Cwd                   string
	Model                 string
	DeveloperInstructions string
	// ServiceTier is the speed the thread runs at (default is Standard). Empty leaves it to Codex: the person's own
	// settings for a thread that starts or is forked, the speed it last ran at for one that continues.
	ServiceTier string
	// Config overrides single keys of the user's Codex configuration for this thread (such as mcp_servers.<name>).
	Config map[string]any
	// ApprovalPolicy, Sandbox and ApprovalsReviewer are the thread's approval settings; empty is never (nothing asks)
	// and danger-full-access, with no reviewer.
	ApprovalPolicy, Sandbox, ApprovalsReviewer string
}

func (o ThreadOptions) params() map[string]any {
	p := map[string]any{"approvalPolicy": "never", "sandbox": "danger-full-access"}
	if o.ApprovalPolicy != "" {
		p["approvalPolicy"] = o.ApprovalPolicy
	}
	if o.Sandbox != "" {
		p["sandbox"] = o.Sandbox
	}
	if o.ApprovalsReviewer != "" {
		p["approvalsReviewer"] = o.ApprovalsReviewer
	}
	if o.Cwd != "" {
		p["cwd"] = o.Cwd
	}
	if o.Model != "" {
		p["model"] = o.Model
	}
	if o.DeveloperInstructions != "" {
		p["developerInstructions"] = o.DeveloperInstructions
	}
	if o.ServiceTier != "" {
		p["serviceTier"] = o.ServiceTier
	}
	if len(o.Config) > 0 {
		p["config"] = o.Config
	}
	return p
}

type threadResponse struct {
	Thread struct {
		ID string `json:"id"`
	} `json:"thread"`
	threadTier
}

// threadTier is the service tier Codex says a thread runs at; an older Codex does not say.
type threadTier struct {
	ServiceTier json.RawMessage `json:"serviceTier"`
}

// name is the tier: default for null (Codex runs a tier the model does not have as Standard), empty when Codex did not
// say.
func (t threadTier) name() string {
	if len(t.ServiceTier) == 0 {
		return ""
	}
	var tier *string
	if json.Unmarshal(t.ServiceTier, &tier) != nil {
		return ""
	}
	if tier == nil {
		return "default"
	}
	return *tier
}

// opened notes the thread the client works on and the service tier Codex opened it at.
func (c *Client) opened(threadID string, tier threadTier) {
	c.mu.Lock()
	c.threadID, c.serviceTier = threadID, tier.name()
	c.mu.Unlock()
}

// ServiceTier is the service tier Codex last said the thread runs at (default is Standard); empty when it did not say.
func (c *Client) ServiceTier() string {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.serviceTier
}

// settingsUpdated takes thread/settings/updated: Codex says the settings the thread now has when a turn or
// thread/settings/update changed them.
func (c *Client) settingsUpdated(params json.RawMessage) {
	var p struct {
		ThreadID       string     `json:"threadId"`
		ThreadSettings threadTier `json:"threadSettings"`
	}
	if json.Unmarshal(params, &p) != nil {
		return
	}
	now := p.ThreadSettings.name()
	c.mu.Lock()
	from, obs := c.serviceTier, c.observer
	changed := now != "" && now != from && p.ThreadID == c.threadID
	if changed {
		c.serviceTier = now
	}
	c.mu.Unlock()
	if o, ok := obs.(ServiceTierObserver); ok && changed {
		o.ServiceTierChanged(p.ThreadID, from, now)
	}
}

// ConfigServiceTier returns the service tier in the person's own Codex settings (service_tier, as they are now and as
// they apply in the folder cwd; empty for the settings outside any folder), as Codex names it; empty when they set none.
// The answer holds all their settings, secrets included (an MCP server's), so nothing else of it is decoded or kept.
func (c *Client) ConfigServiceTier(ctx context.Context, cwd string) (string, error) {
	params := map[string]any{}
	if cwd != "" {
		params["cwd"] = cwd
	}
	var out struct {
		Config struct {
			ServiceTier *string `json:"service_tier"`
		} `json:"config"`
	}
	if err := c.Call(ctx, "config/read", params, &out); err != nil {
		return "", err
	}
	switch tier := out.Config.ServiceTier; {
	case tier == nil:
		return "", nil
	case *tier == "fast":
		return "priority", nil // its older name
	default:
		return *tier, nil
	}
}

// StartThread starts a new thread and returns its id. A thread is saved by Codex only once it has had a turn.
func (c *Client) StartThread(ctx context.Context, o ThreadOptions) (string, error) {
	var out threadResponse
	if err := c.Call(ctx, "thread/start", o.params(), &out); err != nil {
		return "", err
	}
	if out.Thread.ID == "" {
		return "", errors.New("codexapp: thread/start returned no thread id")
	}
	c.opened(out.Thread.ID, out.threadTier)
	return out.Thread.ID, nil
}

// ResumeThread continues a saved thread; IsThreadNotFound tells when there is none.
func (c *Client) ResumeThread(ctx context.Context, threadID string, o ThreadOptions) error {
	p := o.params()
	p["threadId"] = threadID
	var out threadResponse
	if err := c.Call(ctx, "thread/resume", p, &out); err != nil {
		return err
	}
	c.opened(threadID, out.threadTier)
	return nil
}

// ForkThread copies a saved thread up to and including lastTurnID (the whole thread when it is empty) into a new
// thread and returns the new id; the original is left as it is.
func (c *Client) ForkThread(ctx context.Context, threadID, lastTurnID string, o ThreadOptions) (string, error) {
	p := o.params()
	p["threadId"] = threadID
	if lastTurnID != "" {
		p["lastTurnId"] = lastTurnID
	}
	var out threadResponse
	if err := c.Call(ctx, "thread/fork", p, &out); err != nil {
		return "", err
	}
	if out.Thread.ID == "" {
		return "", errors.New("codexapp: thread/fork returned no thread id")
	}
	c.opened(out.Thread.ID, out.threadTier)
	return out.Thread.ID, nil
}

// LastTurnID returns the id of a saved thread's latest turn; empty when it has none.
func (c *Client) LastTurnID(ctx context.Context, threadID string) (string, error) {
	var out struct {
		Data []struct {
			ID string `json:"id"`
		} `json:"data"`
	}
	if err := c.Call(ctx, "thread/turns/list", map[string]any{"threadId": threadID, "limit": 1, "sortDirection": "desc"}, &out); err != nil {
		return "", err
	}
	if len(out.Data) == 0 {
		return "", nil
	}
	return out.Data[0].ID, nil
}

// Archive moves a saved thread to Codex's archived threads (the user can restore it); IsThreadNotFound tells when there
// is none.
func (c *Client) Archive(ctx context.Context, threadID string) error {
	return c.Call(ctx, "thread/archive", map[string]any{"threadId": threadID}, nil)
}

// SetSkillRoots adds directories where Codex finds Skills, for the whole process.
func (c *Client) SetSkillRoots(ctx context.Context, roots []string) error {
	if roots == nil {
		roots = []string{}
	}
	return c.Call(ctx, "skills/extraRoots/set", map[string]any{"extraRoots": roots}, nil)
}

// Skill is one Skill Codex can use (skills/list): its name, the description it shows, its SKILL.md, where it comes from
// (scope: user, repo, system, admin) and the plugin it belongs to, if any.
type Skill struct {
	Name, Description, Path, Scope, PluginID string
}

// Skills lists the enabled Skills Codex finds for the folder cwd (skills/list).
func (c *Client) Skills(ctx context.Context, cwd string) ([]Skill, error) {
	var out struct {
		Data []struct {
			Skills []struct {
				Name             string  `json:"name"`
				Description      string  `json:"description"`
				ShortDescription *string `json:"shortDescription"`
				Interface        *struct {
					ShortDescription *string `json:"shortDescription"`
				} `json:"interface"`
				Path     string  `json:"path"`
				Scope    string  `json:"scope"`
				Enabled  bool    `json:"enabled"`
				PluginID *string `json:"pluginId"`
			} `json:"skills"`
		} `json:"data"`
	}
	if err := c.Call(ctx, "skills/list", map[string]any{"cwds": []string{cwd}}, &out); err != nil {
		return nil, err
	}
	var skills []Skill
	for _, entry := range out.Data {
		for _, s := range entry.Skills {
			if !s.Enabled {
				continue
			}
			sk := Skill{Name: s.Name, Description: s.Description, Path: s.Path, Scope: s.Scope}
			switch {
			case s.Interface != nil && s.Interface.ShortDescription != nil && *s.Interface.ShortDescription != "":
				sk.Description = *s.Interface.ShortDescription
			case s.ShortDescription != nil && *s.ShortDescription != "":
				sk.Description = *s.ShortDescription
			}
			if s.PluginID != nil {
				sk.PluginID = *s.PluginID
			}
			skills = append(skills, sk)
		}
	}
	return skills, nil
}

// Model is one model model/list reports.
type Model struct {
	ID              string
	DisplayName     string
	Hidden          bool
	IsDefault       bool
	Efforts         []string
	DefaultEffort   string
	InputModalities []string
	// ServiceTiers are the faster speeds the model has; an older Codex lists none.
	ServiceTiers []ServiceTier
}

// ServiceTier is one speed a model has besides Standard: its id (priority is Fast) and what Codex says about it.
type ServiceTier struct {
	ID          string `json:"id"`
	Description string `json:"description"`
}

// ListModels returns every model the login can use, following the pages.
func (c *Client) ListModels(ctx context.Context) ([]Model, error) {
	var out []Model
	cursor := ""
	for range 50 {
		params := map[string]any{}
		if cursor != "" {
			params["cursor"] = cursor
		}
		var page struct {
			Data []struct {
				ID                        string        `json:"id"`
				Model                     string        `json:"model"`
				DisplayName               string        `json:"displayName"`
				Hidden                    bool          `json:"hidden"`
				IsDefault                 bool          `json:"isDefault"`
				DefaultReasoningEffort    string        `json:"defaultReasoningEffort"`
				InputModalities           []string      `json:"inputModalities"`
				ServiceTiers              []ServiceTier `json:"serviceTiers"`
				SupportedReasoningEfforts []struct {
					ReasoningEffort string `json:"reasoningEffort"`
				} `json:"supportedReasoningEfforts"`
			} `json:"data"`
			NextCursor *string `json:"nextCursor"`
		}
		if err := c.Call(ctx, "model/list", params, &page); err != nil {
			return nil, err
		}
		for _, m := range page.Data {
			id := m.ID
			if id == "" {
				id = m.Model
			}
			model := Model{ID: id, DisplayName: m.DisplayName, Hidden: m.Hidden, IsDefault: m.IsDefault, DefaultEffort: m.DefaultReasoningEffort, InputModalities: m.InputModalities,
				ServiceTiers: m.ServiceTiers}
			for _, e := range m.SupportedReasoningEfforts {
				model.Efforts = append(model.Efforts, e.ReasoningEffort)
			}
			out = append(out, model)
		}
		if page.NextCursor == nil || *page.NextCursor == "" {
			return out, nil
		}
		cursor = *page.NextCursor
	}
	return out, nil
}

// RateLimitWindow is one window of a limit of the login's plan: how much of it is used, how long it is and when it
// starts anew (Unix seconds); the last two are nil when Codex does not say.
type RateLimitWindow struct {
	UsedPercent        float64 `json:"usedPercent"`
	WindowDurationMins *int64  `json:"windowDurationMins"`
	ResetsAt           *int64  `json:"resetsAt"`
}

// RateLimit is one limit of the login's plan with its windows, in Codex's order (primary, then secondary). Name is empty
// when Codex gives the limit none; Main is the one Codex shows as the login's own, besides which it may have others.
type RateLimit struct {
	ID, Name string
	Main     bool
	Windows  []RateLimitWindow
}

// RateLimits returns the limits of the login's plan (account/rateLimits/read), the main one first and the others by id.
// It uses nothing of the plan. A login without a ChatGPT plan is an *RPCError.
func (c *Client) RateLimits(ctx context.Context) ([]RateLimit, error) {
	type snapshot struct {
		LimitID   *string          `json:"limitId"`
		LimitName *string          `json:"limitName"`
		Primary   *RateLimitWindow `json:"primary"`
		Secondary *RateLimitWindow `json:"secondary"`
	}
	var out struct {
		RateLimits          *snapshot            `json:"rateLimits"`
		RateLimitsByLimitID map[string]*snapshot `json:"rateLimitsByLimitId"`
	}
	if err := c.Call(ctx, "account/rateLimits/read", nil, &out); err != nil {
		return nil, err
	}
	if out.RateLimits == nil {
		return nil, errors.New("codexapp: the account/rateLimits/read response has no rateLimits")
	}
	limit := func(id string, s *snapshot) RateLimit {
		l := RateLimit{ID: id}
		if s.LimitName != nil {
			l.Name = *s.LimitName
		}
		for _, w := range []*RateLimitWindow{s.Primary, s.Secondary} {
			if w != nil {
				l.Windows = append(l.Windows, *w)
			}
		}
		return l
	}
	mainID := "codex"
	if out.RateLimits.LimitID != nil && *out.RateLimits.LimitID != "" {
		mainID = *out.RateLimits.LimitID
	}
	first := limit(mainID, out.RateLimits)
	first.Main = true
	limits := []RateLimit{first}
	for _, id := range slices.Sorted(maps.Keys(out.RateLimitsByLimitID)) {
		if s := out.RateLimitsByLimitID[id]; id != mainID && s != nil {
			limits = append(limits, limit(id, s))
		}
	}
	return limits, nil
}
