package runtimes

import (
	"context"
	"encoding/json"
	"errors"
	"regexp"
	"slices"
	"strings"
	"time"

	"loop-now/internal/server/acpcli"
	"loop-now/internal/server/agentruntime"
)

// acpQuotaVersion reads the version of an ACP runtime's CLI; a reason in the answer says why it cannot be asked.
func (c *Checker) acpQuotaVersion(ctx context.Context, id string, cli quotaCLI) (version string, a quotaAnswer) {
	version, err := acpcli.Version(ctx, cli.bin, cli.env)
	if err != nil {
		return "", quotaFailed(errors.New("the version could not be read"))
	}
	if rt, _ := agentruntime.ByID(id); !acpcli.AtLeast(version, rt.MinVersion) {
		return "", noQuota(ReasonVersionUnsupported)
	}
	return version, quotaAnswer{}
}

var (
	// agyUsageArgs ask Antigravity in print mode. Without a login this can open a sign-in page in the browser. Never add
	// --disable-slash-commands: /usage would then go to the model.
	agyUsageArgs = []string{"-p", "/usage", "--output-format", "json", "--print-timeout", "20s"}
	// agyUsageCommandArgs are for agyUsageCommandVersion and later, whose own command never opens a page.
	agyUsageCommandArgs = []string{"usage", "--output-format", "json"}
)

const (
	agyUsageCommandVersion = "1.5.22"
	// agyNoUpdate keeps agy from updating itself during a read.
	agyNoUpdate = "AGY_CLI_DISABLE_AUTO_UPDATE=true"
	// loginPoll is how often a read looks for Antigravity's first login conclusion.
	loginPoll = 100 * time.Millisecond
)

// antigravityQuota asks agy. Signed out, it is not started at all; with its login unknown, only a version that cannot
// open a sign-in page is asked.
func (c *Checker) antigravityQuota(ctx context.Context, dir string) quotaAnswer {
	const id = agentruntime.Antigravity
	bin, env, ok := c.locateACP(ctx, id)
	if !ok {
		return noQuota(ReasonNotFound)
	}
	cli := quotaCLI{bin, append(slices.Clone(env), agyNoUpdate), dir}
	login := c.loginConclusion(ctx, id, cli)
	if login == acpcli.LoggedOut {
		return heldBack(ReasonLoggedOut, login)
	}
	version, a := c.acpQuotaVersion(ctx, id, cli)
	if a.reason != "" {
		return a
	}
	args := agyUsageCommandArgs
	if !acpcli.AtLeast(version, agyUsageCommandVersion) {
		if login != acpcli.LoggedIn {
			return heldBack(ReasonLoginUnknown, login)
		}
		args = agyUsageArgs
	}
	stdout, stderr, err := cli.run(ctx, nil, args...)
	if err != nil {
		switch said := strings.ToLower(stdout + "\n" + stderr); {
		case strings.Contains(said, "no quota summary is available"):
			return noQuota(ReasonNoPlan)
		case strings.Contains(said, "authentication required"):
			return noQuota(ReasonLoggedOut) // the login ended after the conclusion was kept
		case strings.Contains(said, "please sign in") && login != acpcli.LoggedIn:
			// It says the same when it could not renew a login that is there.
			return noQuota(ReasonLoggedOut)
		}
		return quotaFailed(err)
	}
	return agyWindows(stdout)
}

// loginConclusion is the login conclusion the background read of the CLI's model list keeps (Checker.ACPLogin). Right
// after start-up, before the first one, it waits for it, for half of the read's time at most.
func (c *Checker) loginConclusion(ctx context.Context, id string, cli quotaCLI) string {
	if c.ACPLogin == nil {
		return acpCLIs[id].login(ctx, cli.bin, cli.env)
	}
	wait := quotaTimeout / 2
	if deadline, ok := ctx.Deadline(); ok {
		wait = time.Until(deadline) / 2
	}
	for end := time.Now().Add(wait); ; {
		login := c.ACPLogin(id)
		if login != "" || !time.Now().Before(end) {
			return login
		}
		select {
		case <-ctx.Done():
			return ""
		case <-time.After(loginPoll):
		}
	}
}

// agyAnswer is agy's answer to /usage.
type agyAnswer struct {
	Status   string `json:"status"`
	Response string `json:"response"`
	Command  *struct {
		Name string `json:"name"`
		Data struct {
			Groups []struct {
				Name        string `json:"name"`
				Description string `json:"description"`
				Buckets     []struct {
					Name              string   `json:"name"`
					Window            string   `json:"window"`
					RemainingFraction *float64 `json:"remaining_fraction"`
					ResetTime         string   `json:"reset_time"`
					Disabled          bool     `json:"disabled"`
				} `json:"buckets"`
			} `json:"groups"`
		} `json:"data"`
	} `json:"command"`
}

