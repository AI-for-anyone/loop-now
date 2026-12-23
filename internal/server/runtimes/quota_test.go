package runtimes_test

import (
	"context"
	"encoding/json"
	"math"
	"os"
	"reflect"
	"slices"
	"strings"
	"testing"
	"time"

	"loop-now/internal/server/agentruntime"
	"loop-now/internal/server/runtimes"
)

// The command lines each CLI is asked with, as the stand-ins see them.
const (
	claudeAsk    = "-p /usage --output-format stream-json --verbose --no-session-persistence --setting-sources  --tools "
	agyAsk       = "-p /usage --output-format json --print-timeout 20s"
	agyAskNewer  = "usage --output-format json"
	grokAsk      = "usage --json"
	codexAsk     = "app-server"
	claudeStatus = `{"loggedIn":true,"authMethod":"claude.ai","subscriptionType":"max"}`
)

// What each CLI answered on 2026-12-22 (Claude Code 2.1.354, Codex 0.179.0, Antigravity 1.5.20), shortened, with other
// figures and no account data. Grok 2.0.5 was not signed in there: its answer follows what others read from it.
const (
	claudeUsage = `{"type":"system","subtype":"init","model":"claude-opus-5-6","tools":[]}
{"type":"assistant","message":{"model":"<synthetic>","role":"assistant","type":"message","content":[{"type":"text","text":"You are currently using your subscription"}]},"local_command_run":{"command":"usage","args":""},"parent_tool_use_id":null,"usage_report":{"session":{"total_cost_usd":0},"rate_limits":{"limits":[
{"kind":"session","group":"session","percent":8,"resets_at":"2026-12-22T11:59:59.5+00:00","scope":null,"severity":"normal","is_active":false},
{"kind":"weekly_all","group":"weekly","percent":47.5,"resets_at":"2026-12-25T22:00:00+00:00","scope":null,"severity":"normal","is_active":false},
{"kind":"weekly_scoped","group":"weekly","percent":70,"resets_at":"2026-12-25T22:00:00+00:00","scope":{"model":{"display_name":"Fable"},"surface":null},"severity":"normal","is_active":true}
],"extra_usage":{"is_enabled":false}}}}
{"type":"result","subtype":"success","is_error":false,"num_turns":0,"total_cost_usd":0,"result":"You are currently using your subscription"}
`
	// claudeUsageNotFetched is what Claude Code 2.1.356 answered with no network: the rows are null, its text repeats the
	// percentages it knew before, and it ends as if all went well.
	claudeUsageNotFetched = `{"type":"system","subtype":"init","model":"claude-opus-5-6","tools":[]}
{"type":"assistant","message":{"model":"<synthetic>","role":"assistant","type":"message","content":[{"type":"text","text":"You are currently using your subscription to power your Claude Code usage\n\nCurrent week (all models): 48% used"}]},"local_command_run":{"command":"usage","args":""},"parent_tool_use_id":null,"usage_report":{"session":{"total_cost_usd":0},"rate_limits":{"limits":null,"extra_usage":{"is_enabled":false,"monthly_limit":null,"used_credits":null,"utilization":null,"currency":null}}}}
{"type":"result","subtype":"success","is_error":false,"num_turns":0,"total_cost_usd":0,"result":"You are currently using your subscription to power your Claude Code usage"}
`
	codexUsage = `{"ordinaryUsageAllowed":true,"rateLimits":{"limitId":"codex","limitName":null,"primary":{"usedPercent":21,"windowDurationMins":10080,"resetsAt":1798361443},"secondary":null,"credits":{"hasCredits":false},"planType":"pro"},
"rateLimitsByLimitId":{"codex":{"limitId":"codex","limitName":null,"primary":{"usedPercent":21,"windowDurationMins":10080,"resetsAt":1798361443},"secondary":null,"planType":"pro"}}}`
	agyUsage = `{"conversation_id":"","status":"SUCCESS","response":"Gemini Models\tWeekly Limit Remaining\t97%\t2026-12-27T02:36:05Z\n","num_turns":0,"command":{"name":"usage","data":{"description":"Within each group, models share a limit.","groups":[
{"name":"Gemini Models","description":"Models within this group: Gemini Neon, Gemini Carbon","buckets":[
{"id":"gemini-weekly","name":"Weekly Limit Remaining","window":"weekly","remaining_fraction":0.9678046703338623,"reset_time":"2026-12-27T02:36:05Z"},
{"id":"gemini-5h","name":"Five Hour Limit Remaining","window":"5h","remaining_fraction":0.5,"reset_time":"2026-12-22T11:45:44Z"}]},
{"name":"Claude and GPT models","description":"Models within this group: Claude Opus 5.5","buckets":[
{"id":"3p-weekly","name":"Weekly Limit Remaining","window":"weekly","remaining_fraction":0.25,"reset_time":"2026-12-26T16:21:01Z"},
{"id":"3p-5h","name":"Five Hour Limit Remaining","window":"5h","remaining_fraction":1,"reset_time":"1970-01-01T00:00:00Z"}]}]}}}`
	grokUsage = `{"status":"ok","plan":"SuperGrok","period":"weekly","usedPercent":12.5,"resetsAt":"2026-12-28T00:00:00Z"}`
	grokHelp  = "Usage: grok [OPTIONS] [PROMPT]... [COMMAND]\n\nCommands:\n  login        Sign in to Grok\n  models       List available models and exit\n  usage        Print your plan's usage limit\n"
)

