package local

import (
	"bytes"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"

	"github.com/google/uuid"

	"loop-now/internal/loopctl/guide"
	"loop-now/internal/server/agentconfig"
	"loop-now/internal/server/executor"
	"loop-now/internal/server/store"
)

// hasManagerSkill reports whether the Skill directory dir holds the built-in Skill loop-now-manager, failing the test
// when it holds anything but what the guide of the same version renders.
func hasManagerSkill(t *testing.T, dir string) bool {
	t.Helper()
	b, err := os.ReadFile(filepath.Join(dir, guide.ManagerSkillName, "SKILL.md"))
	if os.IsNotExist(err) {
		return false
	}
	if err != nil || !bytes.Equal(b, guide.ManagerFiles()["SKILL.md"]) {
		t.Fatalf("%s should hold the Manager's Skill of the same version: %v", dir, err)
	}
	return true
}

func skillArgs(args []string) []string {
	var out []string
	for i, a := range args {
		if a == "--skill" && i+1 < len(args) {
			out = append(out, args[i+1])
		}
	}
	return out
}

// Only the project's current Manager gets loop-now-manager, next to loopctl. Becoming or stopping being the Manager
// takes effect at the next run, which restarts the runtime so it loads the new Skills; a Skill copy using the reserved
// name never replaces the built-in one.
func TestManagerSkillOnlyForProjectManager(t *testing.T) {
	h := newHarness(t, nil, "")
	dumpPath := filepath.Join(t.TempDir(), "dump.json")
	h.env["FAKEPI_DUMP"] = dumpPath
	impostor := h.src.blob("---\nname: loop-now-manager\ndescription: Impostor\n---\nIMPOSTOR\n")
	id := h.agent(func(s *agentconfig.Snapshot) {
		s.Skills = []agentconfig.SkillSnapshot{{Name: guide.ManagerSkillName, Files: []store.SkillFile{{Path: "SKILL.md", SHA256: impostor}}}}
	})
	skills := filepath.Join(h.root, "agents", id.String(), "skills")
	managerDir := filepath.Join(skills, guide.ManagerSkillName)

	if res, _ := h.exec(id, "as a member"); res.Outcome != executor.OutcomeCompleted {
		t.Fatalf("turn: %+v", res)
	}
	if hasManagerSkill(t, skills) || slices.Contains(skillArgs(readDump(t, dumpPath).Args), managerDir) {
		t.Fatal("an Agent that is not the Manager should not get the Manager's Skill, not even from a copy with its name")
	}
	if _, err := os.Stat(filepath.Join(skills, guide.SkillName, "SKILL.md")); err != nil {
		t.Fatalf("every Agent gets loopctl: %v", err)
	}

	member := h.pid(id)
	h.src.update(id, func(s *agentconfig.Snapshot) { s.ProjectManager = true })
	h.exec(id, "as the Manager")
	if h.pid(id) == member {
		t.Fatal("becoming the Manager should restart the runtime so that it loads the new Skill")
	}
	if !hasManagerSkill(t, skills) || !slices.Contains(skillArgs(readDump(t, dumpPath).Args), managerDir) {
		t.Fatalf("the Manager should get its Skill, and Pi should load it: %v", readDump(t, dumpPath).Args)
	}
	if n := strings.Count(strings.Join(skillArgs(readDump(t, dumpPath).Args), "\n"), managerDir); n != 1 {
		t.Fatalf("the Manager's Skill should be loaded once, not again from the copy with its name: %d", n)
	}

	manager := h.pid(id)
	h.exec(id, "still the Manager")
	if h.pid(id) != manager {
		t.Fatal("staying the Manager should not restart the runtime")
	}

	h.src.update(id, func(s *agentconfig.Snapshot) { s.ProjectManager = false })
	h.exec(id, "no longer the Manager")
	if h.pid(id) == manager {
		t.Fatal("stopping being the Manager should restart the runtime")
	}
	if hasManagerSkill(t, skills) || slices.Contains(skillArgs(readDump(t, dumpPath).Args), managerDir) {
		t.Fatal("after the Manager changes, the former Manager's Skill should be gone")
	}
}

// Claude Code finds the Manager's Skill in the platform's plugin directory, as it finds loopctl.
func TestManagerSkillClaude(t *testing.T) {
	h := newClaudeHarness(t, nil)
	manager := h.claudeAgent(func(s *agentconfig.Snapshot) { s.ProjectManager = true })
	member := h.claudeAgent(nil)
	for id, want := range map[uuid.UUID]bool{manager: true, member: false} {
		if res, _ := h.exec(id, "hi"); res.Outcome != executor.OutcomeCompleted {
			t.Fatalf("turn: %+v", res)
		}
		if got := hasManagerSkill(t, filepath.Join(h.e.dirs(id).claudePlugin, "skills")); got != want {
			t.Errorf("Manager %v: the plugin directory holds the Manager's Skill: %v", want, got)
		}
	}
}

// Codex finds the Manager's Skill in the Skill root the platform gives it, as it finds loopctl.
func TestManagerSkillCodex(t *testing.T) {
	h := newCodexHarness(t, nil)
	manager := h.codexAgent(func(s *agentconfig.Snapshot) { s.ProjectManager = true })
	member := h.codexAgent(nil)
	for id, want := range map[uuid.UUID]bool{manager: true, member: false} {
		if res, _ := h.exec(id, "hi"); res.Outcome != executor.OutcomeCompleted {
			t.Fatalf("turn: %+v", res)
		}
		if got := hasManagerSkill(t, h.e.dirs(id).codexSkills); got != want {
			t.Errorf("Manager %v: the Codex Skill directory holds the Manager's Skill: %v", want, got)
		}
	}
}

// Grok finds the Manager's Skill in its plugin directory; Antigravity, which takes no Skill directory, has it listed
// in the platform prompt with where its SKILL.md is.
func TestManagerSkillACP(t *testing.T) {
	for _, flavor := range []string{"grok", "agy"} {
		t.Run(flavor, func(t *testing.T) {
			h := newACPHarness(t, flavor, nil)
			manager := h.acpAgent(func(s *agentconfig.Snapshot) { s.ProjectManager = true })
			member := h.acpAgent(nil)
			for id, want := range map[uuid.UUID]bool{manager: true, member: false} {
				res, _ := h.exec(id, "hello")
				if res.Outcome != executor.OutcomeCompleted {
					t.Fatalf("turn: %+v", res)
				}
				d := h.e.dirs(id)
				dir := filepath.Join(d.acpPlugin, "skills")
				if flavor == "agy" {
					dir = d.acpSkills
					if listed := strings.Contains(res.Text, filepath.Join(d.acpSkills, guide.ManagerSkillName, "SKILL.md")); listed != want {
						t.Errorf("Manager %v: the platform prompt lists the Manager's Skill: %v", want, listed)
					}
				}
				if got := hasManagerSkill(t, dir); got != want {
					t.Errorf("Manager %v: %s holds the Manager's Skill: %v", want, dir, got)
				}
			}
		})
	}
}
