package local

import (
	"context"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"

	"loop-now/internal/server/agentconfig"
	"loop-now/internal/server/executor"
	"loop-now/internal/server/store"
)

// After Pi starts, its command list is read and stored in the Agent directory (Pi is not started separately just to
// list commands): the Agent's Skills and the platform's own loopctl Skill are listed as skill commands. A command Pi
// handles itself ends the turn completed, CommandHandled, with no reply; a /xxx that Pi does not know is passed to
// the model as usual.
func TestPiCommandsCachedAndHandled(t *testing.T) {
	h := newHarness(t, nil, "")
	skill := h.src.blob("---\nname: review\ndescription: d\n---\nreview body\n")
	id := h.agent(func(s *agentconfig.Snapshot) {
		s.Skills = []agentconfig.SkillSnapshot{{Name: "review", Files: []store.SkillFile{{Path: "SKILL.md", SHA256: skill}}}}
	})
	if c, err := h.e.Commands(id); err != nil || c != nil {
		t.Fatalf("never started: %+v %v", c, err)
	}
	if res, _ := h.exec(id, "hi"); res.Outcome != executor.OutcomeCompleted || res.CommandHandled {
		t.Fatalf("plain message: %+v", res)
	}
	var cached *executor.RuntimeCommands
	for deadline := time.Now().Add(5 * time.Second); time.Now().Before(deadline); time.Sleep(20 * time.Millisecond) {
		if c, err := h.e.Commands(id); err == nil && c != nil {
			cached = c
			break
		}
	}
	if cached == nil || cached.CapturedAt.IsZero() {
		t.Fatalf("command list: %+v", cached)
	}
	byName := map[string]executor.RuntimeCommand{}
	for _, c := range cached.Commands {
		byName[c.Name] = c
		if c.Source == "extension" {
			t.Fatalf("no extension commands without plugin extensions: %+v", cached.Commands)
		}
	}
	if _, ok := byName["skill:loopctl"]; !ok {
		t.Fatalf("the platform's own skill should be listed too: %+v", cached.Commands)
	}
	if skill := byName["skill:review"]; skill.Name != "skill:review" || skill.Source != "skill" || !skill.Skill || skill.Origin != originLoopNow || cached.Runtime != "pi" {
		t.Fatalf("skill command: %+v (%s)", skill, cached.Runtime)
	}
	if res, _ := h.exec(id, "!handled"); res.Outcome != executor.OutcomeCompleted || !res.CommandHandled || res.Text != "" {
		t.Fatalf("a command Pi handles itself: %+v", res)
	}
	if res, _ := h.exec(id, "/unknown x"); res.Outcome != executor.OutcomeCompleted || res.CommandHandled || res.Text == "" {
		t.Fatalf("an unknown command should go to the model: %+v", res)
	}
}

// The command list is saved before stopping the process returns, also when Pi answers only as it is stopped: once
// Shutdown returns nothing writes in the Agent's folder any more (a late write made removing the folder fail).
func TestPiCommandsSavedBeforeStopReturns(t *testing.T) {
	h := newHarness(t, func(o *Options) { o.Passthrough = append(o.Passthrough, "FAKEPI_COMMANDS_AT_EXIT") }, "")
	h.env["FAKEPI_COMMANDS_AT_EXIT"] = "1"
	id := h.agent(nil)
	if res, _ := h.exec(id, "hi"); res.Outcome != executor.OutcomeCompleted {
		t.Fatalf("reply: %+v", res)
	}
	if c, err := h.e.Commands(id); err != nil || c != nil {
		t.Fatalf("Pi has not answered yet: %+v %v", c, err)
	}
	if err := h.e.Shutdown(context.Background()); err != nil {
		t.Fatal(err)
	}
	if c, err := h.e.Commands(id); err != nil || c == nil {
		t.Fatalf("the list Pi gave as it stopped is saved before Shutdown returns: %+v %v", c, err)
	}
}

// waitCommands waits for the list the Agent's CLI reports after it starts.
func waitCommands(t *testing.T, e *Executor, id uuid.UUID, ready func(*executor.RuntimeCommands) bool) *executor.RuntimeCommands {
	t.Helper()
	var last *executor.RuntimeCommands
	for deadline := time.Now().Add(10 * time.Second); time.Now().Before(deadline); time.Sleep(20 * time.Millisecond) {
		c, err := e.Commands(id)
		if err != nil {
			t.Fatal(err)
		}
		if last = c; c != nil && (ready == nil || ready(c)) {
			return c
		}
	}
	t.Fatalf("command list: %+v", last)
	return nil
}

// A list is saved with the restart version of the process that reported it: after a change of the Agent's settings that
// restarts its CLI (local config, working folder, Skills), the list saved before tells it is from earlier settings, and
// the next process saves its own.
func TestCommandsRecordRestartVersion(t *testing.T) {
	h := newHarness(t, nil, "")
	id := h.agent(nil)
	h.exec(id, "hi")
	if c := waitCommands(t, h.e, id, nil); c.RestartVersion != 1 {
		t.Fatalf("first list: %+v", c)
	}
	h.src.update(id, func(*agentconfig.Snapshot) {})
	h.exec(id, "hi")
	waitCommands(t, h.e, id, func(c *executor.RuntimeCommands) bool { return c.RestartVersion == 2 })
}

