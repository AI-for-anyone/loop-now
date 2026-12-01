package app_test

import (
	"bytes"
	"encoding/json"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"loop-now/internal/server/apitypes"
	"loop-now/internal/server/app"
	"loop-now/internal/server/config"
	"loop-now/internal/testutil/fakecodexbin"
)

// lockedBuffer collects the server's log across goroutines.
type lockedBuffer struct {
	mu  sync.Mutex
	buf bytes.Buffer
}

func (b *lockedBuffer) Write(p []byte) (int, error) {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.buf.Write(p)
}

func (b *lockedBuffer) String() string {
	b.mu.Lock()
	defer b.mu.Unlock()
	return b.buf.String()
}

// setCodexLevelModels makes the fake Codex list ids, each with the efforts low and high (low by default).
func setCodexLevelModels(t *testing.T, codexHome string, ids ...string) {
	t.Helper()
	models := []map[string]any{}
	for _, id := range ids {
		models = append(models, map[string]any{"id": id, "model": id, "displayName": id, "hidden": false, "isDefault": len(models) == 0, "defaultReasoningEffort": "low",
			"inputModalities": []string{"text"}, "supportedReasoningEfforts": []any{map[string]any{"reasoningEffort": "low"}, map[string]any{"reasoningEffort": "high"}}})
	}
	b, _ := json.Marshal(models)
	if err := os.WriteFile(filepath.Join(codexHome, ".fakecodex-models.json"), b, 0o600); err != nil {
		t.Fatal(err)
	}
}

// A Codex list that leaves out the model an Agent is set to (Codex answering without its online list) keeps the model:
// the pickers still list it, the change is logged once, and a message runs on it with the Agent's saved model and level.
// Listed again, it is logged as back. After a restart, a list that never had it fails the run with model_not_listed
// and a message naming Codex and the model, not an internal error.
func TestCodexModelLeftOutStillRuns(t *testing.T) {
	w := newWorld(t)
	logs := &lockedBuffer{}
	w.logTo = logs
	realHome := t.TempDir()
	codexHome := filepath.Join(realHome, ".codex")
	if err := os.MkdirAll(codexHome, 0o700); err != nil {
		t.Fatal(err)
	}
	setCodexLevelModels(t, codexHome, "gpt-6.1", "gpt-6.2-astra")
	w.options = func(o *app.Options) {
		o.CodexBin = fakecodexbin.Path(t)
		o.RealHome = func() (string, error) { return realHome, nil }
		o.CodexModelsMaxAge = time.Hour
	}
	start := func() *server { return w.start(func(c *config.Config) { c.CodexModelsRefresh = time.Hour }) }
	s := start()
	s.must(200, "GET", "/runtimes?refresh=true", nil)
	path, _ := s.createAgent("codex Agent")
	s.must(200, "PATCH", path, map[string]any{"model": map[string]string{"provider": "codex-cli", "modelId": "gpt-6.2-astra"}, "thinkingLevel": "high"})

	setCodexLevelModels(t, codexHome, "gpt-6.1")
	s.must(200, "GET", "/runtimes?refresh=true", nil)
	if got := s.codexModels(); !slices.Equal(got, []string{"gpt-6.1", "gpt-6.2-astra"}) {
		t.Fatalf("the pickers still list the model left out: %v", got)
	}
	if !logged(logs, "left out", "gpt-6.2-astra") {
		t.Fatalf("the model left out is logged:\n%s", logs.String())
	}
	s.must(202, "POST", path+"/messages", map[string]any{"text": "fake:config"})
	s.waitIdle(path)
	r := s.replies(path)
	last := r[len(r)-1]
	if last.Run.Status != "completed" {
		t.Fatalf("the run on the model left out: %+v", last.Run)
	}
	var cfg struct{ Model, Effort string }
	if err := json.Unmarshal([]byte(last.Text), &cfg); err != nil || cfg.Model != "gpt-6.2-astra" || cfg.Effort != "high" {
		t.Fatalf("runs with the saved model and level: %q %v", last.Text, err)
	}

	setCodexLevelModels(t, codexHome, "gpt-6.2-astra", "gpt-6.1")
	s.must(200, "GET", "/runtimes?refresh=true", nil)
	if !logged(logs, "lists again", "gpt-6.2-astra") {
		t.Fatalf("the model listed again is logged:\n%s", logs.String())
	}
	s.stop()

	setCodexLevelModels(t, codexHome, "gpt-6.1")
	s = start()
	defer s.stop()
	s.must(200, "GET", "/runtimes?refresh=true", nil)
	s.must(202, "POST", path+"/messages", map[string]any{"text": "hi"})
	s.waitIdle(path)
	page := decode[apitypes.MessagePage](t, s.must(200, "GET", path+"/messages?limit=200", nil))
	run := page.Messages[len(page.Messages)-1].Run
	if run.Status != "failed" || run.ErrorCode == nil || *run.ErrorCode != "model_not_listed" || run.ErrorMessage == nil ||
		*run.ErrorMessage != "Codex does not list gpt-6.2-astra right now; try again shortly or choose another model." {
		t.Fatalf("a model never listed since the start: %+v", run)
	}
}

// logged reports whether one line of the log has every part.
func logged(logs *lockedBuffer, parts ...string) bool {
	for line := range strings.SplitSeq(logs.String(), "\n") {
		if !slices.ContainsFunc(parts, func(p string) bool { return !strings.Contains(line, p) }) {
			return true
		}
	}
	return false
}
