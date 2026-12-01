package picli_test

import (
	"context"
	"os"
	"path/filepath"
	"runtime"
	"slices"
	"testing"

	"loop-now/internal/server/picli"
	"loop-now/internal/testutil/fakepibin"
)

// pi is found on the login shell's PATH, in order, with the directory it was found in.
func TestFind(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("executable bits")
	}
	empty, first, second := t.TempDir(), t.TempDir(), t.TempDir()
	for _, dir := range []string{first, second} {
		if err := os.WriteFile(filepath.Join(dir, "pi"), []byte("#!/bin/sh\n"), 0o755); err != nil {
			t.Fatal(err)
		}
	}
	if err := os.WriteFile(filepath.Join(empty, "pi"), []byte("not executable"), 0o644); err != nil {
		t.Fatal(err)
	}
	got, err := picli.Find([]string{"relative", empty, first, second})
	real, _ := filepath.EvalSymlinks(filepath.Join(first, "pi"))
	if err != nil || got.Path != real || got.Dir != first {
		t.Fatalf("found %+v %v", got, err)
	}
	if _, err := picli.Find([]string{empty}); err != picli.ErrNotFound {
		t.Fatalf("not found: %v", err)
	}
}

// Pi's agent directory is PI_CODING_AGENT_DIR when it is absolute, else ~/.pi/agent.
func TestAgentDir(t *testing.T) {
	env := map[string]string{}
	getenv := func(k string) string { return env[k] }
	if got := picli.AgentDir(getenv, "/home/p"); got != filepath.Join("/home/p", ".pi", "agent") {
		t.Fatalf("default: %s", got)
	}
	env["PI_CODING_AGENT_DIR"] = "relative"
	if got := picli.AgentDir(getenv, "/home/p"); got != filepath.Join("/home/p", ".pi", "agent") {
		t.Fatalf("relative ignored: %s", got)
	}
	abs := filepath.Join(t.TempDir(), "pi-agent")
	env["PI_CODING_AGENT_DIR"] = abs
	if got := picli.AgentDir(getenv, "/home/p"); got != abs {
		t.Fatalf("from the environment: %s", got)
	}
}

// The helper environment holds HOME, PATH, the agent directory and USER, and extra variables cannot override them.
func TestEnv(t *testing.T) {
	got := picli.Env(picli.EnvOptions{Home: "/h", AgentDir: "/h/.pi/agent", User: "u", Path: []string{"/a", "/b"},
		Extra: []string{"LANG=C", "HOME=/x", "PI_CODING_AGENT_DIR=/y"}})
	want := []string{"HOME=/h", "PATH=/a" + string(os.PathListSeparator) + "/b", "PI_CODING_AGENT_DIR=/h/.pi/agent", "USER=u", "LOGNAME=u", "LANG=C"}
	if !slices.Equal(got, want) {
		t.Fatalf("env %v", got)
	}
	if got := picli.PathWith([]string{"/a"}, "/b"); !slices.Equal(got, []string{"/a", "/b"}) {
		t.Fatalf("path with: %v", got)
	}
	if got := picli.PathWith([]string{"/a", "/b"}, "/b"); !slices.Equal(got, []string{"/a", "/b"}) {
		t.Fatalf("path with a directory already in it: %v", got)
	}
}

// The version comes from pi --version and is compared numerically.
func TestVersion(t *testing.T) {
	bin := fakepibin.Path(t)
	env := picli.Env(picli.EnvOptions{Home: t.TempDir(), AgentDir: t.TempDir(), Path: []string{"/usr/bin", "/bin"}})
	v, err := picli.Version(context.Background(), bin, env)
	if err != nil || !picli.AtLeast(v, "1.5.1") {
		t.Fatalf("version %q %v", v, err)
	}
	if picli.AtLeast("1.3.9", "1.4.0") || !picli.AtLeast("1.7.0", "1.4.0") || !picli.AtLeast("1.10.0", "1.4.0") {
		t.Fatal("version comparison")
	}
}

// Models are read from get_available_models with the thinking levels Pi offers for each; models that are not chat
// models are left out.
func TestParseModels(t *testing.T) {
	data := []byte(`{"models":[
		{"id":"claude-x","name":"Claude X","provider":"anthropic","reasoning":true,"input":["text","image"],"contextWindow":200000,"maxTokens":64000},
		{"id":"gpt-y","name":"GPT Y","provider":"openai-codex","reasoning":true,"input":["text"],"thinkingLevelMap":{"minimal":null,"xhigh":"xhigh"}},
		{"id":"plain","provider":"local","reasoning":false},
		{"id":"maxonly","name":"M","provider":"p","reasoning":true,"thinkingLevelMap":{"off":null,"minimal":null,"low":null,"medium":null,"max":"max"}},
		{"id":"img","name":"Image","provider":"radius","type":"image"},
		{"id":"","provider":"x"}
	]}`)
	got, err := picli.ParseModels(data)
	if err != nil {
		t.Fatal(err)
	}
	if len(got) != 4 {
		t.Fatalf("models %+v", got)
	}
	check := func(m picli.Model, provider, id, name string, levels []string, def string) {
		t.Helper()
		if m.Provider != provider || m.ID != id || m.Name != name || !slices.Equal(m.ThinkingLevels, levels) || m.DefaultThinkingLevel != def {
			t.Fatalf("model %+v", m)
		}
	}
	check(got[0], "anthropic", "claude-x", "Claude X", []string{"off", "minimal", "low", "medium", "high"}, "medium")
	if got[0].ContextWindow != 200000 || got[0].MaxTokens != 64000 || !slices.Equal(got[0].Input, []string{"text", "image"}) {
		t.Fatalf("details %+v", got[0])
	}
	check(got[1], "openai-codex", "gpt-y", "GPT Y", []string{"off", "low", "medium", "high", "xhigh"}, "medium")
	check(got[2], "local", "plain", "plain", []string{"off"}, "off")
	check(got[3], "p", "maxonly", "M", []string{"high", "max"}, "high")
	if got[2].Input == nil {
		t.Fatal("input is never nil")
	}
	if _, err := picli.ParseModels([]byte(`[`)); err == nil {
		t.Fatal("bad answer")
	}
}
