package local

import (
	"context"
	"testing"
	"time"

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
	var cached *executor.PiCommands
	for deadline := time.Now().Add(5 * time.Second); time.Now().Before(deadline); time.Sleep(20 * time.Millisecond) {
		if c, err := h.e.Commands(id); err == nil && c != nil {
			cached = c
			break
		}
	}
	if cached == nil || cached.CapturedAt.IsZero() {
		t.Fatalf("command list: %+v", cached)
	}
	byName := map[string]executor.PiCommand{}
	for _, c := range cached.Commands {
		byName[c.Name] = c
		if c.Source == "extension" {
			t.Fatalf("no extension commands without plugin extensions: %+v", cached.Commands)
		}
	}
	if _, ok := byName["skill:loopctl"]; !ok {
		t.Fatalf("the platform's own skill should be listed too: %+v", cached.Commands)
	}
	if skill := byName["skill:review"]; skill.Name != "skill:review" || skill.Source != "skill" {
		t.Fatalf("skill command: %+v", skill)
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
