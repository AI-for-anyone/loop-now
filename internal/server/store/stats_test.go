package store_test

import (
	"context"
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"math"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"

	"loop-now/internal/server/store"
	"loop-now/internal/testutil/sqlitetest"
)

type statsSeed struct {
	t    *testing.T
	s    *store.Store
	base time.Time
}

func (e statsSeed) at(d time.Duration) time.Time { return e.base.Add(d) }

// run inserts a normal run that was dispatched at queued; running and ended are
// offsets from queued (negative: unset).
func (e statsSeed) run(agent uuid.UUID, origin, status string, queued, running, ended time.Duration, endReason, errorCode *string, trigger, sleep *uuid.UUID) uuid.UUID {
	e.t.Helper()
	id := uuid.New()
	opt := func(d time.Duration) *time.Time {
		if d < 0 {
			return nil
		}
		v := e.at(queued + d)
		return &v
	}
	mustExec(e.t, e.s, `INSERT INTO runs(id,agent_id,user_message_id,config_version,priority,queue_seq,status,origin,end_reason,error_code,queued_at,started_at,running_at,ended_at,trigger_inbox_message_id,wake_sleep_id)
		VALUES($1,$2,$3,1,1,(SELECT coalesce(max(queue_seq),0)+1 FROM runs),$4,$5,$6,$7,$8,$8,$9,$10,$11,$12)`, id, agent, uuid.New(), status, origin, endReason, errorCode, e.at(queued), opt(running), opt(ended), trigger, sleep)
	return id
}

func (e statsSeed) turn(task, runtime uuid.UUID, origin, status string, queued, ended time.Duration, errorCode *string, sleep *uuid.UUID) uuid.UUID {
	e.t.Helper()
	id := uuid.New()
	mustExec(e.t, e.s, `INSERT INTO task_turns(id,task_id,runtime_id,user_message_id,assistant_message_id,queue_seq,status,origin,text,error_code,queued_at,started_at,ended_at,wake_sleep_id)
		VALUES($1,$2,$3,$4,$5,(SELECT coalesce(max(queue_seq),0)+1 FROM task_turns),$6,$7,'',$8,$9,$9,$10,$11)`, id, task, runtime, uuid.New(), uuid.New(), status, origin, errorCode, e.at(queued), e.at(queued+ended), sleep)
	return id
}

// usage inserts a usage record of one model call, as Pi records it.
func (e statsSeed) usage(agent uuid.UUID, at time.Duration, kind string, run, task, turn *uuid.UUID, input, output, cacheRead, cacheWrite int64) {
	e.t.Helper()
	calls, context := int64(1), input+cacheRead+cacheWrite
	e.usageCalls(agent, at, kind, run, task, turn, input, output, cacheRead, cacheWrite, &calls, &context)
}

// usageCalls inserts a usage record that covers calls model calls sent context in all (both nil: unknown).
func (e statsSeed) usageCalls(agent uuid.UUID, at time.Duration, kind string, run, task, turn *uuid.UUID, input, output, cacheRead, cacheWrite int64, calls, context *int64) {
	e.t.Helper()
	mustExec(e.t, e.s, `INSERT INTO usage_records(id,at,agent_id,run_id,task_id,task_turn_id,kind,provider,model,input,output,cache_read,cache_write,calls,call_context)
		VALUES($1,$2,$3,$4,$5,$6,$7,'anthropic','claude-x',$8,$9,$10,$11,$12,$13)`, uuid.New(), e.at(at), agent, run, task, turn, kind, input, output, cacheRead, cacheWrite, calls, context)
}

func (e statsSeed) event(agent uuid.UUID, at time.Duration, typ string, data map[string]any) {
	e.t.Helper()
	raw, _ := json.Marshal(data)
	mustExec(e.t, e.s, `INSERT INTO lifecycle_events(id,at,agent_id,type,data) VALUES($1,$2,$3,$4,$5)`, uuid.New(), e.at(at), agent, typ, json.RawMessage(raw))
}

func (e statsSeed) message(from uuid.UUID, to *uuid.UUID, at time.Duration, text string) uuid.UUID {
	e.t.Helper()
	id := uuid.New()
	toKind, whenBusy := "console", (*string)(nil)
	if to != nil {
		q := "queue"
		toKind, whenBusy = "agent", &q
	}
	mustExec(e.t, e.s, `INSERT INTO inbox_messages(id,thread_id,from_kind,from_agent_id,to_kind,to_agent_id,text,when_busy,created_at) VALUES($1,$1,'agent',$2,$3,$4,$5,$6,$7)`,
		id, from, toKind, to, text, whenBusy, e.at(at))
	return id
}

