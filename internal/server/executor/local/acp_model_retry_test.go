package local

import (
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"slices"
	"sync"
	"testing"
	"time"

	"github.com/google/uuid"

	"loop-now/internal/server/agentconfig"
	"loop-now/internal/server/executor"
	"loop-now/internal/server/modelcatalog"
	"loop-now/internal/server/store"
)

// modelWaits stands in for the waits before a start tries its model again: it records each wait's length and runs
// onWait with the wait's number instead of waiting.
type modelWaits struct {
	mu     sync.Mutex
	delays []time.Duration
	onWait func(n int)
}

func (w *modelWaits) wait(_ context.Context, d time.Duration) error {
	w.mu.Lock()
	w.delays = append(w.delays, d)
	n, fn := len(w.delays), w.onWait
	w.mu.Unlock()
	if fn != nil {
		fn(n)
	}
	return nil
}

func (w *modelWaits) then(fn func(n int)) {
	w.mu.Lock()
	defer w.mu.Unlock()
	w.onWait = fn
}

func (w *modelWaits) got() []time.Duration {
	w.mu.Lock()
	defer w.mu.Unlock()
	return slices.Clone(w.delays)
}

// newAgyModelHarness runs Antigravity on fakeacp with a start that has time for its tries (a minute), the waits of
// modelWaits, and a catalog that names the Agent's model.
func newAgyModelHarness(t *testing.T, startTimeout time.Duration) (*acpHarness, *modelWaits) {
	t.Helper()
	w := &modelWaits{}
	h := newACPHarness(t, "agy", func(o *Options) {
		o.StartTimeout = startTimeout
		o.ModelRetryWait = w.wait
		o.Models = modelcatalog.New([]modelcatalog.Provider{{ID: "antigravity-cli", Models: []modelcatalog.Model{
			{ID: "fake", Name: "Fake Model", Reasoning: true, ThinkingLevels: []string{"low", "high"}, DefaultThinkingLevel: "high"}}}})
	})
	return h, w
}

// agyFile writes one of fakeacp's files under the real HOME (see fakeacp: .agy-unloaded, .agy-refused, .agy-models).
func (h *acpHarness) agyFile(name, content string) {
	h.t.Helper()
	dir := filepath.Join(h.realHome, ".fakeacp")
	if err := os.MkdirAll(dir, 0o700); err != nil {
		h.t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, name), []byte(content), 0o600); err != nil {
		h.t.Fatal(err)
	}
}

func (h *acpHarness) removeAgyFile(name string) {
	if err := os.Remove(filepath.Join(h.realHome, ".fakeacp", name)); err != nil {
		h.t.Error(err)
	}
}

// modelRetry is one model.retry_started or model.retry_ended event of a run, as recorded.
type modelRetry struct {
	typ        string
	attempt    int
	max        int
	delayMs    int64
	message    string
	success    bool
	finalError any
}

// modelRetries returns the Agent's model.retry_* events, each checked to belong to the run.
func (h *acpHarness) modelRetries(id, runID uuid.UUID) []modelRetry {
	h.t.Helper()
	var out []modelRetry
	for _, e := range h.obs.eventsOf(id, store.EventModelRetryStarted, store.EventModelRetryEnded) {
		if e.run == nil || *e.run != runID {
			h.t.Fatalf("a retry is recorded with the run: %+v", e)
		}
		d := e.ev.Data
		r := modelRetry{typ: e.ev.Type, finalError: d["finalError"]}
		r.attempt, _ = d["attempt"].(int)
		r.max, _ = d["maxAttempts"].(int)
		r.delayMs, _ = d["delayMs"].(int64)
		r.message, _ = d["errorMessage"].(string)
		r.success, _ = d["success"].(bool)
		out = append(out, r)
	}
	return out
}

func (h *acpHarness) sessionModel(res executor.Result) string {
	h.t.Helper()
	var cfg struct{ Model string }
	if err := json.Unmarshal([]byte(res.Text), &cfg); err != nil {
		h.t.Fatalf("%+v: %v", res, err)
	}
	return cfg.Model
}

const (
	agyUnknown    = "acp: Unknown model ID: fake-high (-32602)"
	agyUnreadable = `Antigravity 1.5.14 did not start: it did not know the model fake-high (` + agyUnknown + `), and its model list cannot be read now (Error: failed to get load code assist response: Post "https://cloudcode.invalid/v1internal:loadCodeAssist": EOF). Try again shortly.`
)