// claudeAnswers takes the answer to /usage with line breaks inside its messages, which are one line each in the stream.
func claudeAnswers(usage string) map[string]fakeAnswer {
	usage = strings.NewReplacer("\n{\"kind\"", "{\"kind\"", "\n]", "]").Replace(usage)
	return map[string]fakeAnswer{"--version": {Stdout: "2.1.354 (Claude Code)\n"}, "auth status --json": {Stdout: claudeStatus}, claudeAsk: {Stdout: usage}}
}

func codexAnswers(limits string) map[string]fakeAnswer {
	return map[string]fakeAnswer{"--version": {Stdout: "codex-cli 0.179.0\n"}, "login status": {Stdout: "Logged in using ChatGPT\n"}, codexAsk: {RateLimits: limits}}
}

func grokAnswers(usage string) map[string]fakeAnswer {
	return map[string]fakeAnswer{"--version": {Stdout: "grok 2.0.5 (d7d7ffad0170) [unified]\n"}, "--help": {Stdout: grokHelp}, grokAsk: {Stdout: usage}}
}

func agyAnswers(version, usage string) map[string]fakeAnswer {
	return map[string]fakeAnswer{"--version": {Stdout: version + "\n"}, agyAsk: {Stdout: usage}, agyAskNewer: {Stdout: usage}}
}

func at(s string) *time.Time {
	v, err := time.Parse(time.RFC3339Nano, s)
	if err != nil {
		panic(err)
	}
	return &v
}

func words(s string) *string { return &s }

// window is one expected window; an empty scope, detail or reset is null.
func window(period, scope, detail string, left float64, resets string) runtimes.QuotaWindow {
	w := runtimes.QuotaWindow{Period: period, RemainingPercent: left}
	if scope != "" {
		w.Scope = words(scope)
	}
	if detail != "" {
		w.Detail = words(detail)
	}
	if resets != "" {
		w.ResetsAt = at(resets)
	}
	return w
}

func checkWindows(t *testing.T, q runtimes.Quota, want ...runtimes.QuotaWindow) {
	t.Helper()
	same := func(a, b runtimes.QuotaWindow) bool {
		text := func(x, y *string) bool { return (x == nil) == (y == nil) && (x == nil || *x == *y) }
		resets := (a.ResetsAt == nil) == (b.ResetsAt == nil) && (a.ResetsAt == nil || a.ResetsAt.Equal(*b.ResetsAt))
		return a.Period == b.Period && text(a.Scope, b.Scope) && text(a.Detail, b.Detail) && math.Abs(a.RemainingPercent-b.RemainingPercent) < 1e-9 && resets
	}
	if q.Reason != nil || q.ReadAt == nil || q.Reading || !slices.EqualFunc(q.Windows, want, same) {
		got, _ := json.MarshalIndent(q, "", " ")
		exp, _ := json.MarshalIndent(want, "", " ")
		t.Fatalf("%s: got %s\nwant windows %s", q.Runtime, got, exp)
	}
}

// checkReason checks an entry that has a reason and nothing else.
func checkReason(t *testing.T, q runtimes.Quota, reason string) {
	t.Helper()
	if q.Reason == nil || *q.Reason != reason || q.ReadAt != nil || len(q.Windows) != 0 || q.Windows == nil {
		b, _ := json.Marshal(q)
		t.Fatalf("%s: %s, want only the reason %s", q.Runtime, b, reason)
	}
}

