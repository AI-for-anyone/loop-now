package local

import (
	"bytes"
	"context"
	"log/slog"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"

	"github.com/google/uuid"

	"loop-now/internal/server/agentconfig"
	"loop-now/internal/server/executor"
)

// settings writes the person's Codex settings (config.toml).
func (h *codexHarness) settings(text string) {
	h.t.Helper()
	home := filepath.Join(h.realHome, ".codex")
	if err := os.MkdirAll(home, 0o700); err != nil {
		h.t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(home, "config.toml"), []byte(text), 0o600); err != nil {
		h.t.Fatal(err)
	}
}

// speedIs runs a turn and checks the service tier the driver sent with it and the one Codex ran it at.
func (h *codexHarness) speedIs(id uuid.UUID, when, sent, speed string) {
	h.t.Helper()
	res, _ := h.exec(id, "fake:speed")
	if want := "sent=" + sent + " speed=" + speed; res.Outcome != executor.OutcomeCompleted || res.Text != want {
		h.t.Fatalf("%s: %q (%s), want %q", when, res.Text, res.ErrorMessage, want)
	}
}

func (h *codexHarness) choose(id uuid.UUID, tier *string) {
	h.src.updateModel(id, func(s *agentconfig.Snapshot) { s.ServiceTier = tier })
}

// logBuffer collects the executor's log.
type logBuffer struct {
	mu sync.Mutex
	b  bytes.Buffer
}

func (l *logBuffer) Write(p []byte) (int, error) {
	l.mu.Lock()
	defer l.mu.Unlock()
	return l.b.Write(p)
}

func (l *logBuffer) String() string {
	l.mu.Lock()
	defer l.mu.Unlock()
	return l.b.String()
}

// A chosen speed goes with the next turn of the same process and thread; with none chosen again the thread goes back to
// the speed of the person's own Codex settings, as they are at that moment, though Codex keeps the last one it was given.
// Codex's answers are logged, and nothing else of the settings is.
func TestCodexServiceTierSwitchesInPlace(t *testing.T) {
	h := newCodexHarness(t, nil)
	log := &logBuffer{}
	h.e.log = slog.New(slog.NewTextHandler(log, nil))
	h.settings("service_tier = \"fast\"\n")
	id := h.codexAgent(nil)
	h.speedIs(id, "nothing chosen", "priority", "priority")
	pid := h.pid(id)
	h.choose(id, new("default"))
	if h.restartsNext(id) {
		t.Fatal("a new speed does not restart Codex")
	}
	h.speedIs(id, "Standard chosen", "default", "default")
	h.choose(id, new("ultrafast"))
	h.speedIs(id, "Ultrafast chosen", "ultrafast", "ultrafast")
	h.choose(id, new("default"))
	h.speedIs(id, "Standard again", "default", "default")
	h.choose(id, nil)
	h.speedIs(id, "nothing chosen again", "priority", "priority")
	h.settings("service_tier = \"ultrafast\"\n")
	h.speedIs(id, "the settings changed", "ultrafast", "ultrafast")
	h.settings("model = \"gpt-test\"\n")
	h.speedIs(id, "the settings name no speed any more", "default", "default")
	if res, _ := h.exec(id, "fake:history"); res.Text != "history=7" || h.pid(id) != pid || len(h.starts()) != 1 {
		t.Fatalf("one process and one conversation: %q, %d starts", res.Text, len(h.starts()))
	}
	for _, want := range []string{
		`msg="Codex opened the thread"`, "how=started model=gpt-test serviceTier=priority chosenServiceTier=\"\"",
		"serviceTier=default from=priority", "serviceTier=ultrafast from=default", "serviceTier=priority from=default",
	} {
		if !strings.Contains(log.String(), want) {
			t.Errorf("the log lacks %s:\n%s", want, log)
		}
	}
	if strings.Contains(log.String(), "fake-config-secret") {
		t.Fatal("the person's settings reached the log")
	}
}

