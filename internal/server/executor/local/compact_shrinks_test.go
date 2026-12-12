package local

import (
	"context"
	"testing"

	"github.com/google/uuid"

	"loop-now/internal/server/executor"
)

// /compact reaches the session the next reply continues, in every runtime: the fake CLIs give each call the context
// their saved session has (it grows with each message and a compaction leaves little of what came before), so the
// next reply's first call is smaller than the reply before /compact, in the same process and in a new one that
// continues the session after a restart.
func TestCompactShrinksNextCall(t *testing.T) {
	cases := []struct {
		name  string
		setup func(t *testing.T) (*harness, uuid.UUID)
		msg   string
	}{
		{"claude", func(t *testing.T) (*harness, uuid.UUID) {
			h := newClaudeHarness(t, nil)
			return h.harness, h.claudeAgent(nil)
		}, "fake:context"},
		{"codex", func(t *testing.T) (*harness, uuid.UUID) {
			h := newCodexHarness(t, nil)
			return h.harness, h.codexAgent(nil)
		}, "fake:context"},
		{"grok", func(t *testing.T) (*harness, uuid.UUID) {
			h := newACPHarness(t, "grok", nil)
			return h.harness, h.acpAgent(nil)
		}, "fake:context"},
		{"agy", func(t *testing.T) (*harness, uuid.UUID) {
			h := newACPHarness(t, "agy", nil)
			return h.harness, h.acpAgent(nil)
		}, "fake:context"},
		{"pi", func(t *testing.T) (*harness, uuid.UUID) { h := newHarness(t, nil, ""); return h, h.agent(nil) }, "!context hello"},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			h, id := tc.setup(t)
			// replyContext is the context of the first call of a reply.
			replyContext := func() int64 {
				t.Helper()
				run, res := h.execRun(id, tc.msg)
				if res.Outcome != executor.OutcomeCompleted {
					t.Fatalf("reply: %+v", res)
				}
				c, ok := h.obs.runCalls(run)[1]
				if !ok || c.Context == nil {
					t.Fatalf("first call: %+v", h.obs.runCalls(run))
				}
				return *c.Context
			}
			first, second := replyContext(), replyContext()
			if second <= first {
				t.Fatalf("the context grows with the conversation: %d then %d", first, second)
			}
			h.compactNow(id)
			afterCompact := replyContext()
			if afterCompact >= second {
				t.Fatalf("/compact did not shrink the next reply's context: %d before, %d after", second, afterCompact)
			}
			grown := replyContext()
			h.compactNow(id)
			if _, err := h.e.StopIdle(context.Background(), id, "console_reload"); err != nil {
				t.Fatal(err)
			}
			waitFor(t, "idle process exit", func() bool { return h.pid(id) == 0 })
			afterRestart := replyContext()
			if afterRestart >= grown {
				t.Fatalf("a new process did not continue the compacted session: %d before, %d after", grown, afterRestart)
			}
			t.Logf("first calls: %d, %d; /compact; %d, %d; /compact and restart; %d", first, second, afterCompact, grown, afterRestart)
		})
	}
}

// A /compact the CLI ends without compacting fails instead of counting as a compaction: Codex ending its compaction
// turn without one, or stopping it by itself, and an ACP agent ending the prompt as cancelled when no one asked.
// Nothing is recorded as compacted, and the next reply's context is not smaller.
func TestCompactTheCLIDidNotDoFails(t *testing.T) {
	codex := func(mode string) func(t *testing.T) (*harness, uuid.UUID) {
		return func(t *testing.T) (*harness, uuid.UUID) {
			h := newCodexHarness(t, func(o *Options) { o.Passthrough = append(o.Passthrough, "FAKECODEX_COMPACT") })
			h.env["FAKECODEX_COMPACT"] = mode
			return h.harness, h.codexAgent(nil)
		}
	}
	acp := func(flavor string) func(t *testing.T) (*harness, uuid.UUID) {
		return func(t *testing.T) (*harness, uuid.UUID) {
			h := newACPHarness(t, flavor, nil)
			return h.harness, h.acpAgent(nil)
		}
	}
	cases := []struct {
		name, instructions string
		setup              func(t *testing.T) (*harness, uuid.UUID)
	}{
		{"codex ends it without compacting", "", codex("none")},
		{"codex stops it by itself", "", codex("interrupted")},
		{"grok cancels it", "fake:cancelled", acp("grok")},
		{"agy cancels it", "fake:cancelled", acp("agy")},
		{"grok reaches its token limit", "fake:limit max_tokens", acp("grok")},
		{"agy reaches its turn request limit", "fake:limit max_turn_requests", acp("agy")},
		{"grok omits the stop reason", "fake:omit-reason", acp("grok")},
		{"agy gives an empty stop reason", "fake:limit", acp("agy")},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			h, id := tc.setup(t)
			replyContext := func() int64 {
				t.Helper()
				run, res := h.execRun(id, "fake:context")
				c, ok := h.obs.runCalls(run)[1]
				if res.Outcome != executor.OutcomeCompleted || !ok || c.Context == nil {
					t.Fatalf("reply: %+v %+v", res, h.obs.runCalls(run))
				}
				return *c.Context
			}
			before := replyContext()
			res, err := h.e.Execute(context.Background(), executor.Request{AgentID: id, RunID: uuid.Must(uuid.NewV7()), Origin: executor.OriginConsoleCompact,
				Message: tc.instructions}, newSink())
			if err != nil || res.Outcome != executor.OutcomeFailed || res.ErrorCode != executor.ErrRuntimeError || res.ErrorMessage == "" || res.Compaction != nil {
				t.Fatalf("compaction: %+v %v", res, err)
			}
			if got := h.compactions(id, nil); got != "" {
				t.Fatalf("recorded as compacted: %s", got)
			}
			if after := replyContext(); after <= before {
				t.Fatalf("the context shrank after all: %d then %d", before, after)
			}
		})
	}
}