// Every runtime that can tell its plan is listed, in the registry's order, installed or not; Pi and the local ACP
// commands are not. Before the first read has ended there is nothing but reading; then come the figures, what is LEFT,
// in each CLI's own order.
func TestQuotasOfEachCLI(t *testing.T) {
	w := newQuotaWorld(t)
	first := w.List(false)
	var ids []string
	for _, q := range first {
		ids = append(ids, q.Runtime)
		if !q.Reading || q.Reason != nil || q.ReadAt != nil || q.Windows == nil || len(q.Windows) != 0 {
			t.Errorf("before the first read has ended: %+v", q)
		}
	}
	if want := []string{agentruntime.ClaudeCode, agentruntime.Codex, agentruntime.Grok, agentruntime.Antigravity}; !slices.Equal(ids, want) {
		t.Fatalf("listed %v, want %v", ids, want)
	}
	got := w.settled(false)
	checkWindows(t, got["claude-code"], window("five_hours", "", "", 92, "2026-12-22T11:59:59.5Z"), window("week", "", "", 52.5, "2026-12-25T22:00:00Z"),
		window("week", "Fable", "", 30, "2026-12-25T22:00:00Z"))
	checkWindows(t, got["codex"], window("week", "", "", 79, "2026-12-27T08:50:43Z"))
	checkWindows(t, got["grok"], window("week", "", "", 87.5, "2026-12-28T00:00:00Z"))
	gemini, others := "Models within this group: Gemini Neon, Gemini Carbon", "Models within this group: Claude Opus 5.5"
	checkWindows(t, got["antigravity"], window("week", "Gemini Models", gemini, 96.78046703338623, "2026-12-27T02:36:05Z"),
		window("five_hours", "Gemini Models", gemini, 50, "2026-12-22T11:45:44Z"),
		window("week", "Claude and GPT models", others, 25, "2026-12-26T16:21:01Z"), window("five_hours", "Claude and GPT models", others, 100, ""))
	for id, q := range got {
		if !q.ReadAt.Equal(w.clock()) {
			t.Errorf("%s read at %v, want %v", id, q.ReadAt, w.clock())
		}
	}
	// Each was asked once, in an empty folder of its own that is gone afterwards.
	for args, f := range map[string]fakeCLI{claudeAsk: w.claude, codexAsk: w.codex, grokAsk: w.grok, agyAsk: w.agy} {
		runs := f.ran(args)
		if len(runs) != 1 {
			t.Fatalf("%q ran %d times: %+v", args, len(runs), f.starts())
		}
		if _, err := os.Stat(runs[0].Dir); runs[0].DirEntries != 0 || !os.IsNotExist(err) {
			t.Errorf("%q ran in %s with %d entries, and the folder is still there: %v", args, runs[0].Dir, runs[0].DirEntries, err)
		}
	}
	if left, _ := os.ReadDir(w.TempDir); len(left) != 0 {
		t.Errorf("left in the temporary folder: %v", left)
	}
	if runs := w.agy.ran(agyAsk); runs[0].NoAutoUpdate != "true" {
		t.Errorf("agy may update itself during a read: %+v", runs[0])
	}
}

// A CLI that is not there is not_found.
func TestQuotaNotFound(t *testing.T) {
	w := newQuotaWorld(t)
	w.Checker.ClaudeBin, w.Checker.CodexBin, w.Checker.GrokBin, w.Checker.AntigravityBin = "", "", "", ""
	got := w.settled(false)
	if len(got) != 4 {
		t.Fatalf("listed: %+v", got)
	}
	for _, q := range got {
		checkReason(t, q, "not_found")
	}
}

// answersWith is a CLI's usual answers with some of them replaced.
func answersWith(base map[string]fakeAnswer, args string, a fakeAnswer) map[string]fakeAnswer {
	base[args] = a
	return base
}

// Each answer of Claude Code that has no figures has its reason, and a version that has no structured report, or a
// login that is not there, is never asked: an old version could take /usage for a prompt.
func TestClaudeQuotaReasons(t *testing.T) {
	report := func(rateLimits string) string {
		return `{"type":"assistant","message":{"model":"<synthetic>"},"usage_report":{"rate_limits":` + rateLimits + `}}` + "\n"
	}
	for name, c := range map[string]struct {
		answers map[string]fakeAnswer
		reason  string
		asked   int
	}{
		"older than the report": {answersWith(claudeAnswers(claudeUsage), "--version", fakeAnswer{Stdout: "2.1.272 (Claude Code)"}), "version_unsupported", 0},
		"version unreadable":    {answersWith(claudeAnswers(claudeUsage), "--version", fakeAnswer{Exit: 1}), "read_failed", 0},
		"logged out":            {answersWith(claudeAnswers(claudeUsage), "auth status --json", fakeAnswer{Stdout: `{"loggedIn":false,"authMethod":"none"}`, Exit: 1}), "logged_out", 0},
		"an API key":            {claudeAnswers(`{"type":"assistant","message":{"model":"<synthetic>"}}` + "\n" + `{"type":"result","num_turns":0}`), "no_plan", 1},
		"no limits":             {claudeAnswers(report(`{"limits":[]}`)), "no_plan", 1},
		"limits null":           {claudeAnswers(claudeUsageNotFetched), "read_failed", 1},
		"limits missing":        {claudeAnswers(report(`{"extra_usage":{"is_enabled":false}}`)), "read_failed", 1},
		"could not get them":    {claudeAnswers(report(`null`)), "read_failed", 1},
		"rows without a figure": {claudeAnswers(report(`{"limits":[{"kind":"weekly_all"}]}`)), "read_failed", 1},
		"garbage":               {claudeAnswers("\x00\x01 not JSON\n"), "read_failed", 1},
		"nothing":               {claudeAnswers(""), "read_failed", 1},
		"it fails":              {answersWith(claudeAnswers(""), claudeAsk, fakeAnswer{Stderr: "boom", Exit: 1}), "read_failed", 1},
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			w := newQuotaWorld(t)
			w.claude.answers(c.answers)
			checkReason(t, w.settled(false)["claude-code"], c.reason)
			if n := len(w.claude.ran(claudeAsk)); n != c.asked {
				t.Fatalf("asked %d times, want %d", n, c.asked)
			}
		})
	}
}

