package local

import (
	"context"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"loop-now/internal/server/acpcli"
)

// Pi's models come from the pi on this computer (RPC get_available_models), with the thinking levels Pi offers; a list
// with models means it is logged in, an empty one that it is not. The read runs Pi with its own agent directory and
// none of the person's extensions or project files.
func TestPiModels(t *testing.T) {
	h := newHarness(t, func(o *Options) { o.Passthrough = append(o.Passthrough, "FAKEPI_MODELS", "FAKEPI_DUMP") }, "")
	dump := filepath.Join(t.TempDir(), "dump.json")
	h.env["FAKEPI_DUMP"] = dump
	if h.e.PiLoginState() != "" {
		t.Fatal("no login conclusion before a read")
	}
	models, err := h.e.PiModels(context.Background())
	if err != nil || len(models) != 5 || models[0].Provider != "anthropic" || models[2].ID != "gpt-6.1-sol" || !slices.Contains(models[2].ThinkingLevels, "xhigh") {
		t.Fatalf("models: %+v %v", models, err)
	}
	if h.e.PiLoginState() != acpcli.LoggedIn {
		t.Fatalf("login: %s", h.e.PiLoginState())
	}
	d := readDump(t, dump)
	if d.Env["PI_CODING_AGENT_DIR"] != filepath.Join(h.root, "real-home", ".pi", "agent") || d.Env["HOME"] != filepath.Join(h.root, "real-home") {
		t.Fatalf("env: %v", d.Env)
	}
	for _, f := range []string{"--no-session", "--no-extensions", "--no-approve", "--no-mcp"} {
		if !slices.Contains(d.Args, f) {
			t.Fatalf("missing %s: %v", f, d.Args)
		}
	}
	empty := filepath.Join(t.TempDir(), "models.json")
	if err := os.WriteFile(empty, []byte(`[]`), 0o600); err != nil {
		t.Fatal(err)
	}
	h.env["FAKEPI_MODELS"] = empty
	if models, err := h.e.PiModels(context.Background()); err != nil || len(models) != 0 || h.e.PiLoginState() != acpcli.LoggedOut {
		t.Fatalf("no models: %+v %v %s", models, err, h.e.PiLoginState())
	}
	missing := newHarness(t, func(o *Options) {
		o.PiBin = ""
		o.UserPath = func(context.Context) []string { return []string{t.TempDir()} }
	}, "")
	if _, err := missing.e.PiModels(context.Background()); err == nil || !strings.Contains(err.Error(), "PATH") {
		t.Fatalf("pi not installed: %v", err)
	}
}

// The Pi directory each Agent had before Pi was installed separately (with the model credentials written for it) is
// deleted at startup; nothing else in the Agent's folder is touched.
func TestRemoveRetiredPiDirs(t *testing.T) {
	h := newHarness(t, nil, "")
	var keep []string
	for i := range 2 {
		root := filepath.Join(h.root, "agents", "agent-"+string(rune('a'+i)))
		if err := os.MkdirAll(filepath.Join(root, "pi"), 0o700); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(filepath.Join(root, "pi", "auth.json"), []byte(`{}`), 0o600); err != nil {
			t.Fatal(err)
		}
		if err := os.MkdirAll(filepath.Join(root, "sessions"), 0o700); err != nil {
			t.Fatal(err)
		}
		keep = append(keep, filepath.Join(root, "sessions"))
	}
	if n, err := h.e.RemoveRetiredPiDirs(); err != nil || n != 2 {
		t.Fatalf("removed %d %v", n, err)
	}
	if n, err := h.e.RemoveRetiredPiDirs(); err != nil || n != 0 {
		t.Fatalf("again: %d %v", n, err)
	}
	for _, k := range keep {
		if _, err := os.Stat(k); err != nil {
			t.Fatalf("%s should stay: %v", k, err)
		}
	}
}
