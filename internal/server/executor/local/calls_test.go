package local

import (
	"testing"

	"github.com/google/uuid"

	"loop-now/internal/server/executor"
)

func callCount(p *int64) int64 {
	if p == nil {
		return -1
	}
	return *p
}

// The model calls of a reply reach the observer numbered from 1 in the run, with the counts each runtime gives: Claude
// Code and Pi every count, Codex no cache writes, Antigravity its one call's counts from the prompt (the input without
// the cache reads), Grok its one call's from modelCalls 1 (the cache reads taken out of the input).
func TestRunCallsPerRuntime(t *testing.T) {
	type want struct{ input, read, write, output, context, window int64 }
	cases := []struct {
		name  string
		setup func(t *testing.T) (*harness, uuid.UUID)
		msg   string
		calls []want
	}{
		{"claude", func(t *testing.T) (*harness, uuid.UUID) {
			h := newClaudeHarness(t, nil)
			return h.harness, h.claudeAgent(nil)
		},
			"fake:streamcalls", []want{{120, 15000, 800, 42, 15920, -1}, {30, 15950, 0, 25, 15980, -1}}},
		{"codex", func(t *testing.T) (*harness, uuid.UUID) {
			h := newCodexHarness(t, nil)
			return h.harness, h.codexAgent(nil)
		},
			"fake:calls", []want{{1000, 4000, -1, 60, 5000, 258400}, {200, 5000, -1, 30, 5200, 258400}}},
		{"agy", func(t *testing.T) (*harness, uuid.UUID) {
			h := newACPHarness(t, "agy", nil)
			return h.harness, h.acpAgent(nil)
		},
			"hello", []want{{1200, 800, 0, 30, 2000, 1000}}},
		{"grok", func(t *testing.T) (*harness, uuid.UUID) {
			h := newACPHarness(t, "grok", nil)
			return h.harness, h.acpAgent(nil)
		},
			"hello", []want{{1714, 217, 0, 31, 1931, -1}}},
		{"pi", func(t *testing.T) (*harness, uuid.UUID) { h := newHarness(t, nil, ""); return h, h.agent(nil) },
			"!tool=read !usage=100,20,900,50 hello", []want{{100, 900, 50, 20, 1050, -1}, {100, 900, 50, 20, 1050, -1}}},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			h, id := tc.setup(t)
			run, res := h.execRun(id, tc.msg)
			if res.Outcome != executor.OutcomeCompleted {
				t.Fatalf("result: %+v", res)
			}
			calls := h.obs.runCalls(run)
			if len(calls) != len(tc.calls) {
				t.Fatalf("calls: %+v", calls)
			}
			for i, w := range tc.calls {
				c, ok := calls[i+1]
				if !ok || c.StartedAt == nil || c.EndedAt == nil || c.FirstTokenAt == nil || c.Provider == "" || c.ModelID == "" {
					t.Fatalf("call %d: %+v", i+1, c)
				}
				got := want{callCount(c.Input), callCount(c.CacheRead), callCount(c.CacheWrite), callCount(c.Output), callCount(c.Context), callCount(c.Window)}
				if got != w {
					t.Fatalf("call %d counts %+v, want %+v", i+1, got, w)
				}
			}
			// The next reply numbers its calls from 1 again.
			next, _ := h.execRun(id, tc.msg)
			if _, ok := h.obs.runCalls(next)[1]; !ok {
				t.Fatalf("next reply's calls: %+v", h.obs.runCalls(next))
			}
		})
	}
}