// question inserts a question to the console; answered < 0 leaves it open.
func (e statsSeed) question(from uuid.UUID, at time.Duration, text string, answered time.Duration, expires time.Time) uuid.UUID {
	e.t.Helper()
	id := e.message(from, nil, at, text)
	state, answeredAt := "open", (*time.Time)(nil)
	if answered >= 0 {
		v := e.at(at + answered)
		state, answeredAt = "answered", &v
	}
	mustExec(e.t, e.s, `INSERT INTO inbox_questions(message_id,options,expires_at,state,answered_at) VALUES($1,'[]',$2,$3,$4)`, id, expires, state, answeredAt)
	return id
}

func strp(s string) *string { return &s }

func near(got *float64, want float64) bool { return got != nil && math.Abs(*got-want) < 1e-6 }

// The stats report attributes tokens to what triggered each run, takes wait
// percentiles over console runs (queue time included), and lists pending
// questions regardless of the window. Deleted Agents contribute only to token statistics.
func TestStatsAttributionWaitAndPendingQuestions(t *testing.T) {
	s := sqlitetest.NewStore(t)
	ctx := context.Background()
	dc, err := s.EnsureDefaults(ctx, "org", "project")
	if err != nil {
		t.Fatal(err)
	}
	agent := func(name string) uuid.UUID {
		a, err := s.CreateAgent(ctx, store.ProjectScope(dc.Project.ID), name, "anthropic", "claude-x", "")
		if err != nil {
			t.Fatal(err)
		}
		return a.ID
	}
	A, B, D := agent("alpha"), agent("beta"), agent("gone")
	e := statsSeed{t: t, s: s, base: time.Date(2026, 1, 5, 0, 0, 0, 0, time.UTC)}
	h := time.Hour
	sec := time.Second

	// One task with an instance of B.
	task, runtime := uuid.New(), uuid.New()
	doc, _ := json.Marshal(map[string]any{"view": map[string]any{"task": map[string]any{"status": "running", "version": 1}}})
	mustExec(t, s, `INSERT INTO task_records(id,project_id,status,document,version) VALUES($1,$2,'running',json_set($3,'$.view.task.number',(SELECT coalesce(max(number),0)+1 FROM task_records WHERE project_id=$2)),1)`, task, dc.Project.ID, json.RawMessage(doc))
	snapshot := []byte(`{}`)
	mustExec(t, s, `INSERT INTO task_instances(id,task_id,agent_id,agent_name,snapshot,snapshot_sha) VALUES($1,$2,$3,'beta',$4,$5)`, runtime, task, B, snapshot, fmt.Sprintf("%x", sha256.Sum256(snapshot)))
	sleep, timer := uuid.New(), uuid.New()
	mustExec(t, s, `INSERT INTO agent_sleeps(id,scope_key,scope_kind,mode,agent_id,session_epoch,source_run_id,action_id,body_hash,receipt,state,seconds,entered_at,wake_at,ended_at,end_reason,timer_run_id,wake_run_id,revision)
		VALUES($1,'normal/'||$2,'normal','normal',$2,1,$3,$4,$5,'{}','woken',60,$6,$6,$6,'deadline',$7,$7,1)`, sleep, A, uuid.New(), uuid.New(), make([]byte, 32), e.at(0), timer)

	// Bucket 0 (day 1) and bucket 1 (day 2). Console waits: 10, 30, 20 | 50.
	r1 := e.run(A, "console", "completed", 1*h, 10*sec, 70*sec, nil, nil, nil, nil)
	r2 := e.run(A, "console", "interrupted", 2*h, 30*sec, 90*sec, strp("user_interrupt"), nil, nil, nil)
	e.run(A, "console", "interrupted", 3*h, 20*sec, 40*sec, strp("user_stopped"), nil, nil, nil)
	trigger := e.message(B, &A, 4*h, "reminder")
	r5 := e.run(A, "inbox_reminder", "completed", 4*h, 5*sec, 25*sec, nil, nil, &trigger, nil)
	r6 := e.run(A, "sleep_wake", "completed", 5*h, 5*sec, 65*sec, nil, nil, nil, &sleep)
	r7 := e.run(A, "sleep_wake", "completed", 9*h, 5*sec, 15*sec, nil, nil, nil, &sleep)
	e.run(A, "console", "failed", 25*h, 50*sec, 110*sec, nil, strp("pi_exited"), nil, nil)
	// Never dispatched: cancelled while queued.
	mustExec(t, s, `INSERT INTO runs(id,agent_id,user_message_id,config_version,priority,queue_seq,status,origin,end_reason,queued_at,ended_at) VALUES($1,$2,$3,1,1,(SELECT coalesce(max(queue_seq),0)+1 FROM runs),'interrupted','console','user_cancelled',$4,$4)`,
		uuid.New(), A, uuid.New(), e.at(6*h))
	t1 := e.turn(task, runtime, "task_node", "completed", 6*h, 100*sec, nil, nil)
	t2 := e.turn(task, runtime, "console_node", "interrupted", 26*h, 10*sec, strp("user_stopped"), nil)
	t3 := e.turn(task, runtime, "sleep_wake", "completed", 27*h, 10*sec, nil, &sleep)
	// Keep the deleted Agent's usage but exclude out-of-window rows.
	gone := e.run(D, "console", "completed", 1*h, 1*sec, 2*sec, nil, nil, nil, nil)
	e.usage(D, 1*h, "assistant", &gone, nil, nil, 99999, 0, 0, 0)
	e.usage(A, -1*h, "assistant", nil, nil, nil, 77777, 0, 0, 0)
	e.run(A, "console", "completed", 49*h, 1*sec, 2*sec, nil, nil, nil, nil)

	e.usage(A, 1*h+30*sec, "assistant", &r1, nil, nil, 100, 50, 900, 0)
	e.usage(A, 1*h+40*sec, "compaction", &r1, nil, nil, 1000, 0, 0, 0)
	e.event(A, 1*h+40*sec, "context.compaction", map[string]any{"reason": "threshold", "result": "succeeded"}) // Pi records both
	e.usage(A, 4*h+10*sec, "assistant", &r5, nil, nil, 10, 10, 0, 0)
	e.usage(A, 5*h+10*sec, "assistant", &r6, nil, nil, 0, 100, 500, 0)
	e.usage(A, 9*h+10*sec, "assistant", &r7, nil, nil, 100, 0, 0, 0)
	e.usage(A, 10*h, "cache_warm", nil, nil, nil, 0, 0, 0, 300)
	e.usage(B, 6*h+10*sec, "assistant", nil, &task, &t1, 200, 20, 0, 0)
	e.usage(B, 26*h+5*sec, "assistant", nil, &task, &t2, 30, 0, 0, 0)
	e.usage(B, 27*h+5*sec, "assistant", nil, &task, &t3, 40, 0, 0, 0)

	for _, ev := range []struct {
		run   uuid.UUID
		call  string
		name  string
		state string
	}{{r1, "c1", "bash", "started"}, {r1, "c1", "bash", "succeeded"}, {r1, "c2", "bash", "started"}, {r1, "c2", "bash", "failed"},
		{r1, "c3", "read", "started"}, {r1, "c3", "read", "succeeded"}, {r2, "c1", "bash", "started"}, {r2, "c1", "bash", "succeeded"}} {
		mustExec(t, s, `INSERT INTO run_tool_events(run_id,seq,tool_call_id,tool_name,state,at) VALUES($1,(SELECT count(*)+1 FROM run_tool_events WHERE run_id=$1),$2,$3,$4,$5)`,
			ev.run, ev.call, ev.name, ev.state, e.at(2*h))
	}
	e.event(A, 1*h, "model.retry_started", map[string]any{"attempt": 1})
	e.event(A, 2*h, "model.retry_started", map[string]any{"attempt": 1})
	e.event(A, 3*h, "pi.exited", map[string]any{"exit": "signal: killed"})
	e.event(A, 3*h, "pi.stopped", map[string]any{"reason": "abort_timeout"})
	e.event(A, 3*h, "pi.stopped", map[string]any{"reason": "idle_timeout"})
	e.event(A, 4*h, "pi.started", map[string]any{"startupMs": 300})
	e.event(A, 5*h, "pi.started", map[string]any{"startupMs": 500})
	e.event(D, 5*h, "pi.started", map[string]any{"startupMs": 9000})

	far := time.Now().Add(240 * h)
	e.question(A, 2*h, "first question", 600*sec, far)
	e.question(A, 26*h, "second question", 1200*sec, far)
	q3 := e.question(A, 3*h, strings.Repeat("问", 100), -1, far) // check-english: zh (multi-byte text for the character-based 80-character cut of pending questions)
	q4 := e.question(B, -5*24*h, "waiting since before the window", -1, far)
	e.question(A, 4*h, "already expired", -1, time.Now().Add(-h))
	e.question(D, 4*h, "deleted Agent", -1, far)
	if err := s.SoftDeleteAgent(ctx, D); err != nil {
		t.Fatal(err)
	}

	got, err := s.Stats(ctx, store.ScopeFilter{}, e.base, e.at(48*h), 24*h)
	if err != nil {
		t.Fatal(err)
	}
	if len(got.Buckets) != 2 || !got.Buckets[1].Equal(e.at(24*h)) {
		t.Fatalf("buckets: %v", got.Buckets)
	}

	// Tokens and attribution.
	o := got.ByOrigin.Totals
	if o != (store.StatsOriginTokens{Console: 2080, InboxReminder: 20, SleepWake: 740, Task: 220, Other: 300 + 99999}) || got.Tokens.Totals.Total != 3360+99999 {
		t.Fatalf("byOrigin: %+v total %d", o, got.Tokens.Totals.Total)
	}
	if s0, s1 := got.ByOrigin.Series[0], got.ByOrigin.Series[1]; s0.Console != 2050 || s0.SleepWake != 700 || s0.Task != 220 || s0.Other != 300+99999 || s1.Console != 30 || s1.SleepWake != 40 {
		t.Fatalf("byOrigin series: %+v", got.ByOrigin.Series)
	}
	if got.Tokens.Series[0]+got.Tokens.Series[1] != 3360+99999 || !near(got.ByOrigin.UnrequestedShare, 740.0/(3360+99999)) {
		t.Fatalf("token series/share: %v %v", got.Tokens.Series, got.ByOrigin.UnrequestedShare)
	}
	if !near(got.Tokens.CacheHitRate, 1400.0/(1400+1480+99999)) || len(got.Tokens.ByModel) != 1 || got.Tokens.ByModel[0].Total != 3360+99999 {
		t.Fatalf("cache/byModel: %v %+v", got.Tokens.CacheHitRate, got.Tokens.ByModel)
	}

	// Wakes: normal and task sleep wakes, tokens of those runs.
	if len(got.Wakes) != 2 || got.Wakes[0].AgentID != A || got.Wakes[0].Count != 2 || got.Wakes[0].Tokens != 700 || got.Wakes[0].AvgTokens != 350 ||
		!near(got.Wakes[0].AvgIntervalSeconds, 4*3600) || got.Wakes[1].AgentID != B || got.Wakes[1].Count != 1 || got.Wakes[1].AvgIntervalSeconds != nil {
		t.Fatalf("wakes: %+v", got.Wakes)
	}

	// Context: assistant calls only; compactions counted separately.
	c := got.Context
	if c.Compactions != 1 || !near(c.AvgInputPerCall, 1880.0/7) || len(c.Agents) != 2 || c.Agents[0].AgentID != A || c.Agents[0].Calls != 4 || !near(c.Agents[0].AvgInputPerCall, 402.5) || !near(c.Agents[1].AvgInputPerCall, 90) {
		t.Fatalf("context: %+v", c)
	}

	// Wait: queued → running for console runs only; p90 interpolated.
	w := got.Wait
	if !near(w.P50, 25) || !near(w.P90, 44) || !near(w.Series[0].P50, 20) || !near(w.Series[0].P90, 28) || !near(w.Series[1].P50, 50) || !near(w.Series[1].P90, 50) {
		t.Fatalf("wait: %+v %+v", w, w.Series)
	}
	// Durations: runs from running, task turns from dispatch: 60,60,20,20,60,10,60 and 100,10,10.
	if !near(w.DurationP50, 40) {
		t.Fatalf("durationP50: %v", *w.DurationP50)
	}

	// Outcomes and reasons, task turns included; the cancelled queued run is not.
	out := got.Outcomes
	if out.Totals != (store.StatsOutcomeCounts{Completed: 6, Interrupted: 3, Failed: 1}) ||
		out.Series[0] != (store.StatsOutcomeCounts{Completed: 5, Interrupted: 2}) || out.Series[1] != (store.StatsOutcomeCounts{Completed: 1, Interrupted: 1, Failed: 1}) {
		t.Fatalf("outcomes: %+v", out)
	}
	reasons, _ := json.Marshal(out.Reasons)
	if string(reasons) != `[{"kind":"stopped","code":"user_stopped","count":2},{"kind":"failed","code":"pi_exited","count":1},{"kind":"interrupted","code":"user_interrupt","count":1}]` {
		t.Fatalf("reasons: %s", reasons)
	}

	// Questions: asked in the window; pending is everything open now.
	q := got.Questions
	if q.Asked != 4 || q.Answered != 2 || !near(q.AvgAnswerSeconds, 900) || !near(q.MaxAnswerSeconds, 1200) || q.Series[0] != 3 || q.Series[1] != 1 {
		t.Fatalf("questions: %+v", q)
	}
	if len(q.Pending) != 2 || q.Pending[0].MessageID != q4 || q.Pending[0].AgentID != B || q.Pending[1].MessageID != q3 ||
		q.Pending[1].Text != strings.Repeat("问", 80) || q.Pending[1].Name != "alpha" || *q.Pending[1].ProjectID != dc.Project.ID { // check-english: zh (multi-byte text for the character-based 80-character cut of pending questions)
		t.Fatalf("pending: %+v", q.Pending)
	}

	// Health rows, deleted agent excluded.
	if len(got.Agents) != 2 || got.Agents[0].AgentID != A || got.Agents[1].AgentID != B {
		t.Fatalf("agents: %+v", got.Agents)
	}
	a, b := got.Agents[0], got.Agents[1]
	if a.Runs != 7 || !near(a.CompletionRate, 4.0/7) || !near(a.WaitP90, 44) || a.Wakes != 2 || a.WakeTokens != 700 || !near(a.AvgContext, 402.5) ||
		a.Compactions != 1 || a.Tokens != 3070 || !near(a.CacheHitRate, 1400.0/2610) || !near(a.DurationP50, 60) {
		t.Fatalf("health A: %+v", a)
	}
	if b.Runs != 3 || !near(b.CompletionRate, 2.0/3) || b.WaitP90 != nil || b.Tokens != 290 || !near(b.DurationP50, 10) {
		t.Fatalf("health B: %+v", b)
	}

	// Tools of normal runs, one call per (run, call id).
	tools, _ := json.Marshal(got.Tools)
	if string(tools) != `{"byName":[{"name":"bash","calls":3,"failures":1},{"name":"read","calls":1,"failures":0}],"callsPerRunAvg":0.5714285714285714,"callsPerRunMax":3}` {
		t.Fatalf("tools: %s", tools)
	}
	if got.Process != (store.StatsProcess{ModelRetries: 2, PiExits: 2, PiColdStarts: 2, PiColdStartAvgMs: got.Process.PiColdStartAvgMs}) || !near(got.Process.PiColdStartAvgMs, 400) {
		t.Fatalf("process: %+v", got.Process)
	}

	// Concurrency against a per-second count of the same replying intervals.
	type span struct{ lo, hi time.Time }
	spans := []span{}
	for _, r := range []struct{ q, run, end time.Duration }{{1 * h, 10 * sec, 70 * sec}, {2 * h, 30 * sec, 90 * sec}, {3 * h, 20 * sec, 40 * sec}, {4 * h, 5 * sec, 25 * sec},
		{5 * h, 5 * sec, 65 * sec}, {9 * h, 5 * sec, 15 * sec}, {25 * h, 50 * sec, 110 * sec}, {6 * h, 0, 100 * sec}, {26 * h, 0, 10 * sec}, {27 * h, 0, 10 * sec}} {
		spans = append(spans, span{e.at(r.q + r.run), e.at(r.q + r.end)})
	}
	var busy, seen [24]float64
	for x := e.base; x.Before(e.at(48 * h)); x = x.Add(time.Second) {
		hour := x.In(time.Local).Hour()
		seen[hour]++
		for _, sp := range spans {
			if !x.Before(sp.lo) && x.Before(sp.hi) {
				busy[hour]++
			}
		}
	}
	for hour := range 24 {
		if !near(got.Concurrency[hour], busy[hour]/seen[hour]) {
			t.Fatalf("concurrency hour %d: got %v want %v", hour, got.Concurrency[hour], busy[hour]/seen[hour])
		}
	}

	// Scope: the platform has none of it.
	p, err := s.Stats(ctx, store.ScopeFilter{Platform: true}, e.base, e.at(48*h), 24*h)
	if err != nil {
		t.Fatal(err)
	}
	if p.Tokens.Totals.Total != 0 || len(p.Agents) != 0 || len(p.Questions.Pending) != 0 || p.Wait.P50 != nil || p.Context.AvgInputPerCall != nil || p.Tools.CallsPerRunAvg != nil {
		t.Fatalf("platform scope: %+v", p)
	}
}

