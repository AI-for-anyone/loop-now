package runtimes

import (
	"context"
	"log/slog"
	"math"
	"os"
	"path/filepath"
	"sync"
	"time"

	"loop-now/internal/server/agentruntime"
)

const (
	// quotaMaxAge is how long a CLI's figures count as current: a call after that has the CLI asked again.
	quotaMaxAge = 5 * time.Minute
	// quotaMinAge is how long they are kept even when a call wants them read again.
	quotaMinAge = 30 * time.Second
	// quotaTimeout ends a read of one CLI, with every process it started.
	quotaTimeout = 30 * time.Second
	// quotaFolderPrefix starts the name of the empty temporary folder a CLI is asked in, so that no project's settings,
	// hooks or instructions load.
	quotaFolderPrefix = "loop-now-quota-"
)

// Reasons why a CLI gives no figures, besides ReasonNotFound and ReasonVersionUnsupported.
const (
	ReasonLoggedOut    = "logged_out"
	ReasonLoginUnknown = "login_unknown"
	// ReasonNoPlan: the CLI answered, but its login has no plan with limits (such as an API key).
	ReasonNoPlan     = "no_plan"
	ReasonReadFailed = "read_failed"
)

// Periods of a quota window.
const (
	periodFiveHours = "five_hours"
	periodWeek      = "week"
	periodMonth     = "month"
	periodOther     = "other"
)

// Quota corresponds to RuntimeQuota in the OpenAPI spec: what is left of the plan a runtime's CLI is logged in with.
type Quota struct {
	Runtime string        `json:"runtime"`
	Reading bool          `json:"reading"`
	Reason  *string       `json:"reason"`
	ReadAt  *time.Time    `json:"readAt"`
	Windows []QuotaWindow `json:"windows"`
}

// QuotaWindow corresponds to RuntimeQuotaWindow in the OpenAPI spec: one limit, with what is LEFT of it.
type QuotaWindow struct {
	Period           string     `json:"period"`
	Scope            *string    `json:"scope"`
	Detail           *string    `json:"detail"`
	RemainingPercent float64    `json:"remainingPercent"`
	ResetsAt         *time.Time `json:"resetsAt"`
}

// Quotas reads how much of each CLI's plan is left (GET /runtime-quotas), only by running the CLI's own usage command
// with the executable and environment of the status check: it reads no credentials, calls no service itself, and a read
// uses nothing of the plan. The figures stay in memory and out of the log.
type Quotas struct {
	Checker *Checker
	Log     *slog.Logger
	// TempDir replaces the system's temporary folder, Timeout quotaTimeout and Now the clock (for tests).
	TempDir string
	Timeout time.Duration
	Now     func() time.Time

	mu      sync.Mutex
	entries map[string]*quotaEntry
	// ctx is the reads' own: they outlive the request that started them and end with Close.
	ctx     context.Context
	cancel  context.CancelFunc
	closed  bool
	reading sync.WaitGroup
}

// quotaEntry is what is known of one CLI's plan.
type quotaEntry struct {
	reading bool
	endedAt time.Time // of the last read; zero before the first
	reason  string
	readAt  time.Time // when windows were read
	windows []QuotaWindow
	// heldBack: the CLI was not asked because of its kept login conclusion, which was login.
	heldBack bool
	login    string
}

// quotaCLI is a CLI to ask: its executable, its environment and the empty folder it runs in.
type quotaCLI struct {
	bin string
	env []string
	dir string
}

// quotaAnswer is the outcome of asking a CLI: windows, or the reason there are none.
type quotaAnswer struct {
	windows []QuotaWindow
	reason  string
	// err says what went wrong, in words of the platform's own: a CLI's output may name the account.
	err error
	// heldBack and login are quotaEntry's.
	heldBack bool
	login    string
}

func noQuota(reason string) quotaAnswer { return quotaAnswer{reason: reason} }
func quotaFailed(err error) quotaAnswer { return quotaAnswer{reason: ReasonReadFailed, err: err} }
func heldBack(reason, l string) quotaAnswer {
	return quotaAnswer{reason: reason, heldBack: true, login: l}
}

// quotaWindows is the answer of a CLI that listed its limits: a list without any is a login without a plan.
func quotaWindows(windows []QuotaWindow) quotaAnswer {
	if len(windows) == 0 {
		return noQuota(ReasonNoPlan)
	}
	return quotaAnswer{windows: windows}
}

// quotaReaders ask each built-in runtime's CLI that can tell its plan; dir is an empty folder to run it in.
var quotaReaders = map[string]func(c *Checker, ctx context.Context, dir string) quotaAnswer{
	agentruntime.ClaudeCode:  (*Checker).claudeQuota,
	agentruntime.Codex:       (*Checker).codexQuota,
	agentruntime.Grok:        (*Checker).grokQuota,
	agentruntime.Antigravity: (*Checker).antigravityQuota,
}