// A window of an unknown kind is other, a used-up one 0 (also over 100 percent used), one without a reset time has
// none, and a scoped one without a label never passes for one that covers everything.
func TestClaudeQuotaWindows(t *testing.T) {
	w := newQuotaWorld(t)
	w.claude.answers(claudeAnswers(`{"type":"assistant","message":{"model":"<synthetic>"},"usage_report":{"rate_limits":{"limits":[
{"kind":"weekly_all","group":"weekly","percent":130,"resets_at":null},
{"kind":"daily_routines","group":"daily","percent":0,"resets_at":"2026-12-23T00:00:00Z","scope":{"surface":{"display_name":"Routines"}}},
{"kind":"weekly_new","group":"weekly","percent":40,"resets_at":"garbage"},
{"kind":"weekly_scoped","group":"weekly","percent":10,"scope":{"model":null}}]}}}`))
	checkWindows(t, w.settled(false)["claude-code"], window("week", "", "", 0, ""), window("other", "Routines", "", 100, "2026-12-23T00:00:00Z"),
		window("week", "", "", 60, ""), window("week", "weekly_scoped", "", 90, ""))
}

// A Claude Code that starts a turn of a model instead of answering is ended at once.
func TestClaudeQuotaStopsAModelTurn(t *testing.T) {
	w := newQuotaWorld(t)
	w.claude.answers(answersWith(claudeAnswers(""), claudeAsk,
		fakeAnswer{Stdout: `{"type":"assistant","message":{"model":"claude-opus-5-6","content":[]}}` + "\n", Hang: true}))
	start := time.Now()
	checkReason(t, w.settled(false)["claude-code"], "read_failed")
	if took := time.Since(start); took > 10*time.Second {
		t.Fatalf("it ran on for %v", took)
	}
	w.claude.allEnded()
}

// Codex: the length of a window says its period, never its place; a limit besides the main one has its own name.
func TestCodexQuotaWindows(t *testing.T) {
	w := newQuotaWorld(t)
	w.codex.answers(codexAnswers(`{"rateLimits":{"limitId":"codex","limitName":null,"primary":{"usedPercent":100,"windowDurationMins":300,"resetsAt":1798361443},"secondary":{"usedPercent":5,"windowDurationMins":10080,"resetsAt":null}},
"rateLimitsByLimitId":{"zeta":{"limitId":"zeta","limitName":null,"primary":{"usedPercent":1,"windowDurationMins":43200,"resetsAt":1798361443}},
"alpha":{"limitId":"alpha","limitName":"GPT-6 Spark","primary":{"usedPercent":2,"windowDurationMins":1440,"resetsAt":1798361443},"secondary":{"usedPercent":3,"windowDurationMins":null,"resetsAt":1798361443}},
"codex":{"limitId":"codex","limitName":null,"primary":{"usedPercent":100,"windowDurationMins":300,"resetsAt":1798361443},"secondary":{"usedPercent":5,"windowDurationMins":10080,"resetsAt":null}}}}`))
	reset := "2026-12-27T08:50:43Z"
	checkWindows(t, w.settled(false)["codex"], window("five_hours", "", "", 0, reset), window("week", "", "", 95, ""),
		window("other", "GPT-6 Spark", "", 98, reset), window("other", "GPT-6 Spark", "", 97, reset), window("month", "zeta", "", 99, reset))
}