// Context per model call: a record of a whole turn (Claude Code, Grok) counts the calls it says it covers, with their
// context (input with cache reads and writes); a record that says nothing per call (Antigravity, or one written before
// calls were kept) stays out of the averages but still counts in the tokens. An Agent whose records all say nothing is
// listed after the others with no average; a bucket with no calls known has none.
func TestStatsContextPerModelCall(t *testing.T) {
	s := sqlitetest.NewStore(t)
	ctx := context.Background()
	dc, err := s.EnsureDefaults(ctx, "org", "project")
	if err != nil {
		t.Fatal(err)
	}
	agent := func(name string) uuid.UUID {
		a, err := s.CreateAgent(ctx, store.ProjectScope(dc.Project.ID), name, "anthropic", "claude-x", "")
		if err != nil {
			t.Fatal(err)
		}
		return a.ID
	}
	C, G, P := agent("claude"), agent("agy"), agent("pi")
	e := statsSeed{t: t, s: s, base: time.Date(2026, 1, 5, 0, 0, 0, 0, time.UTC)}
	h := time.Hour
	n := func(v int64) *int64 { return &v }
	// Claude Code: a turn of four calls (the real turn of 2026-11-30: 24574, 24903, 26834 and 27035 sent), and a model
	// its sub-Agent used, which covers none of the session's calls.
	e.usageCalls(C, 1*h, "assistant", nil, nil, nil, 8, 433, 88142, 15196, n(4), n(103346))
	e.usageCalls(C, 1*h, "assistant", nil, nil, nil, 5, 1, 50000, 0, n(0), n(0))
	// An old record of a whole turn of 30 calls: no call count, so not an average of 4.5M.
	e.usageCalls(C, 2*h, "assistant", nil, nil, nil, 30, 9000, 4_400_000, 100_000, nil, nil)
	// Antigravity in day 2: tokens only.
	e.usageCalls(G, 25*h, "assistant", nil, nil, nil, 17356, 554, 26072, 0, nil, nil)
	// Pi: one call each.
	e.usage(P, 3*h, "assistant", nil, nil, nil, 1000, 10, 39000, 0)
	e.usage(P, 4*h, "assistant", nil, nil, nil, 1000, 10, 41000, 1000)

	got, err := s.Stats(ctx, store.ScopeFilter{}, e.base, e.at(48*h), 24*h)
	if err != nil {
		t.Fatal(err)
	}
	if got.Tokens.Totals.Total != (8+433+88142+15196)+(5+1+50000)+(30+9000+4_400_000+100_000)+(17356+554+26072)+(1000+10+39000)+(1000+10+41000+1000) {
		t.Fatalf("every record counts in the tokens: %+v", got.Tokens.Totals)
	}
	c := got.Context
	if !near(c.AvgInputPerCall, (103346.0+40000+43000)/6) || !near(c.Series[0], (103346.0+40000+43000)/6) || c.Series[1] != nil {
		t.Fatalf("context: %v %v", c.AvgInputPerCall, c.Series)
	}
	if len(c.Agents) != 3 || c.Agents[0].AgentID != P || c.Agents[0].Calls != 2 || !near(c.Agents[0].AvgInputPerCall, 41500) ||
		c.Agents[1].AgentID != C || c.Agents[1].Calls != 4 || !near(c.Agents[1].AvgInputPerCall, 103346.0/4) ||
		c.Agents[2].AgentID != G || c.Agents[2].Calls != 0 || c.Agents[2].AvgInputPerCall != nil {
		t.Fatalf("agents: %+v", c.Agents)
	}
	health := map[uuid.UUID]store.StatsAgentHealth{}
	for _, a := range got.Agents {
		health[a.AgentID] = a
	}
	if !near(health[C].AvgContext, 103346.0/4) || health[G].AvgContext != nil || health[G].Tokens != 17356+554+26072 {
		t.Fatalf("health: %+v", got.Agents)
	}
}

