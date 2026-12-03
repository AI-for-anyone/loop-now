package app_test

import (
	"encoding/json"
	"os"
	"path/filepath"
	"slices"
	"testing"
	"time"

	"loop-now/internal/server/apitypes"
	"loop-now/internal/server/app"
	"loop-now/internal/server/config"
	"loop-now/internal/testutil/fakecodexbin"
)

// codexModelsWorld starts the app on fake Codex whose home is codexHome, with the given ages for re-reading its models;
// prepare, when given, sets up that home before the app starts (the app reads Codex's list as soon as it starts).
func codexModelsWorld(t *testing.T, maxAge, staleAge time.Duration, prepare func(codexHome string)) (*server, string) {
	w := newWorld(t)
	realHome := t.TempDir()
	codexHome := filepath.Join(realHome, ".codex")
	if err := os.MkdirAll(codexHome, 0o700); err != nil {
		t.Fatal(err)
	}
	setCodexModels(t, codexHome, "gpt-old")
	if prepare != nil {
		prepare(codexHome)
	}
	w.options = func(o *app.Options) {
		o.CodexBin = fakecodexbin.Path(t)
		o.RealHome = func() (string, error) { return realHome, nil }
		o.CodexModelsMaxAge, o.CodexModelsStaleAge = maxAge, staleAge
	}
	s := w.start(func(c *config.Config) { c.CodexModelsRefresh = time.Hour })
	return s, codexHome
}

func setCodexModels(t *testing.T, codexHome string, ids ...string) {
	t.Helper()
	var models []map[string]any
	for _, id := range ids {
		models = append(models, map[string]any{"id": id, "model": id, "displayName": id, "hidden": false, "isDefault": len(models) == 0,
			"defaultReasoningEffort": "low", "inputModalities": []string{"text"}, "supportedReasoningEfforts": []any{map[string]any{"reasoningEffort": "low"}}})
	}
	b, _ := json.Marshal(models)
	if err := os.WriteFile(filepath.Join(codexHome, ".fakecodex-models.json"), b, 0o600); err != nil {
		t.Fatal(err)
	}
}

func (s *server) codexModels() []string {
	s.t.Helper()
	code, body := s.call("GET", "/model-providers/codex-cli/models", nil)
	if code != 200 {
		return nil
	}
	var list apitypes.ModelList
	if json.Unmarshal(body, &list) != nil {
		return nil
	}
	var ids []string
	for _, m := range list.Models {
		ids = append(ids, m.ID)
	}
	return ids
}

func (s *server) waitCodexModel(id string) {
	s.t.Helper()
	for deadline := time.Now().Add(10 * time.Second); time.Now().Before(deadline); time.Sleep(50 * time.Millisecond) {
		if slices.Contains(s.codexModels(), id) {
			return
		}
	}
	s.t.Fatalf("Codex's model %s did not show; the list is %v", id, s.codexModels())
}

// Reading the model list reads Codex's list again in the background once it is older than the limit: the read that
// notices returns the list it has, a later one shows the new list.
func TestCodexModelsReadAgainWhenOld(t *testing.T) {
	s, codexHome := codexModelsWorld(t, 100*time.Millisecond, 0, nil)
	defer s.stop()
	s.must(200, "GET", "/runtimes?refresh=true", nil)
	if got := s.codexModels(); !slices.Equal(got, []string{"gpt-old"}) {
		t.Fatalf("the list read at the refresh: %v", got)
	}
	setCodexModels(t, codexHome, "gpt-new")
	time.Sleep(150 * time.Millisecond)
	s.waitCodexModel("gpt-new")
}

// A list read while Codex's login was rejected may be out of date: it is read again at the first read of the lists once
// the login works, without waiting for the usual limit; after that, the usual limit applies again. (A model a newer
// list leaves out is kept for a while, so the lists are checked for the models they add.)
func TestCodexModelsReadAgainAfterARejectedLogin(t *testing.T) {
	var revoked string
	s, codexHome := codexModelsWorld(t, time.Hour, 100*time.Millisecond, func(codexHome string) {
		revoked = filepath.Join(codexHome, ".fakecodex-revoked")
		if err := os.WriteFile(revoked, nil, 0o600); err != nil {
			t.Fatal(err)
		}
		setCodexModels(t, codexHome, "gpt-cached")
	})
	defer s.stop()
	s.must(200, "GET", "/runtimes?refresh=true", nil)
	if got := s.codexModels(); !slices.Equal(got, []string{"gpt-cached"}) {
		t.Fatalf("the list Codex answered from its cache: %v", got)
	}
	if err := os.Remove(revoked); err != nil { // the user logs in again
		t.Fatal(err)
	}
	setCodexModels(t, codexHome, "gpt-new")
	time.Sleep(150 * time.Millisecond)
	s.waitCodexModel("gpt-new")
	setCodexModels(t, codexHome, "gpt-newer")
	for range 5 {
		time.Sleep(100 * time.Millisecond)
		if got := s.codexModels(); slices.Contains(got, "gpt-newer") || !slices.Contains(got, "gpt-new") {
			t.Fatalf("a fresh list waits for the usual limit: %v", got)
		}
	}
}

// codexLogin is Codex's login state in GET /runtimes?refresh=true ("" when it has none).
func (s *server) codexLogin() string {
	s.t.Helper()
	var list struct {
		Runtimes []struct {
			ID    string `json:"id"`
			Login *struct {
				State string `json:"state"`
			} `json:"login"`
		} `json:"runtimes"`
	}
	if err := json.Unmarshal(s.must(200, "GET", "/runtimes?refresh=true", nil), &list); err != nil {
		s.t.Fatal(err)
	}
	for _, r := range list.Runtimes {
		if r.ID == "codex" && r.Login != nil {
			return r.Login.State
		}
	}
	return ""
}

// On a computer where Codex never ran (no ~/.codex), the check still reads Codex's login and its model list; checking
// again alone picks up a login or logout done meanwhile, and a model list that cannot be read does not change the
// login state.
func TestCodexLoginOnAFreshHome(t *testing.T) {
	w := newWorld(t)
	realHome := t.TempDir()
	w.options = func(o *app.Options) {
		o.CodexBin = fakecodexbin.Path(t)
		o.RealHome = func() (string, error) { return realHome, nil }
	}
	s := w.start(func(c *config.Config) { c.CodexModelsRefresh = time.Hour })
	defer s.stop()
	codexHome := filepath.Join(realHome, ".codex")
	if got := s.codexLogin(); got != "logged_in" {
		t.Fatalf("a fresh home: %q", got)
	}
	if got := s.codexModels(); len(got) == 0 {
		t.Fatal("the models of Codex on a fresh home should be listed")
	}
	logout := filepath.Join(codexHome, ".fakecodex-logged-out")
	if err := os.WriteFile(logout, nil, 0o600); err != nil {
		t.Fatal(err)
	}
	if got := s.codexLogin(); got != "logged_out" {
		t.Fatalf("after logging out: %q", got)
	}
	if err := os.WriteFile(filepath.Join(codexHome, ".fakecodex-models-fail"), nil, 0o600); err != nil {
		t.Fatal(err)
	}
	if got := s.codexLogin(); got != "logged_out" {
		t.Fatalf("logged out while the model list fails: %q", got)
	}
	if err := os.Remove(logout); err != nil { // the person logs in
		t.Fatal(err)
	}
	if got := s.codexLogin(); got != "logged_in" {
		t.Fatalf("after logging in: %q", got)
	}
}