func TestCodexQuotaReasons(t *testing.T) {
	refused := func(message string) map[string]fakeAnswer {
		b, _ := json.Marshal(map[string]any{"code": -32600, "message": message})
		return answersWith(codexAnswers("{}"), codexAsk, fakeAnswer{RateLimitsError: string(b)})
	}
	for name, c := range map[string]struct {
		answers map[string]fakeAnswer
		reason  string
		asked   int
	}{
		"too old":            {answersWith(codexAnswers(codexUsage), "--version", fakeAnswer{Stdout: "codex-cli 0.150.0"}), "version_unsupported", 0},
		"logged out":         {answersWith(codexAnswers(codexUsage), "login status", fakeAnswer{Stdout: "Not logged in\n", Exit: 1}), "logged_out", 0},
		"an API key":         {answersWith(codexAnswers(codexUsage), "login status", fakeAnswer{Stdout: "Logged in using an API key - sk-***\n"}), "no_plan", 0},
		"no windows":         {codexAnswers(`{"rateLimits":{"limitId":"codex","primary":null,"secondary":null},"rateLimitsByLimitId":null}`), "no_plan", 1},
		"needs a login":      {refused("codex account authentication required to read rate limits"), "logged_out", 1},
		"not a ChatGPT one":  {refused("chatgpt authentication required to read rate limits"), "no_plan", 1},
		"the login is over":  {refused("failed to fetch codex rate limits: unexpected status 401 Unauthorized"), "logged_out", 1},
		"the service fails":  {refused("failed to fetch codex rate limits: error sending request"), "read_failed", 1},
		"not understood":     {codexAnswers(`{"rateLimits":"none"}`), "read_failed", 1},
		"no app-server":      {answersWith(codexAnswers(""), codexAsk, fakeAnswer{Stderr: "boom", Exit: 1}), "read_failed", 1},
		"garbage, then ends": {answersWith(codexAnswers(""), codexAsk, fakeAnswer{Stdout: "not JSON\n"}), "read_failed", 1},
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			w := newQuotaWorld(t)
			w.codex.answers(c.answers)
			checkReason(t, w.settled(false)["codex"], c.reason)
			if n := len(w.codex.ran(codexAsk)); n != c.asked {
				t.Fatalf("asked %d times, want %d", n, c.asked)
			}
			w.codex.allEnded()
		})
	}
}

// Antigravity 1.5.22 and later has a command of its own for it, which never opens a sign-in page; it is asked even
// when the login is not known.
func TestAntigravityQuotaCommandPerVersion(t *testing.T) {
	for version, args := range map[string]string{"1.5.20": agyAsk, "1.5.21": agyAsk, "1.5.22": agyAskNewer, "1.6.0": agyAskNewer} {
		w := newQuotaWorld(t)
		w.agy.answers(agyAnswers(version, agyUsage))
		if version == "1.5.22" {
			w.setLogin("unknown")
		}
		if q := w.settled(false)["antigravity"]; len(q.Windows) != 4 {
			t.Fatalf("%s: %+v", version, q)
		}
		if n, all := len(w.agy.ran(args)), len(w.agy.starts()); n != 1 || all != 2 { // the other start is --version
			t.Fatalf("%s: %q ran %d times: %+v", version, args, n, w.agy.starts())
		}
	}
}

// A signed-out Antigravity is never started; one whose login is not known is not asked before 1.5.22, as that could
// open a sign-in page. Neither is kept: as soon as the login conclusion changes, the next call reads it.
func TestAntigravityQuotaAsksOnlyWhenLoggedIn(t *testing.T) {
	w := newQuotaWorld(t)
	w.setLogin("logged_out")
	checkReason(t, w.settled(false)["antigravity"], "logged_out")
	checkReason(t, w.settled(true)["antigravity"], "logged_out")
	if s := w.agy.starts(); len(s) != 0 {
		t.Fatalf("a signed-out agy was started: %+v", s)
	}
	w.setLogin("unknown")
	checkReason(t, w.settled(false)["antigravity"], "login_unknown")
	for range 5 { // with the same conclusion it is not looked at again, so a caller waiting for reading to end gets there
		if q := byRuntime(w.List(false))["antigravity"]; q.Reading {
			t.Fatalf("read again though nothing changed: %+v", q)
		}
	}
	if n := len(w.agy.ran(agyAsk)); n != 0 {
		t.Fatalf("asked with the login unknown: %+v", w.agy.starts())
	}
	w.setLogin("logged_in")
	if q := w.settled(false)["antigravity"]; len(q.Windows) != 4 {
		t.Fatalf("after the login was settled: %+v", q)
	}
}

// Right after start-up there is no conclusion yet: the read waits for the first one instead of answering that the
// login is not known.
func TestAntigravityQuotaWaitsForTheFirstConclusion(t *testing.T) {
	w := newQuotaWorld(t)
	w.setLogin("")
	w.List(false)
	time.Sleep(300 * time.Millisecond)
	if q := byRuntime(w.List(false))["antigravity"]; !q.Reading {
		t.Fatalf("it did not wait: %+v", q)
	}
	w.setLogin("logged_in")
	if q := w.settled(false)["antigravity"]; len(q.Windows) != 4 {
		t.Fatalf("after the first conclusion: %+v", q)
	}
	none := newQuotaWorld(t)
	none.setLogin("")
	none.Timeout = 6 * time.Second
	checkReason(t, none.settled(false)["antigravity"], "login_unknown")
	if s := none.agy.ran(agyAsk); len(s) != 0 {
		t.Fatalf("asked without a conclusion: %+v", s)
	}
}

