package guide

import (
	"encoding/json"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"testing"

	"github.com/getkin/kin-openapi/openapi3"

	"loop-now/internal/loopctl/clitest"
	"loop-now/internal/server/taskmodel"
	"loop-now/internal/server/workflow"
)

// The console's first run creates the Guide with a Prompt (web/src/i18n/*/onboarding.ts) that hands lead, the project's Manager,
// the exact task JSON and submit JSON of the hello world task. A model copies them as they are, with only its own Agent ID filled
// in and the actionId left to loopctl, so both must be accepted by the Agent API and the server's workflow checks.
func TestGuidePromptTaskJSONMatchesContract(t *testing.T) {
	doc := clitest.Load(t, "agent-openapi.yaml")
	task := regexp.MustCompile(`(?m)^\s*(\{"title": "hello world".*\})\s*$`)
	submit := regexp.MustCompile(`(?m)^\s*(\{"output": \{\}, "edgeId": null\})\s*$`)
	for _, language := range []string{"en-US", "zh-CN"} {
		t.Run(language, func(t *testing.T) {
			b, err := os.ReadFile(filepath.Join("..", "..", "..", "web", "src", "i18n", language, "onboarding.ts"))
			if err != nil {
				t.Fatal(err)
			}
			source := strings.ReplaceAll(string(b), "${values.person ?? 'world'}", "Alex")
			found := task.FindAllStringSubmatch(source, -1)
			if len(found) != 1 {
				t.Fatalf("expected one hello world task JSON line in the Guide's Prompt, found %d", len(found))
			}
			var body map[string]any
			if err := json.Unmarshal([]byte(found[0][1]), &body); err != nil {
				t.Fatalf("the task JSON does not parse: %v", err)
			}
			if _, given := body["actionId"]; given {
				t.Fatal("the task JSON gives an actionId; loopctl makes it")
			}
			body["actionId"] = "0192f1a2-0000-7000-8000-000000000053"
			steps := body["workflow"].(map[string]any)["steps"].([]any)
			steps[0].(map[string]any)["agentId"] = "0192f1a2-0000-7000-8000-000000000001"
			if err := doc.Components.Schemas["TaskCreateInput"].Value.VisitJSON(body, openapi3.EnableJSONSchema2020()); err != nil {
				t.Fatalf("the task JSON violates the contract: %v", err)
			}
			withAction, _ := json.Marshal(body)
			var in taskmodel.CreateInput
			if err := json.Unmarshal(withAction, &in); err != nil {
				t.Fatal(err)
			}
			if err := in.Workflow.Validate(workflow.Limits{MaxSteps: 100, MaxEdges: 300}); err != nil {
				t.Fatalf("the task's workflow: %v", err)
			}
			if in.Workspace != nil {
				t.Fatal("the hello world task has no workspace: its step writes into the project's folder")
			}
			out := submit.FindAllStringSubmatch(source, -1)
			if len(out) != 1 {
				t.Fatalf("expected one submit JSON line, found %d", len(out))
			}
			var result map[string]any
			json.Unmarshal([]byte(out[0][1]), &result)
			result["actionId"] = "0192f1a2-0000-7000-8000-000000000054"
			if err := doc.Components.Schemas["TaskSubmitInput"].Value.VisitJSON(result, openapi3.EnableJSONSchema2020()); err != nil {
				t.Fatalf("the submit JSON violates the contract: %v", err)
			}
		})
	}
}