// agy answers set_model "Unknown model ID" while it has no model list (it could not fetch it from its service): the start
// waits 1 s, then 2 s, ... and tries again, and once agy knows the model the reply runs on it. Each try is in the run
// record with agy's answer. A start whose model agy knows does not wait.
func TestAntigravityStartWaitsForItsModelList(t *testing.T) {
	h, w := newAgyModelHarness(t, time.Minute)
	normal := h.acpAgent(nil)
	if res, _ := h.exec(normal, "fake:config"); res.Outcome != executor.OutcomeCompleted || h.sessionModel(res) != "fake-high" {
		t.Fatalf("a normal start: %+v", res)
	}
	if len(w.got()) != 0 || len(h.obs.eventsOf(normal, store.EventModelRetryStarted, store.EventModelRetryEnded)) != 0 {
		t.Fatalf("a model agy knows is not tried again: %v", w.got())
	}

	h.agyFile(".agy-unloaded", "")
	w.then(func(n int) {
		if n == 2 {
			h.removeAgyFile(".agy-unloaded")
		}
	})
	id := h.acpAgent(nil)
	runID, res := h.execRun(id, "fake:config")
	if res.Outcome != executor.OutcomeCompleted || h.sessionModel(res) != "fake-high" {
		t.Fatalf("the reply runs on the model once agy knows it: %+v", res)
	}
	if got := w.got(); !slices.Equal(got, []time.Duration{time.Second, 2 * time.Second}) {
		t.Fatalf("waits: %v", got)
	}
	want := []modelRetry{
		{typ: store.EventModelRetryStarted, attempt: 1, max: 4, delayMs: 1000, message: agyUnknown},
		{typ: store.EventModelRetryStarted, attempt: 2, max: 4, delayMs: 2000, message: agyUnknown},
		{typ: store.EventModelRetryEnded, attempt: 2, success: true},
	}
	if got := h.modelRetries(id, runID); !slices.Equal(got, want) {
		t.Fatalf("run record:\n got %+v\nwant %+v", got, want)
	}
	if res, _ := h.exec(id, "fake:history"); res.Text != "history=1" || len(h.starts()) != 2 {
		t.Fatalf("the session goes on in the same process: %q, %d starts", res.Text, len(h.starts()))
	}
}

// A model agy still does not know after the tries, and does not list when its list is read afresh (agy models), fails
// the start with a message that names the model and level as the catalog does; agy's own answer stays in the run record.
func TestAntigravityModelNotOfferedFailsClearly(t *testing.T) {
	h, w := newAgyModelHarness(t, time.Minute)
	h.agyFile(".agy-models", "fake-low\tFake Model (Low)\nother-high\tOther (High)\n")
	h.agyFile(".agy-refused", "fake-high\n")
	id := h.acpAgent(nil)
	runID, res := h.execRun(id, "hello")
	if res.Outcome != executor.OutcomeFailed || res.ErrorCode != executor.ErrModelNotListed ||
		res.ErrorMessage != "Antigravity does not offer Fake Model at thinking level high right now; choose another model or thinking level in the Agent's settings. Its answer: "+agyUnknown {
		t.Fatalf("result: %+v", res)
	}
	if got := w.got(); !slices.Equal(got, []time.Duration{time.Second, 2 * time.Second, 4 * time.Second, 8 * time.Second}) {
		t.Fatalf("waits: %v", got)
	}
	got := h.modelRetries(id, runID)
	if len(got) != 5 || got[3] != (modelRetry{typ: store.EventModelRetryStarted, attempt: 4, max: 4, delayMs: 8000, message: agyUnknown}) ||
		got[4] != (modelRetry{typ: store.EventModelRetryEnded, attempt: 4, finalError: agyUnknown}) {
		t.Fatalf("run record: %+v", got)
	}
	if h.pid(id) != 0 {
		t.Fatal("the process that did not start is gone")
	}

	// Without the model in the catalog the message names agy's id.
	h.src.updateModel(id, func(s *agentconfig.Snapshot) { s.ModelID = "gone" })
	h.agyFile(".agy-refused", "gone-high\n")
	if _, res := h.execRun(id, "hello"); res.ErrorCode != executor.ErrModelNotListed ||
		res.ErrorMessage != "Antigravity does not offer gone at thinking level high right now; choose another model or thinking level in the Agent's settings. Its answer: acp: Unknown model ID: gone-high (-32602)" {
		t.Fatalf("result: %+v", res)
	}
}