// A manual compaction via /compact in the console is started by a person, so its usage counts as console; other is
// only for usage that belongs to no run.
func TestStatsCountsManualCompactionAsConsole(t *testing.T) {
	s := sqlitetest.NewStore(t)
	ctx := context.Background()
	dc, err := s.EnsureDefaults(ctx, "org", "project")
	if err != nil {
		t.Fatal(err)
	}
	a, err := s.CreateAgent(ctx, store.ProjectScope(dc.Project.ID), "alpha", "anthropic", "claude-x", "")
	if err != nil {
		t.Fatal(err)
	}
	e := statsSeed{t: t, s: s, base: time.Date(2026, 1, 5, 0, 0, 0, 0, time.UTC)}
	compact := uuid.New()
	mustExec(t, s, `INSERT INTO runs(id,agent_id,user_message_id,config_version,priority,queue_seq,status,origin,queued_at,started_at,running_at,ended_at)
		VALUES($1,$2,NULL,1,1,1,'completed','console_compact',$3,$3,$3,$4)`, compact, a.ID, e.at(time.Hour), e.at(time.Hour+time.Minute))
	e.usage(a.ID, time.Hour+30*time.Second, "compaction", &compact, nil, nil, 700, 50, 0, 0)
	e.usage(a.ID, 2*time.Hour, "cache_warm", nil, nil, nil, 0, 0, 0, 30)
	r, err := s.Stats(ctx, store.ScopeFilter{}, e.at(0), e.at(24*time.Hour), 24*time.Hour)
	if err != nil {
		t.Fatal(err)
	}
	if got := r.ByOrigin.Totals; got.Console != 750 || got.Other != 30 {
		t.Fatalf("manual compactions should count as console: %+v", got)
	}
}

