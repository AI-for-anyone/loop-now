package local

import (
	"context"
	"fmt"
	"strings"
	"testing"

	"github.com/google/uuid"

	"loop-now/internal/server/executor"
	"loop-now/internal/server/store"
)

// compactNow runs a manual compaction (/compact from the console) and returns its run.
func (h *harness) compactNow(id uuid.UUID) uuid.UUID {
	h.t.Helper()
	runID := uuid.Must(uuid.NewV7())
	res, err := h.e.Execute(context.Background(), executor.Request{AgentID: id, RunID: runID, Origin: executor.OriginConsoleCompact}, newSink())
	if err != nil || res.Outcome != executor.OutcomeCompleted || res.Compaction == nil {
		h.t.Fatalf("compaction: %+v %v", res, err)
	}
	return runID
}

// compactions lists the Agent's compaction events as "<reason> <before>><after> <result> <run> <runtime>", the run
// named by runs (a run not in it is "other", none is "-").
func (h *harness) compactions(id uuid.UUID, runs map[uuid.UUID]string) string {
	h.t.Helper()
	var out []string
	for _, e := range h.obs.eventsOf(id, store.EventContextCompaction) {
		n := func(k string) string {
			if v, ok := e.ev.Data[k]; ok {
				return fmt.Sprint(v)
			}
			return "-"
		}
		run := "-"
		if e.run != nil {
			run = "other"
			if name, ok := runs[*e.run]; ok {
				run = name
			}
		}
		out = append(out, fmt.Sprintf("%s %s>%s %s %s %s", n("reason"), n("tokensBefore"), n("estimatedTokensAfter"), n("result"), run, n("runtime")))
	}
	return strings.Join(out, "; ")
}

// Claude Code's compactions are each recorded once as a compaction of the run they happened in: one it does by itself
// in the middle of a turn (compact_boundary, trigger auto) and /compact (trigger manual), with the context before and
// after it reports.
func TestClaudeCompactionsRecorded(t *testing.T) {
	h := newClaudeHarness(t, nil)
	id := h.claudeAgent(nil)
	turn, res := h.execRun(id, "fake:autocompact")
	if res.Outcome != executor.OutcomeCompleted || res.Text != "compacted" {
		t.Fatalf("turn: %+v", res)
	}
	compact := h.compactNow(id)
	if got := h.compactions(id, map[uuid.UUID]string{turn: "turn", compact: "compact"}); got != "auto 160000>15000 succeeded turn claude-code; manual 9000>1200 succeeded compact claude-code" {
		t.Fatalf("compactions: %s", got)
	}
}

// Codex's compactions are each recorded once (its contextCompaction item; the older thread/compacted notification is
// not counted again): one it does by itself in a turn, and /compact. Codex gives no context counts.
func TestCodexCompactionsRecorded(t *testing.T) {
	h := newCodexHarness(t, nil)
	id := h.codexAgent(nil)
	turn, res := h.execRun(id, "fake:autocompact")
	if res.Outcome != executor.OutcomeCompleted || res.Text != "compacted" {
		t.Fatalf("turn: %+v", res)
	}
	compact := h.compactNow(id)
	if got := h.harness.compactions(id, map[uuid.UUID]string{turn: "turn", compact: "compact"}); got != "auto ->- succeeded turn codex; manual ->- succeeded compact codex" {
		t.Fatalf("compactions: %s", got)
	}
}

// Grok reports the compactions it does by itself with the context before and after; Antigravity reports none. A /compact
// neither reports is recorded once by the platform when it completes, as a manual compaction without counts.
func TestACPCompactionsRecorded(t *testing.T) {
	for flavor, want := range map[string]string{
		"grok": "auto 170000>21000 succeeded turn grok; manual ->- succeeded compact grok",
		"agy":  "manual ->- succeeded compact antigravity",
	} {
		t.Run(flavor, func(t *testing.T) {
			h := newACPHarness(t, flavor, nil)
			id := h.acpAgent(nil)
			turn, res := h.execRun(id, "fake:autocompact")
			if res.Outcome != executor.OutcomeCompleted || res.Text != "compacted" {
				t.Fatalf("turn: %+v", res)
			}
			compact := h.compactNow(id)
			if got := h.harness.compactions(id, map[uuid.UUID]string{turn: "turn", compact: "compact"}); got != want {
				t.Fatalf("compactions: %s", got)
			}
		})
	}
}

// Pi reports its manual compaction itself, so the platform records nothing more for it; a compaction Pi skipped is no
// compaction.
func TestPiManualCompactionRecordedOnce(t *testing.T) {
	h := newHarness(t, func(o *Options) {
		o.Passthrough = append(o.Passthrough, "FAKEPI_COMPACT_TOKENS", "FAKEPI_COMPACT_ERROR")
	}, "")
	h.env["FAKEPI_COMPACT_TOKENS"] = "4200,350"
	id := h.agent(nil)
	if res, _ := h.exec(id, "Set up the session first"); res.Outcome != executor.OutcomeCompleted {
		t.Fatalf("preparing the session failed: %+v", res)
	}
	compact := h.compactNow(id)
	h.env["FAKEPI_COMPACT_ERROR"] = "Nothing to compact (session too small)"
	// Environment variables are read only when Pi starts.
	if _, err := h.e.StopIdle(context.Background(), id, "console_reload"); err != nil {
		t.Fatal(err)
	}
	waitFor(t, "idle process exit", func() bool { return h.pid(id) == 0 })
	if res, _ := h.e.Execute(context.Background(), executor.Request{AgentID: id, RunID: uuid.Must(uuid.NewV7()), Origin: executor.OriginConsoleCompact}, newSink()); res.Compaction == nil || res.Compaction.Skipped == "" {
		t.Fatalf("a skipped compaction: %+v", res)
	}
	if got := h.compactions(id, map[uuid.UUID]string{compact: "compact"}); got != "manual 4200>350 succeeded compact pi; manual ->- failed other pi" {
		t.Fatalf("compactions: %s", got)
	}
}