// A list an earlier Loop Now saved (with its runtime, without the restart version) reads with restart version 0 and the
// time it was read, which the conversation compares with the Agent's last change.
func TestCommandsListWithoutRestartVersion(t *testing.T) {
	h := newHarness(t, nil, "")
	id := h.agent(nil)
	if err := os.MkdirAll(h.e.dirs(id).root, 0o700); err != nil {
		t.Fatal(err)
	}
	old := `{"capturedAt":"2026-12-01T10:00:00Z","runtime":"claude-code","commands":[{"name":"greet","description":"Greet (user)","origin":"user"}]}`
	if err := os.WriteFile(filepath.Join(h.e.dirs(id).root, commandsFile), []byte(old), 0o600); err != nil {
		t.Fatal(err)
	}
	c, err := h.e.Commands(id)
	if err != nil || c == nil || c.RestartVersion != 0 || c.Runtime != "claude-code" || !c.CapturedAt.Equal(time.Date(2026, 12, 1, 10, 0, 0, 0, time.UTC)) || len(c.Commands) != 1 {
		t.Fatalf("old Claude Code list: %+v %v", c, err)
	}
}

// A list saved before the runtime was recorded is Pi's: its Skill commands are Skills.
func TestCommandsOldPiFile(t *testing.T) {
	h := newHarness(t, nil, "")
	id := h.agent(nil)
	if err := os.MkdirAll(h.e.dirs(id).root, 0o700); err != nil {
		t.Fatal(err)
	}
	old := `{"capturedAt":"2026-11-01T00:00:00Z","commands":[{"name":"skill:review","description":null,"source":"skill","path":"/x"},{"name":"tidy","description":"Tidy","source":"extension","path":"/y"}]}`
	if err := os.WriteFile(filepath.Join(h.e.dirs(id).root, commandsFile), []byte(old), 0o600); err != nil {
		t.Fatal(err)
	}
	c, err := h.e.Commands(id)
	if err != nil || c == nil || c.Runtime != "pi" || len(c.Commands) != 2 || !c.Commands[0].Skill || c.Commands[1].Skill {
		t.Fatalf("old Pi list: %+v %v", c, err)
	}
}

// A reported list keeps what a menu can show: names without spaces, the first of each invocation, descriptions and
// hints cut to their limits.
func TestCleanCommands(t *testing.T) {
	long := strings.Repeat("é", maxCommandDescription+5)
	empty := "  "
	got := cleanCommands([]executor.RuntimeCommand{
		{Name: "a", Description: &long, Hint: " <x> "},
		{Name: "a"},
		{Name: "a", Dollar: true},
		{Name: "has space"},
		{Name: ""},
		{Name: "b", Description: &empty},
	})
	if len(got) != 3 || got[0].Name != "a" || got[1].Invocation() != "$a" || got[2].Name != "b" || got[2].Description != nil {
		t.Fatalf("cleaned: %+v", got)
	}
	if n := len([]rune(*got[0].Description)); n != maxCommandDescription || got[0].Hint != "<x>" {
		t.Fatalf("limits: %d %q", n, got[0].Hint)
	}
}

// Claude Code's list comes from initialize (descriptions, argument hints) and the first init (which are Skills, which
// only work in its own screen): the platform's plugin Skills are Loop Now's, a project command says so, and the commands
// left out of the menu are not listed. A command sent as such reaches Claude Code exactly as typed.
func TestClaudeCommandsListed(t *testing.T) {
	h := newClaudeHarness(t, nil)
	id := h.claudeAgent(nil)
	if res, _ := h.exec(id, "hi"); res.Outcome != executor.OutcomeCompleted {
		t.Fatalf("reply: %+v", res)
	}
	c := waitCommands(t, h.e, id, nil)
	if c.Runtime != "claude-code" {
		t.Fatalf("runtime: %s", c.Runtime)
	}
	byName := map[string]executor.RuntimeCommand{}
	for _, cmd := range c.Commands {
		byName[cmd.Name] = cmd
	}
	for _, hidden := range []string{"clear", "model", "color"} {
		if _, ok := byName[hidden]; ok {
			t.Errorf("%s should be left out: %+v", hidden, c.Commands)
		}
	}
	if cmd := byName["compact"]; cmd.Origin != originBuiltin || cmd.Hint != "<optional custom summarization instructions>" || cmd.Skill {
		t.Fatalf("compact: %+v", cmd)
	}
	if cmd := byName["probe-cmd"]; cmd.Origin != originProject || cmd.Hint != "<file>" || cmd.Description == nil || *cmd.Description != "Probe project command" || cmd.Skill {
		t.Fatalf("project command: %+v", cmd)
	}
	if cmd := byName["loop-now:loopctl"]; !cmd.Skill || cmd.Origin != originLoopNow || cmd.Description == nil || *cmd.Description != "A skill" || cmd.Dollar {
		t.Fatalf("the platform's Skill: %+v", cmd)
	}
	cmd := byName["probe-cmd"]
	res, err := h.e.Execute(context.Background(), executor.Request{AgentID: id, RunID: uuid.Must(uuid.NewV7()), Message: "/probe-cmd a.go", Command: &cmd}, newSink())
	if err != nil || res.Outcome != executor.OutcomeCompleted || res.Text != "echo: /probe-cmd a.go" {
		t.Fatalf("command: %+v %v", res, err)
	}
}