// A reply a runtime's CLI gave by itself after background work it started had ended continues work a person asked for,
// so its usage counts as console (its run keeps origin background).
func TestStatsBackgroundCountsAsConsole(t *testing.T) {
	s := sqlitetest.NewStore(t)
	ctx := context.Background()
	dc, err := s.EnsureDefaults(ctx, "org", "project")
	if err != nil {
		t.Fatal(err)
	}
	a, err := s.CreateAgent(ctx, store.ProjectScope(dc.Project.ID), "alpha", "anthropic", "claude-x", "")
	if err != nil {
		t.Fatal(err)
	}
	e := statsSeed{t: t, s: s, base: time.Date(2026, 1, 5, 0, 0, 0, 0, time.UTC)}
	follow := uuid.New()
	mustExec(t, s, `INSERT INTO runs(id,agent_id,user_message_id,config_version,priority,queue_seq,status,origin,queued_at,started_at,running_at,ended_at)
		VALUES($1,$2,$3,1,0,1,'completed','background',$4,$4,$4,$5)`, follow, a.ID, uuid.New(), e.at(time.Hour), e.at(time.Hour+time.Minute))
	e.usage(a.ID, time.Hour+30*time.Second, "assistant", &follow, nil, nil, 400, 20, 0, 0)
	r, err := s.Stats(ctx, store.ScopeFilter{}, e.at(0), e.at(24*time.Hour), 24*time.Hour)
	if err != nil {
		t.Fatal(err)
	}
	if got := r.ByOrigin.Totals; got.Console != 420 || got.Other != 0 {
		t.Fatalf("a follow-up counts as console: %+v", got)
	}
}

