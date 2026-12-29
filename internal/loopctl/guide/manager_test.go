package guide

import (
	"bytes"
	"encoding/json"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"testing"

	"github.com/getkin/kin-openapi/openapi3"

	"loop-now/internal/loopctl/cli"
	"loop-now/internal/loopctl/clitest"
	"loop-now/internal/loopctl/commands"
	"loop-now/internal/server/content"
)

func renderManager(t *testing.T) string {
	t.Helper()
	b, err := RenderManager()
	if err != nil {
		t.Fatal(err)
	}
	return string(b)
}

// The Manager's Skill does not depend on time zone or environment, and ManagerFiles holds only its SKILL.md.
func TestManagerSkillDeterministic(t *testing.T) {
	a := renderManager(t)
	t.Setenv("TZ", "Pacific/Kiritimati")
	t.Setenv("LANG", "C")
	if b := renderManager(t); a != b {
		t.Fatal("two renders produced different content")
	}
	files := ManagerFiles()
	if len(files) != 1 || !bytes.Equal(files["SKILL.md"], []byte(a)) {
		t.Fatalf("ManagerFiles should hold only the rendered SKILL.md: %d files", len(files))
	}
	files["SKILL.md"][0] = 'x'
	if !bytes.Equal(ManagerFiles()["SKILL.md"], []byte(a)) {
		t.Fatal("changing a returned file changed what the next caller gets")
	}
}

func TestManagerSkillGolden(t *testing.T) {
	got := []byte(renderManager(t))
	p := filepath.Join("testdata", ManagerSkillName, "SKILL.md")
	if *update {
		os.MkdirAll(filepath.Dir(p), 0o755)
		os.WriteFile(p, got, 0o644)
	}
	want, err := os.ReadFile(p)
	if err != nil {
		t.Fatalf("read golden file: %v (generate it with -update)", err)
	}
	if !bytes.Equal(got, want) {
		t.Errorf("the Manager's SKILL.md differs from %s; after checking the change, update it with go test -run TestManagerSkillGolden -update", p)
	}
}

func TestManagerSkillFrontmatterPassesPlatformValidation(t *testing.T) {
	meta, err := content.ParseSkillMarkdown(ManagerFiles()["SKILL.md"])
	if err != nil {
		t.Fatal(err)
	}
	if meta.Name != ManagerSkillName || meta.Name == SkillName {
		t.Fatalf("name is %q", meta.Name)
	}
}

// Every loopctl command the Manager's Skill names exists in the same version and can be run by an Agent.
func TestManagerSkillCommandsExist(t *testing.T) {
	md := string(ManagerFiles()["SKILL.md"])
	lines := commandLines(md)
	if len(lines) == 0 {
		t.Fatal("the Manager's Skill names no loopctl command; the check would prove nothing")
	}
	r := commands.Registry()
	for _, l := range lines {
		words := shellWords(l)[1:]
		var found *cli.Command
		for n := len(words); n > 0 && found == nil; n-- {
			found = r.Find(words[:n]...)
		}
		if found == nil {
			t.Errorf("the Manager's Skill names %q, which is not a loopctl command", l)
			continue
		}
		if !found.AllowedFor(cli.IdentityAgent) {
			t.Errorf("the Manager's Skill names %q, which an Agent cannot run", l)
		}
	}
}

// A model copies the examples of the chapter about the progress drawing, so the Agent API has to accept them.
func TestManagerSkillProgressExamples(t *testing.T) {
	_, chapter, _ := strings.Cut(renderManager(t), "\n## The progress drawing\n")
	chapter, _, _ = strings.Cut(chapter, "\n## ")
	schemas := clitest.Load(t, "agent-openapi.yaml").Components.Schemas
	examples := map[string]int{}
	for _, block := range regexp.MustCompile("(?s)```json\n(.*?)```").FindAllStringSubmatch(chapter, -1) {
		var body map[string]any
		if err := json.Unmarshal([]byte(block[1]), &body); err != nil {
			t.Fatalf("not JSON: %v\n%s", err, block[1])
		}
		schema, example := "ProgressChange", any(body)
		if card, ok := body["progress"]; ok {
			schema, example = "TaskProgressInput", card
		}
		examples[schema]++
		if err := schemas[schema].Value.VisitJSON(example, openapi3.EnableJSONSchema2020()); err != nil {
			t.Errorf("%s: %v\n%s", schema, err, block[1])
		}
	}
	if examples["ProgressChange"] < 2 || examples["TaskProgressInput"] != 1 {
		t.Errorf("the examples: %v", examples)
	}
	for _, needed := range []string{"loopctl progress get", "loopctl progress set", "](/drawings/<id>)"} {
		if !strings.Contains(chapter, needed) {
			t.Errorf("the chapter does not name %s", needed)
		}
	}
}

// The Skill stays short enough to read before every task.
func TestManagerSkillLength(t *testing.T) {
	if n := strings.Count(renderManager(t), "\n"); n > 400 {
		t.Fatalf("the Manager's Skill has %d lines; keep it under 400", n)
	}
}

// Rendering fails when the Manager's template names a command that does not exist or that an Agent cannot use.
func TestManagerTemplateReferenceChecked(t *testing.T) {
	orig := managerTemplate
	t.Cleanup(func() { managerTemplate = orig })
	for _, ref := range []string{`{{cmd "inbox archive"}}`, `{{cmd "agent history"}}`} {
		managerTemplate = orig + ref
		if _, err := RenderManager(); err == nil {
			t.Errorf("rendering should fail when the template refers to %s", ref)
		}
	}
}

// The loopctl Skill points Managers to their own Skill for how to design flows.
func TestLoopctlSkillPointsToManagerSkill(t *testing.T) {
	if !strings.Contains(render(t), "`"+ManagerSkillName+"`") {
		t.Fatalf("the loopctl Skill should name the %s Skill", ManagerSkillName)
	}
}

func TestBuiltinSkillNames(t *testing.T) {
	for name, want := range map[string]bool{SkillName: true, ManagerSkillName: true, "review": false, "loop-now": false, "": false} {
		if got := BuiltinSkill(name); got != want {
			t.Errorf("BuiltinSkill(%q) = %v, want %v", name, got, want)
		}
	}
}