func (q *Quotas) now() time.Time {
	if q.Now != nil {
		return q.Now()
	}
	return time.Now()
}

// List returns at once what is known of each CLI's plan, in the registry's order, and starts a read of each one that is
// due: not read yet, or last read quotaMaxAge ago (quotaMinAge with refresh). One read of a CLI runs at a time.
func (q *Quotas) List(refresh bool) []Quota {
	maxAge := quotaMaxAge
	if refresh {
		maxAge = quotaMinAge
	}
	q.mu.Lock()
	defer q.mu.Unlock()
	if q.entries == nil {
		q.entries = map[string]*quotaEntry{}
	}
	out := []Quota{}
	for _, rt := range agentruntime.All() {
		if quotaReaders[rt.ID] == nil {
			continue
		}
		e := q.entries[rt.ID]
		if e == nil {
			e = &quotaEntry{}
			q.entries[rt.ID] = e
		}
		if !q.closed && !e.reading && q.due(rt.ID, e, maxAge) {
			if q.ctx == nil {
				q.ctx, q.cancel = context.WithCancel(context.Background())
			}
			ctx := q.ctx
			e.reading = true
			q.reading.Go(func() { q.read(ctx, rt.ID, e) })
		}
		out = append(out, e.quota(rt.ID))
	}
	return out
}

// due reports whether a CLI is to be asked. One that was held back because of its login conclusion was not read at all:
// it is looked at again as soon as the conclusion is another.
func (q *Quotas) due(id string, e *quotaEntry, maxAge time.Duration) bool {
	if e.endedAt.IsZero() || q.now().Sub(e.endedAt) >= maxAge {
		return true
	}
	return e.heldBack && q.Checker.ACPLogin != nil && q.Checker.ACPLogin(id) != e.login
}

// read asks one CLI and keeps its answer. A failed read leaves the figures of the one before, with their time; every
// other reason clears them.
func (q *Quotas) read(ctx context.Context, id string, e *quotaEntry) {
	timeout := q.Timeout
	if timeout <= 0 {
		timeout = quotaTimeout
	}
	ctx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()
	a := q.ask(ctx, id)
	if a.err != nil && q.Log != nil && context.Cause(ctx) != context.Canceled {
		q.Log.Warn("could not read how much of a CLI's plan is left", "runtime", id, "err", a.err)
	}
	q.mu.Lock()
	defer q.mu.Unlock()
	now := q.now().UTC()
	e.reading, e.endedAt, e.reason, e.heldBack, e.login = false, now, a.reason, a.heldBack, a.login
	switch a.reason {
	case ReasonReadFailed:
	case "":
		e.readAt, e.windows = now, a.windows
	default:
		e.readAt, e.windows = time.Time{}, nil
	}
}

// ask runs a CLI's reader in an empty folder that is removed afterwards.
func (q *Quotas) ask(ctx context.Context, id string) quotaAnswer {
	dir, err := os.MkdirTemp(q.TempDir, quotaFolderPrefix)
	if err != nil {
		return quotaFailed(err)
	}
	defer os.RemoveAll(dir)
	// The CLI sees the folder by its real path (on macOS the temporary folder is behind a symlink).
	if real, err := filepath.EvalSymlinks(dir); err == nil {
		dir = real
	}
	return quotaReaders[id](q.Checker, ctx, dir)
}

func (e *quotaEntry) quota(id string) Quota {
	out := Quota{Runtime: id, Reading: e.reading, Windows: append([]QuotaWindow{}, e.windows...)}
	if e.reason != "" {
		reason := e.reason
		out.Reason = &reason
	}
	if len(e.windows) > 0 {
		readAt := e.readAt
		out.ReadAt = &readAt
	}
	return out
}

// Close ends the reads under way and waits until their processes are gone, or until ctx ends; no other starts.
func (q *Quotas) Close(ctx context.Context) {
	q.mu.Lock()
	q.closed = true
	if q.cancel != nil {
		q.cancel()
	}
	q.mu.Unlock()
	ended := make(chan struct{})
	go func() { q.reading.Wait(); close(ended) }()
	select {
	case <-ended:
	case <-ctx.Done():
	}
}

// remaining is what is left in percent, given the percent used.
func remaining(used float64) float64 { return math.Min(100, math.Max(0, 100-used)) }

// resetTime reads an RFC 3339 time; nil when there is none (Antigravity writes 1970-01-01 then).
func resetTime(s string) *time.Time {
	t, err := time.Parse(time.RFC3339, s)
	if err != nil || t.Unix() <= 0 {
		return nil
	}
	t = t.UTC()
	return &t
}

// label is a CLI's own words, nil when it gives none.
func label(s string) *string {
	if s == "" {
		return nil
	}
	return &s
}
