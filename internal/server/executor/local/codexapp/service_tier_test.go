package codexapp_test

import (
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"testing"

	"loop-now/internal/server/executor/local/codexapp"
)

// tierObserver records the service tier changes Codex tells.
type tierObserver struct {
	observer
	tierMu  sync.Mutex
	changes []string
}

func (o *tierObserver) ServiceTierChanged(_, from, to string) {
	o.tierMu.Lock()
	o.changes = append(o.changes, from+">"+to)
	o.tierMu.Unlock()
}

func (o *tierObserver) seen() string {
	o.tierMu.Lock()
	defer o.tierMu.Unlock()
	return strings.Join(o.changes, ",")
}

func (h *harness) settings(text string) {
	h.t.Helper()
	if err := os.WriteFile(filepath.Join(h.home, "config.toml"), []byte(text), 0o600); err != nil {
		h.t.Fatal(err)
	}
}

// What Codex answers for each serviceTier a thread is opened with: none is the settings' (the tier it was saved with for
// a thread that continues), fast is priority, a tier the model does not have is Standard.
func TestThreadServiceTier(t *testing.T) {
	h := newHarness(t)
	h.settings("service_tier = \"fast\"\n")
	c := h.start()
	open := func(model, tier string) string {
		t.Helper()
		thread, err := c.StartThread(ctx(t), codexapp.ThreadOptions{Cwd: h.home, Model: model, ServiceTier: tier})
		if err != nil || thread == "" {
			t.Fatal(thread, err)
		}
		return c.ServiceTier()
	}
	for _, x := range []struct{ model, tier, want string }{
		{"gpt-test", "", "priority"}, {"gpt-test", "default", "default"}, {"gpt-test", "priority", "priority"}, {"gpt-test", "fast", "priority"},
		{"gpt-test", "ultrafast", "ultrafast"}, {"gpt-mini", "ultrafast", "default"}, {"gpt-mini", "nonsense", "default"},
	} {
		if got := open(x.model, x.tier); got != x.want {
			t.Errorf("%s at %q: Codex runs it at %q, want %q", x.model, x.tier, got, x.want)
		}
	}
	thread, _ := c.StartThread(ctx(t), codexapp.ThreadOptions{Cwd: h.home, Model: "gpt-test", ServiceTier: "default"})
	turn(t, c, thread, "hi", nil)
	other := h.start()
	if err := other.ResumeThread(ctx(t), thread, codexapp.ThreadOptions{Cwd: h.home, Model: "gpt-test"}); err != nil || other.ServiceTier() != "default" {
		t.Fatalf("a thread continues at the tier it last ran at, not the settings': %q %v", other.ServiceTier(), err)
	}
	if err := other.ResumeThread(ctx(t), thread, codexapp.ThreadOptions{Cwd: h.home, Model: "gpt-test", ServiceTier: "ultrafast"}); err != nil || other.ServiceTier() != "ultrafast" {
		t.Fatalf("continued at a chosen tier: %q %v", other.ServiceTier(), err)
	}
	if _, err := other.ForkThread(ctx(t), thread, "", codexapp.ThreadOptions{Cwd: h.home, Model: "gpt-test"}); err != nil || other.ServiceTier() != "priority" {
		t.Fatalf("a fork starts at the settings' tier: %q %v", other.ServiceTier(), err)
	}
}

// A turn's service tier holds for it and the turns after it; the observer hears of each change once. Changed settings
// (thread/settings/update) count for the next turn and a review alike.
func TestTurnServiceTier(t *testing.T) {
	h := newHarness(t)
	c := h.start()
	obs := &tierObserver{}
	c.SetObserver(obs)
	thread, _ := c.StartThread(ctx(t), codexapp.ThreadOptions{Cwd: h.home, Model: "gpt-test"})
	speed := func(tier string) string {
		t.Helper()
		r, err := c.Turn(ctx(t), "fake:speed", codexapp.TurnOptions{ThreadID: thread, Model: "gpt-test", ServiceTier: tier}, &sink{})
		if err != nil {
			t.Fatal(err)
		}
		return r.Text
	}
	for _, x := range []struct{ tier, want string }{
		{"", "sent=(nothing) speed=default"}, {"priority", "sent=priority speed=priority"}, {"", "sent=(nothing) speed=priority"},
		{"priority", "sent=priority speed=priority"}, {"default", "sent=default speed=default"},
	} {
		if got := speed(x.tier); got != x.want {
			t.Errorf("a turn at %q: %s, want %s", x.tier, got, x.want)
		}
	}
	if err := c.UpdateSettings(ctx(t), thread, "gpt-test", "", "ultrafast"); err != nil {
		t.Fatal(err)
	}
	r, err := c.Review(ctx(t), thread, codexapp.ReviewTarget{Type: "custom", Instructions: "fake:speed"}, &sink{})
	if err != nil || r.Text != "review speed=ultrafast" {
		t.Fatalf("a review after the settings changed: %+v %v", r, err)
	}
	if got := obs.seen(); got != "default>priority,priority>default,default>ultrafast" || c.ServiceTier() != "ultrafast" {
		t.Fatalf("changes heard: %s, now %s", got, c.ServiceTier())
	}
}

// The settings' service tier is read as it is now; nothing set is empty, and a refusal is an error.
func TestConfigServiceTier(t *testing.T) {
	h := newHarness(t)
	c := h.start()
	for _, x := range []struct{ settings, want string }{
		{"", ""}, {"service_tier = \"fast\"\n", "priority"}, {"service_tier = \"priority\"\n", "priority"},
		{"service_tier = \"default\"\n", "default"}, {"model = \"x\"\nservice_tier = \"flex\"\n", "flex"},
	} {
		h.settings(x.settings)
		if got, err := c.ConfigServiceTier(ctx(t), h.home); err != nil || got != x.want {
			t.Errorf("%q: %q %v, want %q", x.settings, got, err, x.want)
		}
	}
	if err := os.WriteFile(filepath.Join(h.home, ".fakecodex-config-fail"), nil, 0o600); err != nil {
		t.Fatal(err)
	}
	if got, err := c.ConfigServiceTier(ctx(t), ""); err == nil || got != "" {
		t.Fatalf("a refusal: %q %v", got, err)
	}
}

// The model list has each model's faster speeds with Codex's words; an older Codex lists none and says no thread's.
func TestListModelsServiceTiers(t *testing.T) {
	h := newHarness(t)
	models, err := h.start().ListModels(ctx(t))
	if err != nil || len(models) != 3 {
		t.Fatal(models, err)
	}
	if got := models[1].ServiceTiers; !slices.Equal(got, []codexapp.ServiceTier{{ID: "priority", Description: "1.5x speed"}}) {
		t.Fatalf("gpt-mini: %+v", got)
	}
	if len(models[0].ServiceTiers) != 3 || len(models[2].ServiceTiers) != 0 {
		t.Fatalf("models: %+v", models)
	}
	t.Setenv("FAKECODEX_NO_TIERS", "1")
	old := h.start()
	if models, err = old.ListModels(ctx(t)); err != nil || len(models) != 3 || models[0].ServiceTiers != nil {
		t.Fatalf("an older Codex: %+v %v", models, err)
	}
	if _, err := old.StartThread(ctx(t), codexapp.ThreadOptions{Cwd: h.home, Model: "gpt-test"}); err != nil || old.ServiceTier() != "" {
		t.Fatalf("an older Codex does not say the thread's tier: %q %v", old.ServiceTier(), err)
	}
}