// Compactions are counted from the run record's compaction events, whoever's CLI did them: automatic and manual ones
// of regular runs and task turns alike, succeeded only, within the window; a usage record of kind compaction alone (its
// tokens) is not a compaction of its own. Each Agent's coverage is judged by the runtimes it ran on in the window (its
// usage and its compaction events), not by the one it has now; with neither, by the one it has now. An Agent with
// compactions but no reply in the window is listed too, so the total matches the rows.
func TestStatsCountsCompactionEvents(t *testing.T) {
	s := sqlitetest.NewStore(t)
	ctx := context.Background()
	dc, err := s.EnsureDefaults(ctx, "org", "project")
	if err != nil {
		t.Fatal(err)
	}
	agent := func(name, provider string) uuid.UUID {
		a, err := s.CreateAgent(ctx, store.ProjectScope(dc.Project.ID), name, provider, "model-x", "")
		if err != nil {
			t.Fatal(err)
		}
		return a.ID
	}
	e := statsSeed{t: t, s: s, base: time.Date(2026, 1, 5, 0, 0, 0, 0, time.UTC)}
	h := time.Hour
	// reply records a reply of the agent on provider's runtime in the window.
	reply := func(id uuid.UUID, provider string) {
		r := e.run(id, "console", "completed", h, time.Second, time.Minute, nil, nil, nil, nil)
		mustExec(t, s, `INSERT INTO usage_records(id,at,agent_id,run_id,kind,provider,model,input,output,calls,call_context) VALUES($1,$2,$3,$4,'assistant',$5,'model-x',100,10,1,100)`,
			uuid.New(), e.at(h+time.Second), id, r, provider)
	}
	compaction := func(agent uuid.UUID, at time.Duration, data map[string]any) {
		e.event(agent, at, "context.compaction", data)
	}
	ran := func(runtime, reason, result string) map[string]any {
		data := map[string]any{"reason": reason, "result": result}
		if runtime != "" {
			data["runtime"] = runtime
		}
		return data
	}

	claude := agent("claude", "claude-code")
	reply(claude, "claude-code")
	compaction(claude, 2*h, ran("claude-code", "auto", "succeeded"))
	compaction(claude, 3*h, ran("claude-code", "manual", "succeeded"))
	compaction(claude, 4*h, ran("claude-code", "auto", "failed"))
	compaction(claude, -h, ran("claude-code", "auto", "succeeded"))   // before the window
	compaction(claude, 25*h, ran("claude-code", "auto", "succeeded")) // after it
	// A task instance of claude compacts in a task turn: its event is the Agent's.
	task, runtime := uuid.New(), uuid.New()
	doc, _ := json.Marshal(map[string]any{"view": map[string]any{"task": map[string]any{"status": "running", "version": 1}}})
	mustExec(t, s, `INSERT INTO task_records(id,project_id,status,document,version) VALUES($1,$2,'running',json_set($3,'$.view.task.number',(SELECT coalesce(max(number),0)+1 FROM task_records WHERE project_id=$2)),1)`, task, dc.Project.ID, json.RawMessage(doc))
	snapshot := []byte(`{}`)
	mustExec(t, s, `INSERT INTO task_instances(id,task_id,agent_id,agent_name,snapshot,snapshot_sha) VALUES($1,$2,$3,'claude',$4,$5)`, runtime, task, claude, snapshot, fmt.Sprintf("%x", sha256.Sum256(snapshot)))
	turn := e.turn(task, runtime, "task_node", "completed", 6*h, 100*time.Second, nil, nil)
	mustExec(t, s, `INSERT INTO lifecycle_events(id,at,agent_id,type,data,instance_id,task_id,task_turn_id) VALUES($1,$2,$3,'context.compaction','{"reason":"auto","result":"succeeded","runtime":"claude-code"}',$4,$5,$6)`,
		uuid.New(), e.at(6*h+time.Minute), claude, runtime, task, turn)

	agy := agent("agy", "antigravity-cli")
	reply(agy, "antigravity-cli")
	compaction(agy, 2*h, ran("antigravity", "manual", "succeeded"))

	// Pi's events from before the runtime was recorded count, and judge nothing.
	pi := agent("pi", "anthropic")
	reply(pi, "anthropic")
	compaction(pi, 2*h, ran("", "threshold", "succeeded"))
	compaction(pi, 3*h, ran("", "manual", "aborted"))
	e.usage(pi, 5*h, "compaction", nil, nil, nil, 500, 0, 0, 0) // tokens only

	quiet := agent("quiet", "codex-cli")
	reply(quiet, "codex-cli")

	// Moved from Codex to Antigravity after the window's replies: the window still ran on Codex.
	moved := agent("moved", "antigravity-cli")
	reply(moved, "codex-cli")
	compaction(moved, 2*h, ran("codex", "auto", "succeeded"))

	// Replies on both kinds of runtime in the window.
	mixed := agent("mixed", "codex-cli")
	reply(mixed, "codex-cli")
	reply(mixed, "antigravity-cli")
	compaction(mixed, 2*h, ran("antigravity", "manual", "succeeded"))

	// Only a /compact in the window (a run without usage), on Antigravity, though it is on Codex now.
	compactOnly := agent("compact-only", "codex-cli")
	compactRun := uuid.New()
	mustExec(t, s, `INSERT INTO runs(id,agent_id,user_message_id,config_version,priority,queue_seq,status,origin,queued_at,started_at,running_at,ended_at)
		VALUES($1,$2,NULL,1,1,(SELECT coalesce(max(queue_seq),0)+1 FROM runs),'completed','console_compact',$3,$3,$3,$4)`, compactRun, compactOnly, e.at(7*h), e.at(7*h+time.Minute))
	mustExec(t, s, `INSERT INTO lifecycle_events(id,at,agent_id,run_id,type,data) VALUES($1,$2,$3,$4,'context.compaction','{"reason":"manual","result":"succeeded","runtime":"antigravity"}')`,
		uuid.New(), e.at(7*h+time.Second), compactOnly, compactRun)

	// No usage and no compaction in the window: its runtime now decides.
	idle := agent("idle", "antigravity-cli")
	e.run(idle, "console", "failed", 8*h, time.Second, time.Minute, nil, strp("pi_exited"), nil, nil)

	got, err := s.Stats(ctx, store.ScopeFilter{}, e.base, e.at(24*h), 24*h)
	if err != nil {
		t.Fatal(err)
	}
	if got.Context.Compactions != 8 {
		t.Fatalf("total compactions: %d", got.Context.Compactions)
	}
	type want struct {
		n        int64
		coverage string
		replied  bool
	}
	wants := map[uuid.UUID]want{claude: {3, "all", true}, agy: {1, "manualOnly", true}, pi: {1, "all", true}, quiet: {0, "all", true},
		moved: {1, "all", true}, mixed: {1, "partlyManualOnly", true}, compactOnly: {1, "manualOnly", false}}
	var sum int64
	for _, a := range got.Context.Agents {
		w, ok := wants[a.AgentID]
		if !ok || a.Compactions != w.n || string(a.CompactionCoverage) != w.coverage || a.Replied != w.replied {
			t.Fatalf("context agent %s: %+v, want %+v", a.Name, a, w)
		}
		if !a.Replied && (a.Calls != 0 || a.AvgInputPerCall != nil) {
			t.Fatalf("an Agent without replies has no calls: %+v", a)
		}
		sum += a.Compactions
	}
	if len(got.Context.Agents) != len(wants) || sum != got.Context.Compactions {
		t.Fatalf("context agents %d (want %d), sum %d", len(got.Context.Agents), len(wants), sum)
	}
	wants[idle] = want{0, "manualOnly", false}
	for _, a := range got.Agents {
		if w, ok := wants[a.AgentID]; !ok || a.Compactions != w.n || string(a.CompactionCoverage) != w.coverage {
			t.Fatalf("health agent %s: %+v, want %+v", a.Name, a, w)
		}
	}
	if len(got.Agents) != len(wants) {
		t.Fatalf("health agents: %+v", got.Agents)
	}
}
