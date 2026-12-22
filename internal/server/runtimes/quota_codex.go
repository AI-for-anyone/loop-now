package runtimes

import (
	"context"
	"errors"
	"os/exec"
	"strings"
	"time"

	"loop-now/internal/procgroup"
	"loop-now/internal/server/agentruntime"
	"loop-now/internal/server/codexcli"
	"loop-now/internal/server/executor/local/codexapp"
)

// codexQuotaClient is how the platform introduces itself to Codex, as it does for an Agent.
const codexQuotaClient = "loop-now"

// codexQuota asks a short-lived codex app-server for the login's limits (account/rateLimits/read); no thread is started.
func (c *Checker) codexQuota(ctx context.Context, dir string) quotaAnswer {
	bin, env, ok := c.locateCodex(ctx)
	if !ok {
		return noQuota(ReasonNotFound)
	}
	version, err := codexcli.Version(ctx, bin, env)
	if err != nil {
		return quotaFailed(err)
	}
	if rt, _ := agentruntime.ByID(agentruntime.Codex); !codexcli.AtLeast(version, rt.MinVersion) {
		return noQuota(ReasonVersionUnsupported)
	}
	if login, err := codexcli.LoginStatus(ctx, bin, env); err == nil {
		if !login.LoggedIn {
			return noQuota(ReasonLoggedOut)
		}
		if login.Method == "api_key" {
			return noQuota(ReasonNoPlan)
		}
	}
	limits, err := codexLimits(ctx, quotaCLI{bin, env, dir})
	if err != nil {
		return codexRefused(err)
	}
	return codexWindows(limits)
}

func codexLimits(ctx context.Context, cli quotaCLI) ([]codexapp.RateLimit, error) {
	cmd := exec.Command(cli.bin, "app-server")
	cmd.Env, cmd.Dir = cli.env, cli.dir
	procgroup.Configure(cmd)
	client, err := codexapp.Start(cmd, codexapp.Options{Kill: procgroup.Kill})
	if err != nil {
		return nil, errors.New("codex app-server could not be started")
	}
	_ = procgroup.Started(cmd)
	defer func() {
		_ = client.CloseStdin() // it exits when its input ends
		select {
		case <-client.Done():
		case <-ctx.Done():
		case <-time.After(2 * time.Second):
		}
		client.Kill() // it, or what it left running
		<-client.Done()
	}()
	if _, err := client.Initialize(ctx, codexQuotaClient, "1"); err != nil {
		return nil, err
	}
	return client.RateLimits(ctx)
}

// codexRefused tells why Codex gave no limits, from its error.
func codexRefused(err error) quotaAnswer {
	var rpc *codexapp.RPCError
	if !errors.As(err, &rpc) {
		return quotaFailed(err)
	}
	switch message := strings.ToLower(rpc.Message); {
	case strings.Contains(message, "chatgpt authentication required"), strings.Contains(string(rpc.Data), "usageUnavailable"):
		return noQuota(ReasonNoPlan) // logged in some other way, such as with a key or to another provider
	case strings.Contains(message, "authentication required"), strings.Contains(message, "401"):
		return noQuota(ReasonLoggedOut) // no login, or one its service has since ended
	}
	return quotaFailed(errors.New("codex app-server could not read the limits"))
}

func codexWindows(limits []codexapp.RateLimit) quotaAnswer {
	var windows []QuotaWindow
	for _, l := range limits {
		scope := l.Name
		if scope == "" && !l.Main {
			scope = l.ID
		}
		for _, w := range l.Windows {
			window := QuotaWindow{Period: codexPeriod(w.WindowDurationMins), Scope: label(scope), RemainingPercent: remaining(w.UsedPercent)}
			if w.ResetsAt != nil && *w.ResetsAt > 0 {
				t := time.Unix(*w.ResetsAt, 0).UTC()
				window.ResetsAt = &t
			}
			windows = append(windows, window)
		}
	}
	return quotaWindows(windows)
}

// codexPeriod goes by the window's length alone: which of a limit's two windows is the week differs between plans.
func codexPeriod(minutes *int64) string {
	if minutes == nil {
		return periodOther
	}
	const day = 24 * 60
	switch m := *minutes; {
	case m == 5*60:
		return periodFiveHours
	case m == 7*day:
		return periodWeek
	case m >= 28*day && m <= 31*day:
		return periodMonth
	}
	return periodOther
}