func TestAntigravityQuotaAnswers(t *testing.T) {
	usage := func(response, buckets string) string {
		b, _ := json.Marshal(response)
		return `{"status":"SUCCESS","response":` + string(b) + `,"command":{"name":"usage","data":{"groups":[{"name":"Gemini Models","buckets":[` + buckets + `]}]}}}`
	}
	for name, c := range map[string]struct {
		answer fakeAnswer
		reason string
		want   []runtimes.QuotaWindow
	}{
		// agy's JSON may leave out a figure of 0 (its fields are optional); its text then says 0%.
		"used up": {fakeAnswer{Stdout: usage("Gemini Models\tWeekly Limit Remaining\t0%\t2026-12-27T02:36:05Z\nGemini Models\tFive Hour Limit Remaining\t40%\t2026-12-22T11:45:44Z\n",
			`{"id":"w","name":"Weekly Limit Remaining","window":"weekly","reset_time":"2026-12-27T02:36:05Z"},{"id":"h","name":"Five Hour Limit Remaining","window":"5h","remaining_fraction":0.4}`)}, "",
			[]runtimes.QuotaWindow{window("week", "Gemini Models", "", 0, "2026-12-27T02:36:05Z"), window("five_hours", "Gemini Models", "", 40, "")}},
		"no figure anywhere": {fakeAnswer{Stdout: usage("", `{"id":"w","name":"Weekly Limit Remaining","window":"weekly"}`)}, "read_failed", nil},
		"not metered": {fakeAnswer{Stdout: usage("", `{"id":"w","window":"weekly","disabled":true,"remaining_fraction":1},{"id":"m","window":"monthly","remaining_fraction":0.5},{"id":"d","window":"daily","remaining_fraction":0.1}`)}, "",
			[]runtimes.QuotaWindow{window("month", "Gemini Models", "", 50, ""), window("other", "Gemini Models", "", 10, "")}},
		"no groups":          {fakeAnswer{Stdout: `{"status":"SUCCESS","response":"","command":{"name":"usage","data":{}}}`}, "no_plan", nil},
		"a turn of a model":  {fakeAnswer{Stdout: `{"status":"SUCCESS","response":"/usage shows ...","num_turns":1}`}, "read_failed", nil},
		"an error":           {fakeAnswer{Stdout: `{"status":"ERROR","error":"quota service unavailable"}`, Exit: 1}, "read_failed", nil},
		"no summary (newer)": {fakeAnswer{Stderr: "Error: no quota summary is available for this account\n", Exit: 1}, "no_plan", nil},
		// The kept conclusion said logged in, and the login has ended since.
		"wants a sign-in": {fakeAnswer{Stderr: "Authentication required. Please visit the URL to sign in\n", Exit: 1}, "logged_out", nil},
		"garbage":         {fakeAnswer{Stdout: "<html>"}, "read_failed", nil},
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			w := newQuotaWorld(t)
			w.agy.answers(answersWith(agyAnswers("1.5.20", ""), agyAsk, c.answer))
			q := w.settled(false)["antigravity"]
			if c.reason != "" {
				checkReason(t, q, c.reason)
				return
			}
			checkWindows(t, q, c.want...)
		})
	}
	// The newer command cannot open a sign-in page, so it is asked with the login unknown, and says it then.
	w := newQuotaWorld(t)
	w.setLogin("unknown")
	w.agy.answers(answersWith(agyAnswers("1.5.22", ""), agyAskNewer, fakeAnswer{Stderr: "Please sign in to view account usage.\n", Exit: 1}))
	checkReason(t, w.settled(false)["antigravity"], "logged_out")
	// Below the oldest version Loop Now supports.
	old := newQuotaWorld(t)
	old.agy.answers(agyAnswers("1.5.13", agyUsage))
	checkReason(t, old.settled(false)["antigravity"], "version_unsupported")
	if s := old.agy.ran(agyAsk); len(s) != 0 {
		t.Fatalf("asked an unsupported version: %+v", s)
	}
}