// A thread that continues in a new process runs at the chosen speed, or at the settings' when none is chosen: Codex by
// itself would continue it at the one it last ran at.
func TestCodexServiceTierAfterRestart(t *testing.T) {
	h := newCodexHarness(t, nil)
	h.settings("service_tier = \"priority\"\n")
	id := h.codexAgent(func(s *agentconfig.Snapshot) { s.ServiceTier = new("default") })
	h.speedIs(id, "Standard chosen", "default", "default")
	restart := func() {
		h.t.Helper()
		pid := h.pid(id)
		h.src.update(id, func(s *agentconfig.Snapshot) { s.Prompt += "." })
		if !h.restartsNext(id) || pid == 0 {
			t.Fatal("a new Prompt restarts Codex")
		}
	}
	restart()
	h.speedIs(id, "restarted", "default", "default")
	restart()
	h.choose(id, nil)
	h.speedIs(id, "restarted with nothing chosen", "priority", "priority")
	h.choose(id, new("default"))
	h.speedIs(id, "Standard again", "default", "default")
	h.settings("")
	restart()
	h.choose(id, nil)
	h.speedIs(id, "restarted with nothing chosen or set", "default", "default")
	if res, _ := h.exec(id, "fake:history"); res.Text != "history=5" || len(h.starts()) != 4 {
		t.Fatalf("one conversation: %q, %d starts", res.Text, len(h.starts()))
	}
}

// With no speed chosen or set nothing is sent: Codex decides, as before there was a choice. The same with an older Codex
// that knows no speeds, and when the settings cannot be read.
func TestCodexServiceTierLeftToCodex(t *testing.T) {
	h := newCodexHarness(t, func(o *Options) { o.Passthrough = append(o.Passthrough, "FAKECODEX_NO_TIERS") })
	h.speedIs(h.codexAgent(nil), "nothing chosen or set", "(nothing)", "default")
	h.settings("service_tier = \"priority\"\n")
	if err := os.WriteFile(filepath.Join(h.realHome, ".codex", ".fakecodex-config-fail"), nil, 0o600); err != nil {
		t.Fatal(err)
	}
	h.speedIs(h.codexAgent(nil), "settings that cannot be read", "(nothing)", "priority")
	h.settings("")
	h.env["FAKECODEX_NO_TIERS"] = "1"
	h.speedIs(h.codexAgent(nil), "an older Codex", "(nothing)", "default")
	list, err := h.e.CodexModels(context.Background())
	if err != nil || len(list.Models) != 3 || list.Models[0].ServiceTiers != nil {
		t.Fatalf("models of an older Codex: %+v %v", list, err)
	}
}

// A speed that only the old model had is not sent for the new one, and one the model does not have runs at Standard
// without an error.
func TestCodexServiceTierWithAnotherModel(t *testing.T) {
	h := newCodexHarness(t, nil)
	h.settings("service_tier = \"priority\"\n")
	id := h.codexAgent(func(s *agentconfig.Snapshot) { s.ServiceTier = new("ultrafast") })
	h.speedIs(id, "Ultrafast", "ultrafast", "ultrafast")
	pid := h.pid(id)
	h.src.updateModel(id, func(s *agentconfig.Snapshot) {
		s.ModelID, s.ThinkingLevel, s.ServiceTier = "gpt-mini", level("low"), nil
	})
	h.speedIs(id, "another model, nothing chosen", "priority", "priority")
	h.choose(id, new("ultrafast"))
	h.speedIs(id, "a speed the model lost", "ultrafast", "default")
	if h.pid(id) != pid {
		t.Fatal("the process stays")
	}
}

// /review right after a change runs at the new speed: review/start takes none, so the thread's settings get it first.
func TestCodexReviewServiceTier(t *testing.T) {
	h := newCodexHarness(t, nil)
	h.settings("service_tier = \"priority\"\n")
	id := h.codexAgent(nil)
	h.exec(id, "hi")
	review := h.codexCommand(id, "/review")
	for _, c := range []struct {
		tier *string
		want string
	}{{new("default"), "default"}, {new("ultrafast"), "ultrafast"}, {nil, "priority"}} {
		h.choose(id, c.tier)
		if res, _ := h.command(id, review, "/review fake:speed"); res.Text != "review speed="+c.want {
			t.Fatalf("a review at %s: %+v", c.want, res)
		}
	}
}

// The model list has the speeds with Codex's words and the one the person's settings choose.
func TestCodexModelsServiceTiers(t *testing.T) {
	h := newCodexHarness(t, nil)
	h.settings("service_tier = \"fast\"\n")
	list, err := h.e.CodexModels(context.Background())
	if err != nil || len(list.Models) != 3 {
		t.Fatal(list, err)
	}
	if m := list.Models[1]; m.DefaultServiceTier != "priority" || len(m.ServiceTiers) != 1 || m.ServiceTiers[0].ID != "priority" || m.ServiceTiers[0].Description != "1.5x speed" {
		t.Fatalf("gpt-mini: %+v", m)
	}
}
