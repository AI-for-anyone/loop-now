package runtimes

import (
	"context"
	"encoding/json"
	"errors"
	"strings"

	"loop-now/internal/server/claudecli"
	"loop-now/internal/server/codexcli"
)

// claudeUsageVersion is the first Claude Code whose headless /usage carries the structured report (usage_report, Agent
// SDK 0.3.273). An older one is not asked: it answers with text alone, or might take /usage for a prompt to the model.
const claudeUsageVersion = "2.1.273"

// claudeUsageArgs ask Claude Code for its /usage report: no model turn, no session kept, none of the person's settings,
// and no tools.
var claudeUsageArgs = []string{"-p", "/usage", "--output-format", "stream-json", "--verbose", "--no-session-persistence",
	"--setting-sources", "", "--tools", ""}

// claudeSyntheticModel is the model of a message Claude Code wrote itself, such as the answer to /usage.
const claudeSyntheticModel = "<synthetic>"

// claudeLine is what is read of a line of Claude Code's stream (SDKAssistantMessage, whose usage_report is an
// SDKUsageReport).
type claudeLine struct {
	Type    string `json:"type"`
	Message struct {
		Model string `json:"model"`
	} `json:"message"`
	UsageReport *struct {
		RateLimits *struct {
			Limits []claudeLimit `json:"limits"`
		} `json:"rate_limits"`
	} `json:"usage_report"`
}

type claudeLimit struct {
	Kind     string   `json:"kind"`
	Group    string   `json:"group"`
	Percent  *float64 `json:"percent"` // used
	ResetsAt string   `json:"resets_at"`
	Scope    *struct {
		Model, Surface *struct {
			DisplayName string `json:"display_name"`
		}
	} `json:"scope"`
}

// claudeQuota asks Claude Code. A login that is no claude.ai plan (an API key) gets the report's text without the
// structured part.
func (c *Checker) claudeQuota(ctx context.Context, dir string) quotaAnswer {
	bin, env, ok := c.locateClaude(ctx)
	if !ok {
		return noQuota(ReasonNotFound)
	}
	version, err := c.probe.Version(ctx, bin, env)
	if err != nil {
		return quotaFailed(err)
	}
	if !codexcli.AtLeast(version, claudeUsageVersion) {
		return noQuota(ReasonVersionUnsupported)
	}
	auth, authErr := claudecli.AuthStatus(ctx, bin, env)
	if authErr == nil && !auth.LoggedIn {
		return noQuota(ReasonLoggedOut)
	}
	var report *claudeLine
	answered := false
	_, _, err = quotaCLI{bin, env, dir}.run(ctx, func(line []byte) bool {
		var l claudeLine
		if json.Unmarshal(line, &l) != nil || l.Type != "assistant" {
			return true
		}
		if l.UsageReport != nil {
			report = &l
			return true
		}
		answered = l.Message.Model == claudeSyntheticModel
		return answered // anything else is a turn of a model, which would use the plan
	}, claudeUsageArgs...)
	switch {
	case report != nil && (report.UsageReport.RateLimits == nil || report.UsageReport.RateLimits.Limits == nil):
		// It ends well also when it could not fetch the figures: its limits are then null. Only an empty list means that
		// the login has none.
		return quotaFailed(errors.New("Claude Code could not get the plan's usage"))
	case report != nil:
		return claudeWindows(report.UsageReport.RateLimits.Limits)
	case err != nil:
		return quotaFailed(err)
	case answered && authErr == nil:
		return noQuota(ReasonNoPlan)
	}
	return quotaFailed(errors.New("Claude Code's answer to /usage was not understood"))
}

func claudeWindows(limits []claudeLimit) quotaAnswer {
	var windows []QuotaWindow
	for _, l := range limits {
		if l.Percent == nil {
			continue
		}
		windows = append(windows, QuotaWindow{Period: l.period(), Scope: label(l.scope()), RemainingPercent: remaining(*l.Percent), ResetsAt: resetTime(l.ResetsAt)})
	}
	if len(limits) > 0 && len(windows) == 0 {
		return quotaFailed(errors.New("Claude Code's limits have no figures"))
	}
	return quotaWindows(windows)
}

// period goes by the row's kind, and by its group when the kind is a new one.
func (l claudeLimit) period() string {
	for _, name := range []string{l.Kind, l.Group} {
		switch {
		case name == "session":
			return periodFiveHours
		case strings.HasPrefix(name, "weekly"):
			return periodWeek
		case strings.HasPrefix(name, "monthly"):
			return periodMonth
		}
	}
	return periodOther
}

// scope is the label of what a scoped row is for. One without a label goes by its kind, so that it does not pass for a
// limit on everything.
func (l claudeLimit) scope() string {
	if l.Scope != nil && l.Scope.Model != nil && l.Scope.Model.DisplayName != "" {
		return l.Scope.Model.DisplayName
	}
	if l.Scope != nil && l.Scope.Surface != nil && l.Scope.Surface.DisplayName != "" {
		return l.Scope.Surface.DisplayName
	}
	if l.Scope != nil || strings.HasSuffix(l.Kind, "_scoped") {
		return l.Kind
	}
	return ""
}