func TestGrokQuotaAnswers(t *testing.T) {
	for name, c := range map[string]struct {
		answers map[string]fakeAnswer
		reason  string
		want    []runtimes.QuotaWindow
		asked   int
	}{
		"monthly, used up":  {grokAnswers(`{"status":"ok","plan":null,"period":"monthly","usedPercent":104,"resetsAt":null}`), "", []runtimes.QuotaWindow{window("month", "", "", 0, "")}, 1},
		"no period":         {grokAnswers(`{"usedPercent":0}`), "", []runtimes.QuotaWindow{window("other", "", "", 100, "")}, 1},
		"no figure":         {grokAnswers(`{"status":"ok","plan":"Free"}`), "no_plan", nil, 1},
		"an API key":        {grokAnswers(`{"status":"apiKey"}`), "no_plan", nil, 1},
		"a team":            {grokAnswers("Usage limits are managed by your team.\n"), "no_plan", nil, 1},
		"another status":    {grokAnswers(`{"status":"somethingNew"}`), "read_failed", nil, 1},
		"garbage":           {grokAnswers("[]"), "read_failed", nil, 1},
		"not signed in":     {answersWith(grokAnswers(""), grokAsk, fakeAnswer{Stderr: "Error: Not signed in. To authenticate without a browser, run:\n  grok login --device-code\n", Exit: 1}), "logged_out", nil, 1},
		"it fails":          {answersWith(grokAnswers(""), grokAsk, fakeAnswer{Stderr: "Error: timed out reading usage\n", Exit: 1}), "read_failed", nil, 1},
		"not in this grok":  {answersWith(grokAnswers(""), grokAsk, fakeAnswer{Stderr: "Error: `grok usage` can't show your plan's usage here yet. Run /usage inside grok instead.\n", Exit: 1}), "version_unsupported", nil, 1},
		"no such command":   {answersWith(grokAnswers(grokUsage), "--help", fakeAnswer{Stdout: strings.ReplaceAll(grokHelp, "  usage ", "  other ")}), "version_unsupported", nil, 0},
		"below the minimum": {answersWith(grokAnswers(grokUsage), "--version", fakeAnswer{Stdout: "grok 1.0.80"}), "version_unsupported", nil, 0},
	} {
		t.Run(name, func(t *testing.T) {
			t.Parallel()
			w := newQuotaWorld(t)
			w.grok.answers(c.answers)
			q := w.settled(false)["grok"]
			if n := len(w.grok.ran(grokAsk)); n != c.asked {
				t.Fatalf("asked %d times, want %d", n, c.asked)
			}
			if c.reason != "" {
				checkReason(t, q, c.reason)
				return
			}
			checkWindows(t, q, c.want...)
		})
	}
}

// A result is kept for 5 minutes, and against refresh for 30 seconds; an old one is answered at once while the CLI is
// asked again.
func TestQuotasAreKept(t *testing.T) {
	w := newQuotaWorld(t)
	asked := func(n int) {
		t.Helper()
		for args, f := range map[string]fakeCLI{claudeAsk: w.claude, codexAsk: w.codex, grokAsk: w.grok, agyAsk: w.agy} {
			if got := len(f.ran(args)); got != n {
				t.Fatalf("%q ran %d times, want %d", args, got, n)
			}
		}
	}
	w.settled(false)
	w.advance(29 * time.Second)
	w.settled(true)
	asked(1)
	w.advance(time.Second)
	w.settled(true)
	asked(2)
	w.advance(5*time.Minute - time.Second)
	w.settled(false)
	asked(2)
	readAt := w.clock().Add(-(5*time.Minute - time.Second))
	w.claude.answers(claudeAnswers(strings.ReplaceAll(claudeUsage, `"percent":47.5`, `"percent":60`)))
	w.advance(time.Second)
	old := byRuntime(w.List(false))["claude-code"]
	if !old.Reading || old.Reason != nil || !old.ReadAt.Equal(readAt) || len(old.Windows) != 3 || old.Windows[1].RemainingPercent != 52.5 {
		t.Fatalf("while it is read again the values are those of the read before: %+v", old)
	}
	if q := w.settled(false)["claude-code"]; !q.ReadAt.Equal(w.clock()) || q.Windows[1].RemainingPercent != 40 {
		t.Fatalf("the new figures: %+v", q)
	}
	asked(3)
}

// After a read that failed the figures of the one before stay, with their time; any other reason clears them.
func TestQuotaAfterAFailedRead(t *testing.T) {
	w := newQuotaWorld(t)
	w.settled(false)
	readAt := w.clock()
	w.claude.answers(claudeAnswers("garbage"))
	w.advance(time.Hour)
	q := w.settled(false)["claude-code"]
	if q.Reason == nil || *q.Reason != "read_failed" || !q.ReadAt.Equal(readAt) || len(q.Windows) != 3 {
		t.Fatalf("after a failed read: %+v", q)
	}
	w.claude.answers(answersWith(claudeAnswers(claudeUsage), "auth status --json", fakeAnswer{Stdout: `{"loggedIn":false}`, Exit: 1}))
	w.advance(time.Hour)
	checkReason(t, w.settled(false)["claude-code"], "logged_out")
	w.claude.answers(claudeAnswers(claudeUsage))
	w.advance(time.Hour)
	if q := w.settled(false)["claude-code"]; q.Reason != nil || len(q.Windows) != 3 {
		t.Fatalf("once it works again: %+v", q)
	}
}

