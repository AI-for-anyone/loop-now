package local

import (
	"context"
	"testing"

	"github.com/google/uuid"

	"loop-now/internal/server/agentconfig"
	"loop-now/internal/server/executor"
	"loop-now/internal/server/store"
)

// Codex's list is its Skills (skills/list), taken as $<name>: where each comes from, the first of a name, no disabled
// ones, and the Agent's own Skills as Loop Now's. A Skill sent as a command goes with Codex's skill input beside the
// text.
func TestCodexSkillsListed(t *testing.T) {
	h := newCodexHarness(t, nil)
	skill := h.src.blob("---\nname: review\ndescription: d\n---\nreview body\n")
	id := h.codexAgent(func(s *agentconfig.Snapshot) {
		s.Skills = []agentconfig.SkillSnapshot{{Name: "review", Files: []store.SkillFile{{Path: "SKILL.md", SHA256: skill}}}}
	})
	if res, _ := h.exec(id, "hi"); res.Outcome != executor.OutcomeCompleted {
		t.Fatalf("reply: %+v", res)
	}
	c := waitCommands(t, h.e, id, nil)
	if got := commandNames(c); got != "skill:$imagegen skill:$notes skill:$pdf:pdf skill:$loopctl skill:$review" || c.Runtime != "codex" {
		t.Fatalf("listed %q (%s)", got, c.Runtime)
	}
	byName := map[string]executor.RuntimeCommand{}
	for _, cmd := range c.Commands {
		byName[cmd.Name] = cmd
	}
	for name, origin := range map[string]string{"imagegen": originBuiltin, "notes": originUser, "pdf:pdf": originPlugin, "review": originLoopNow, "loopctl": originLoopNow} {
		if byName[name].Origin != origin {
			t.Errorf("%s: origin %q, want %q", name, byName[name].Origin, origin)
		}
	}
	if d := byName["imagegen"].Description; d == nil || *d != "Make images" {
		t.Fatalf("short description: %+v", byName["imagegen"])
	}
	if d := byName["notes"].Description; d == nil || *d != "Take notes" {
		t.Fatalf("the first of a name: %+v", byName["notes"])
	}
	cmd := byName["imagegen"]
	res, err := h.e.Execute(context.Background(), executor.Request{AgentID: id, RunID: uuid.Must(uuid.NewV7()), Message: "$imagegen a cat", Command: &cmd}, newSink())
	if err != nil || res.Text != "echo: $imagegen a cat [skills imagegen@"+cmd.Path+"]" {
		t.Fatalf("Skill: %+v %v", res, err)
	}
}
