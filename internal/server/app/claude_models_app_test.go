package app_test

import (
	"encoding/json"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"

	"loop-now/internal/server/apitypes"
	"loop-now/internal/server/app"
	"loop-now/internal/server/config"
	"loop-now/internal/testutil/claudemodels"
	"loop-now/internal/testutil/fakeclaudebin"
)

func setClaudeModels(t *testing.T, home string, rows []claudemodels.Row) {
	t.Helper()
	b, err := json.Marshal(map[string]any{"models": rows, "sizes": map[string]int{"claude-opus-4-6": 200000}})
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(home, ".fakeclaude-models.json"), b, 0o600); err != nil {
		t.Fatal(err)
	}
}

func (s *server) claudeModels() []apitypes.Model {
	s.t.Helper()
	return decode[apitypes.ModelList](s.t, s.must(200, "GET", "/model-providers/claude-code/models", nil)).Models
}

func claudeModel(t *testing.T, models []apitypes.Model, id string) apitypes.Model {
	t.Helper()
	i := slices.IndexFunc(models, func(m apitypes.Model) bool { return m.ID == id })
	if i < 0 {
		t.Fatalf("no model %s in %+v", id, models)
	}
	return models[i]
}

// Claude Code's models are the ones the claude on this computer lists. They are there before anything is dispatched, so
// a message a restart left waiting for an Agent set to a version finds it; the sizes come a moment later. The API tells
// the names that follow the newest version apart from the versions. The list follows the CLI without a new build.
func TestClaudeModelsOfTheLocalCLI(t *testing.T) {
	w := newWorld(t)
	home := t.TempDir()
	setClaudeModels(t, home, claudemodels.Recorded(t))
	w.options = func(o *app.Options) {
		o.ClaudeBin = fakeclaudebin.Path(t)
		o.RealHome = func() (string, error) { return home, nil }
		o.CodexModelsMaxAge = time.Hour
	}
	start := func() *server { return w.start(func(c *config.Config) { c.CodexModelsRefresh = time.Hour }) }
	s := start()
	models := s.claudeModels()
	if len(models) != 18 {
		t.Fatalf("the list right after the start: %+v", models)
	}
	opus, version := claudeModel(t, models, "opus"), claudeModel(t, models, "claude-opus-5-5")
	if opus.FollowsLatest == nil || opus.FollowsLatest.Now == nil || opus.FollowsLatest.Now.ID != "claude-opus-5-6" || opus.FollowsLatest.Now.Name != "Claude Opus 5.6" {
		t.Fatalf("opus says what it stands for: %+v", opus)
	}
	if version.FollowsLatest != nil || version.Name != "Claude Opus 5.5" {
		t.Fatalf("a version stays what it is: %+v", version)
	}
	s.must(200, "GET", "/runtimes?refresh=true", nil) // waits for the read, and so for the sizes
	if models = s.claudeModels(); claudeModel(t, models, "claude-opus-4-6").ContextWindow != 200000 || claudeModel(t, models, "opus").ContextWindow != 1000000 {
		t.Fatalf("sizes: %+v", models)
	}

	path, _ := s.createAgent("pinned")
	s.must(200, "PATCH", path, map[string]any{"model": map[string]string{"provider": "claude-code", "modelId": "claude-opus-5-5"}, "thinkingLevel": "xhigh"})
	run := func(s *server) string {
		t.Helper()
		s.must(202, "POST", path+"/messages", map[string]any{"text": "fake:model"})
		s.waitIdle(path)
		r := s.replies(path)
		return r[len(r)-1].Text
	}
	if got := run(s); got != "model=claude-opus-5-5 effort=xhigh" {
		t.Fatalf("runs on the version chosen: %q", got)
	}
	if code, body := s.call("PATCH", path, map[string]any{"model": map[string]string{"provider": "claude-code", "modelId": "claude-opus-4-6"}, "thinkingLevel": "xhigh"}); code != 422 || !strings.Contains(string(body), "thinkingLevel") {
		t.Fatalf("a level the version does not have: %d %s", code, body)
	}
	s.stop()

	s = start()
	defer s.stop()
	if got := run(s); got != "model=claude-opus-5-5 effort=xhigh" {
		t.Fatalf("a message right after the restart: %q", got)
	}
	rows := slices.DeleteFunc(claudemodels.Recorded(t), func(r claudemodels.Row) bool { return r.Text("value") == "claude-opus-5" })
	for _, r := range rows {
		if r.Text("value") == "opus" {
			r["resolvedModel"], r["displayName"] = "claude-opus-5-7", "Opus 5.7"
		}
	}
	setClaudeModels(t, home, rows)
	s.must(200, "GET", "/runtimes?refresh=true", nil)
	models = s.claudeModels()
	if m := claudeModel(t, models, "opus"); m.FollowsLatest.Now.Name != "Claude Opus 5.7" {
		t.Fatalf("opus moved on: %+v", m.FollowsLatest.Now)
	}
	claudeModel(t, models, "claude-opus-5-7")
}

// Without a claude, signed out, or with one too old to list models, the four names are there as before.
func TestClaudeModelsWithoutAListInTheApp(t *testing.T) {
	names := []string{"fable", "opus", "sonnet", "haiku"}
	for _, c := range []struct {
		name string
		set  func(o *app.Options, home string)
	}{
		{"not installed", func(*app.Options, string) {}},
		{"too old", func(o *app.Options, _ string) { o.ClaudeBin = fakeclaudebin.Path(t) }},
		{"signed out", func(o *app.Options, home string) {
			o.ClaudeBin = fakeclaudebin.Path(t)
			setClaudeModels(t, home, claudemodels.Recorded(t)[:5])
			if err := os.WriteFile(filepath.Join(home, ".fakeclaude-logged-out"), nil, 0o600); err != nil {
				t.Fatal(err)
			}
		}},
	} {
		t.Run(c.name, func(t *testing.T) {
			w := newWorld(t)
			home := t.TempDir()
			w.options = func(o *app.Options) {
				o.RealHome = func() (string, error) { return home, nil }
				c.set(o, home)
			}
			s := w.start(func(cfg *config.Config) { cfg.CodexModelsRefresh = time.Hour })
			defer s.stop()
			s.must(200, "GET", "/runtimes?refresh=true", nil)
			var got []string
			for _, m := range s.claudeModels() {
				got = append(got, m.ID)
				if m.FollowsLatest == nil || m.FollowsLatest.Now != nil || len(m.ThinkingLevels) != 5 {
					t.Errorf("%+v", m)
				}
			}
			if !slices.Equal(got, names) {
				t.Fatalf("models: %v", got)
			}
		})
	}
}