// A model agy does not know while its model list cannot be read either (agy models fails too) fails the start saying
// so, after the tries.
func TestAntigravityModelListUnreadable(t *testing.T) {
	h, w := newAgyModelHarness(t, time.Minute)
	h.agyFile(".agy-unloaded", "")
	id := h.acpAgent(nil)
	runID, res := h.execRun(id, "hello")
	if res.Outcome != executor.OutcomeFailed || res.ErrorCode != executor.ErrRuntimeStartFailed ||
		res.ErrorMessage != agyUnreadable {
		t.Fatalf("result: %+v", res)
	}
	if got := h.modelRetries(id, runID); len(w.got()) != 4 || len(got) != 5 || got[4] != (modelRetry{typ: store.EventModelRetryEnded, attempt: 4, finalError: agyUnknown}) {
		t.Fatalf("waits %v, run record %+v", w.got(), got)
	}
}

// Another refusal of the model is not tried again: the start fails with agy's answer, as before.
func TestAntigravityOtherModelRefusalFailsAtOnce(t *testing.T) {
	h, w := newAgyModelHarness(t, time.Minute)
	h.agyFile(".agy-refused", "fake-high\tInvalid params\n")
	id := h.acpAgent(nil)
	runID, res := h.execRun(id, "hello")
	if res.ErrorCode != executor.ErrRuntimeStartFailed || res.ErrorMessage != "Antigravity 1.5.14 did not start: acp: Invalid params (-32602)" {
		t.Fatalf("result: %+v", res)
	}
	if len(w.got()) != 0 || len(h.modelRetries(id, runID)) != 0 {
		t.Fatalf("not tried again: %v", w.got())
	}
}

// A live switch agy refuses because it has no model list restarts the process, whose new session tries the model again
// until agy knows it.
func TestAntigravitySwitchWaitsForItsModelList(t *testing.T) {
	h, w := newAgyModelHarness(t, time.Minute)
	id := h.acpAgent(nil)
	h.exec(id, "hello")
	h.agyFile(".agy-unloaded", "")
	w.then(func(n int) {
		if n == 1 {
			h.removeAgyFile(".agy-unloaded")
		}
	})
	h.src.updateModel(id, func(s *agentconfig.Snapshot) { s.ThinkingLevel = level("low") })
	runID, res := h.execRun(id, "fake:config")
	if res.Outcome != executor.OutcomeCompleted || h.sessionModel(res) != "fake-low" || len(h.starts()) != 2 {
		t.Fatalf("the reply runs on the new level in a new process: %+v, %d starts", res, len(h.starts()))
	}
	want := []modelRetry{
		{typ: store.EventModelRetryStarted, attempt: 1, max: 4, delayMs: 1000, message: "acp: Unknown model ID: fake-low (-32602)"},
		{typ: store.EventModelRetryEnded, attempt: 1, success: true},
	}
	if got := h.modelRetries(id, runID); !slices.Equal(got, want) {
		t.Fatalf("run record:\n got %+v\nwant %+v", got, want)
	}
	if res, _ := h.exec(id, "fake:history"); res.Text != "history=2" {
		t.Fatalf("the session goes on: %q", res.Text)
	}
}

// A start keeps time to read the model list after its tries: with less of it left than the next wait and that reserve,
// it does not wait any more. Its failure still has agy's answer, as there is no try in the run record to keep it.
func TestAntigravityModelTriesKeepToTheStartTime(t *testing.T) {
	h, w := newAgyModelHarness(t, 10*time.Second)
	h.agyFile(".agy-unloaded", "")
	id := h.acpAgent(nil)
	runID, res := h.execRun(id, "hello")
	if res.ErrorCode != executor.ErrRuntimeStartFailed || res.ErrorMessage != agyUnreadable || len(w.got()) != 0 || len(h.modelRetries(id, runID)) != 0 {
		t.Fatalf("no tries within a 10 s start: %+v, waits %v", res, w.got())
	}
	h.removeAgyFile(".agy-unloaded")
	h.agyFile(".agy-models", "fake-low\tFake Model (Low)\n")
	h.agyFile(".agy-refused", "fake-high\n")
	runID, res = h.execRun(id, "hello")
	if res.ErrorCode != executor.ErrModelNotListed || len(w.got()) != 0 || len(h.modelRetries(id, runID)) != 0 ||
		res.ErrorMessage != "Antigravity does not offer Fake Model at thinking level high right now; choose another model or thinking level in the Agent's settings. Its answer: "+agyUnknown {
		t.Fatalf("a model not offered, no tries: %+v, waits %v", res, w.got())
	}
}