// A Claude Code that could not fetch its figures this time leaves the ones read before, with their time, until a read
// gets them again.
func TestClaudeQuotaStaysWhenItCouldNotBeFetched(t *testing.T) {
	w := newQuotaWorld(t)
	before := w.settled(false)["claude-code"]
	checkWindows(t, before, window("five_hours", "", "", 92, "2026-12-22T11:59:59.5Z"), window("week", "", "", 52.5, "2026-12-25T22:00:00Z"),
		window("week", "Fable", "", 30, "2026-12-25T22:00:00Z"))
	w.claude.answers(claudeAnswers(claudeUsageNotFetched))
	w.advance(time.Minute)
	kept := w.settled(true)["claude-code"]
	if kept.Reason == nil || *kept.Reason != "read_failed" {
		t.Fatalf("after an answer without figures: %+v", kept)
	}
	if n := len(w.claude.ran(claudeAsk)); n != 2 {
		t.Fatalf("asked %d times, want 2", n)
	}
	kept.Reason = nil
	if !reflect.DeepEqual(kept, before) {
		t.Fatalf("the figures read before: got %+v, want %+v", kept, before)
	}
	w.claude.answers(claudeAnswers(claudeUsage))
	w.advance(time.Minute)
	if q := w.settled(true)["claude-code"]; q.Reason != nil || len(q.Windows) != 3 || !q.ReadAt.Equal(w.clock()) {
		t.Fatalf("once they can be fetched again: %+v", q)
	}
}

// However many ask at once, a CLI runs once at a time, and nobody waits for it: also not for one that hangs, which
// hides none of the others and is ended, with the processes it started, when its time is up.
func TestQuotaOfACLIThatHangs(t *testing.T) {
	w := newQuotaWorld(t)
	w.Timeout = 5 * time.Second
	hang := fakeAnswer{Hang: true}
	w.claude.answers(answersWith(claudeAnswers(""), claudeAsk, hang))
	w.codex.answers(answersWith(codexAnswers(""), codexAsk, hang))
	w.grok.answers(answersWith(grokAnswers(""), "--version", hang))
	start := time.Now()
	done := make(chan struct{})
	for range 8 {
		go func() { w.List(true); done <- struct{}{} }()
	}
	for range 8 {
		<-done
	}
	if took := time.Since(start); took > time.Second {
		t.Fatalf("a call waited for a CLI: %v", took)
	}
	for ; ; time.Sleep(10 * time.Millisecond) {
		if q := byRuntime(w.List(false)); !q["antigravity"].Reading {
			if len(q["antigravity"].Windows) != 4 || !q["claude-code"].Reading {
				t.Fatalf("the others while one hangs: %+v", q)
			}
			break
		}
		if time.Since(start) > 20*time.Second {
			t.Fatal("antigravity was not read")
		}
	}
	got := w.settled(false)
	for _, id := range []string{"claude-code", "codex", "grok"} {
		checkReason(t, got[id], "read_failed")
	}
	if n := len(w.claude.ran(claudeAsk)) + len(w.codex.ran(codexAsk)) + len(w.agy.ran(agyAsk)); n != 3 {
		t.Fatalf("the three ran %d times", n)
	}
	for _, f := range []fakeCLI{w.claude, w.codex, w.grok} {
		f.allEnded()
	}
}

// What a CLI leaves running after its answer ends with the read.
func TestQuotaLeavesNoProcess(t *testing.T) {
	w := newQuotaWorld(t)
	w.agy.answers(answersWith(agyAnswers("1.5.20", ""), agyAsk, fakeAnswer{Stdout: agyUsage, LeaveChild: true}))
	if q := w.settled(false)["antigravity"]; len(q.Windows) != 4 {
		t.Fatalf("its answer counts: %+v", q)
	}
	w.agy.allEnded()
}

// Shutting down ends the reads under way, whose processes are gone when Close returns, and no other starts.
func TestQuotasClose(t *testing.T) {
	w := newQuotaWorld(t)
	w.claude.answers(answersWith(claudeAnswers(""), claudeAsk, fakeAnswer{Hang: true}))
	w.List(false)
	for deadline := time.Now().Add(20 * time.Second); len(w.claude.ran("stay")) == 0; time.Sleep(10 * time.Millisecond) {
		if time.Now().After(deadline) {
			t.Fatalf("claude was not asked: %+v", w.claude.starts())
		}
	}
	start := time.Now()
	w.Close(context.Background())
	if took := time.Since(start); took > 5*time.Second {
		t.Fatalf("closing took %v", took)
	}
	w.claude.allEnded()
	w.advance(time.Hour)
	starts := len(w.agy.starts())
	for _, q := range w.List(true) {
		if q.Reading {
			t.Errorf("a read started after Close: %+v", q)
		}
	}
	if n := len(w.agy.starts()); n != starts {
		t.Errorf("a CLI was started after Close")
	}
}