var agyPeriods = map[string]string{"5h": periodFiveHours, "weekly": periodWeek, "monthly": periodMonth}

func agyWindows(stdout string) quotaAnswer {
	var answer agyAnswer
	if json.Unmarshal([]byte(stdout), &answer) != nil || answer.Status != "SUCCESS" || answer.Command == nil || answer.Command.Name != "usage" {
		return quotaFailed(errors.New("Antigravity's answer to /usage was not understood"))
	}
	var windows []QuotaWindow
	noFigure := false
	for _, g := range answer.Command.Data.Groups {
		for _, b := range g.Buckets {
			if b.Disabled {
				continue // not metered
			}
			left := 0.0
			switch {
			case b.RemainingFraction != nil:
				left = *b.RemainingFraction
			case !answer.saysUsedUp(g.Name, b.Name):
				noFigure = true
				continue
			}
			period, ok := agyPeriods[b.Window]
			if !ok {
				period = periodOther
			}
			windows = append(windows, QuotaWindow{Period: period, Scope: label(g.Name), Detail: label(g.Description), RemainingPercent: remaining(100 - 100*left), ResetsAt: resetTime(b.ResetTime)})
		}
	}
	if noFigure && len(windows) == 0 {
		return quotaFailed(errors.New("Antigravity's limits have no figures"))
	}
	return quotaWindows(windows)
}

// saysUsedUp reports whether the answer's text gives a limit as 0%: the figure is optional in agy's JSON, so one of 0 may
// be left out there. The text has a line per limit: group, name, percent left and reset time, with tabs between them.
func (a agyAnswer) saysUsedUp(group, name string) bool {
	for line := range strings.Lines(a.Response) {
		if f := strings.Split(strings.TrimSpace(line), "\t"); len(f) >= 3 && f[0] == group && f[1] == name {
			return f[2] == "0%"
		}
	}
	return false
}

// grokUsageArgs ask Grok; signed out it says so, without opening a page.
var grokUsageArgs = []string{"usage", "--json"}

// grokUsageCommand is the line of grok --help for the usage command, which older versions do not have.
var grokUsageCommand = regexp.MustCompile(`(?m)^\s+usage\s`)

// grokNoPlan are the statuses of a login whose use Grok does not limit by a plan.
var grokNoPlan = []string{"managedByTeam", "apiKey", "modelEndpoint", "selfMetered", "noBillingData"}

// grokPeriods are the periods Grok names.
var grokPeriods = map[string]string{"weekly": periodWeek, "monthly": periodMonth}

// grokQuota asks Grok, which answers for its login itself.
func (c *Checker) grokQuota(ctx context.Context, dir string) quotaAnswer {
	const id = agentruntime.Grok
	bin, env, ok := c.locateACP(ctx, id)
	if !ok {
		return noQuota(ReasonNotFound)
	}
	cli := quotaCLI{bin, env, dir}
	if _, a := c.acpQuotaVersion(ctx, id, cli); a.reason != "" {
		return a
	}
	help, _, err := cli.run(ctx, nil, "--help")
	if err != nil {
		return quotaFailed(err)
	}
	if !grokUsageCommand.MatchString(help) {
		return noQuota(ReasonVersionUnsupported)
	}
	stdout, stderr, err := cli.run(ctx, nil, grokUsageArgs...)
	if err != nil {
		switch said := strings.ToLower(stderr); {
		case strings.Contains(said, "not signed in"):
			return noQuota(ReasonLoggedOut)
		case strings.Contains(said, "can't show your plan's usage"), strings.Contains(said, "can't report usage yet"):
			return noQuota(ReasonVersionUnsupported)
		}
		return quotaFailed(err)
	}
	return grokWindows(stdout)
}

// grokWindows reads grok usage --json: {status, plan, period, usedPercent, resetsAt}, any of which may be missing.
func grokWindows(stdout string) quotaAnswer {
	if strings.Contains(stdout, "managed by your team") {
		return noQuota(ReasonNoPlan)
	}
	var answer struct {
		Status      string   `json:"status"`
		Period      string   `json:"period"`
		UsedPercent *float64 `json:"usedPercent"`
		ResetsAt    string   `json:"resetsAt"`
	}
	switch err := json.Unmarshal([]byte(stdout), &answer); {
	case err == nil && answer.UsedPercent != nil:
		period, ok := grokPeriods[answer.Period]
		if !ok {
			period = periodOther
		}
		return quotaWindows([]QuotaWindow{{Period: period, RemainingPercent: remaining(*answer.UsedPercent), ResetsAt: resetTime(answer.ResetsAt)}})
	case err == nil && (answer.Status == "ok" || slices.Contains(grokNoPlan, answer.Status)):
		return noQuota(ReasonNoPlan)
	}
	return quotaFailed(errors.New("Grok's answer to usage --json was not understood"))
}
