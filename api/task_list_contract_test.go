package api_test

import (
	"slices"
	"testing"

	"github.com/getkin/kin-openapi/openapi3"
	"github.com/google/uuid"

	"loop-now/internal/server/contracttest"
	"loop-now/internal/server/taskmodel"
)

// GET /tasks lists the tasks of every project or one, filtered, sorted and in numbered pages, with the total and the
// counts by status; it is for the console only (plugins keep the per-project list).
func TestTaskListContract(t *testing.T) {
	doc := contracttest.LoadFile(t, "openapi.yaml")
	path := doc.Paths.Find("/tasks")
	if path == nil || path.Get == nil {
		t.Fatal("GET /tasks is missing")
	}
	op := path.Get
	if op.OperationID != "listTasks" || op.Extensions["x-access"] != "console" {
		t.Fatalf("operation %q access %v", op.OperationID, op.Extensions["x-access"])
	}
	if _, ok := op.Extensions["x-plugin-scope"]; ok {
		t.Fatal("listTasks must not be open to plugin tokens: tasks.read is granted per project")
	}
	params := map[string]*openapi3.Parameter{}
	for _, p := range op.Parameters {
		params[p.Value.Name] = p.Value
	}
	for _, name := range []string{"projectId", "status", "agentId", "q", "sort", "order", "page", "pageSize"} {
		p := params[name]
		if p == nil || p.In != "query" || p.Required {
			t.Fatalf("parameter %s: %+v", name, p)
		}
	}
	if s := params["status"]; s.Schema.Value.Type.Is("array") == false || s.Explode == nil || !*s.Explode {
		t.Fatal("status is a repeatable query parameter")
	}
	if got := params["sort"].Schema.Value.Enum; !slices.Equal(got, []any{"updated", "created", "number"}) || params["sort"].Schema.Value.Default != "updated" {
		t.Fatalf("sort enum %v default %v", got, params["sort"].Schema.Value.Default)
	}
	if got := params["order"].Schema.Value.Enum; !slices.Equal(got, []any{"desc", "asc"}) || params["order"].Schema.Value.Default != "desc" {
		t.Fatalf("order enum %v default %v", got, params["order"].Schema.Value.Default)
	}
	size := params["pageSize"].Schema.Value
	if *size.Min != 1 || *size.Max != 100 || size.Default != float64(50) {
		t.Fatalf("pageSize bounds %v..%v default %v", *size.Min, *size.Max, size.Default)
	}
	if page := params["page"].Schema.Value; *page.Min != 1 || page.Default != float64(1) {
		t.Fatalf("page min %v default %v", *page.Min, page.Default)
	}
	for _, code := range []string{"200", "401", "403", "404", "422"} {
		if op.Responses.Value(code) == nil {
			t.Fatalf("response %s is missing", code)
		}
	}

	schema := doc.Components.Schemas["TaskListPage"].Value
	check := func(v map[string]any, valid bool) {
		t.Helper()
		err := schema.VisitJSON(v, openapi3.EnableJSONSchema2020())
		if (err == nil) != valid {
			t.Fatalf("valid=%v for %v: %v", valid, v, err)
		}
	}
	counts := func() map[string]any {
		return map[string]any{"preparing": 1, "running": 2, "waiting": 0, "blocked": 3, "completed": 40, "cancelled": 5}
	}
	page := func(extra map[string]any) map[string]any {
		v := map[string]any{"tasks": []any{}, "page": 3, "pageSize": 50, "total": 51, "counts": counts()}
		for k, x := range extra {
			if x == nil {
				delete(v, k)
				continue
			}
			v[k] = x
		}
		return v
	}
	check(page(nil), true)
	for _, missing := range []string{"tasks", "page", "pageSize", "total", "counts"} {
		check(page(map[string]any{missing: nil}), false)
	}
	check(page(map[string]any{"pageSize": 101}), false)
	check(page(map[string]any{"page": 0}), false)
	check(page(map[string]any{"total": -1}), false)
	check(page(map[string]any{"nextCursor": nil}), true)
	check(page(map[string]any{"nextCursor": "x"}), false)
	short := counts()
	delete(short, "cancelled")
	check(page(map[string]any{"counts": short}), false)
}

// A reason the platform wrote carries a code naming what happened (reasonCode) on the task and on its nodes, in the
// console and the Agent contract alike; an Agent's own words have none.
func TestTaskReasonCodeContract(t *testing.T) {
	var enums [][]any
	for _, file := range []string{"openapi.yaml", "agent-openapi.yaml"} {
		doc := contracttest.LoadFile(t, file)
		code := doc.Components.Schemas["TaskReasonCode"]
		if code == nil || code.Value.Description == "" {
			t.Fatalf("%s: TaskReasonCode is missing or undocumented", file)
		}
		enums = append(enums, code.Value.Enum)
		for _, want := range []string{"turn_ended_without_result", "resumed_turn_without_submission", "visit_limit_reached", "stopped_by_person", "session_lost"} {
			if !slices.Contains(code.Value.Enum, any(want)) {
				t.Fatalf("%s: TaskReasonCode lacks %s", file, want)
			}
		}
		for _, name := range []string{"TaskSummary", "TaskNodeRun"} {
			schema := doc.Components.Schemas[name].Value
			if !slices.Contains(schema.Required, "reasonCode") {
				t.Fatalf("%s: %s.reasonCode must be required", file, name)
			}
			p := schema.Properties["reasonCode"]
			if p == nil || p.Value.Description == "" {
				t.Fatalf("%s: %s.reasonCode needs a description", file, name)
			}
			for _, v := range []any{nil, "turn_ended_without_result"} {
				if err := p.Value.VisitJSON(v, openapi3.EnableJSONSchema2020()); err != nil {
					t.Fatalf("%s: %s.reasonCode %v: %v", file, name, v, err)
				}
			}
			for _, v := range []any{"", "something_else", 3} {
				if err := p.Value.VisitJSON(v, openapi3.EnableJSONSchema2020()); err == nil {
					t.Fatalf("%s: %s.reasonCode accepts %v", file, name, v)
				}
			}
		}
		summary := map[string]any{"id": uuid.NewString(), "projectId": uuid.NewString(), "number": 1, "title": "t", "status": "blocked",
			"currentNodeRunId": nil, "currentStepId": nil, "currentStepTitle": nil, "currentAgentId": nil, "currentNodes": []any{}, "steps": []any{map[string]any{"id": "work", "state": "current"}},
			"reason": "The task reached its limit of node visits.", "reasonCode": "visit_limit_reached", "createdAt": "2026-12-01T00:00:00Z",
			"updatedAt": "2026-12-01T00:00:00Z", "endedAt": nil, "link": "/p/x/tasks/1", "version": 1, "branch": nil, "workspaceMode": nil}
		if err := doc.Components.Schemas["TaskSummary"].Value.VisitJSON(summary, openapi3.EnableJSONSchema2020()); err != nil {
			t.Fatalf("%s: a task with a reason code: %v", file, err)
		}
		delete(summary, "reasonCode")
		if err := doc.Components.Schemas["TaskSummary"].Value.VisitJSON(summary, openapi3.EnableJSONSchema2020()); err == nil {
			t.Fatalf("%s: a task without reasonCode is accepted", file)
		}
	}
	if !slices.Equal(enums[0], enums[1]) {
		t.Fatalf("the contracts disagree on TaskReasonCode: %v vs %v", enums[0], enums[1])
	}
	var codes []any
	for _, c := range taskmodel.ReasonCodes {
		codes = append(codes, c)
	}
	if !slices.Equal(enums[0], codes) {
		t.Fatalf("the server writes the codes %v, the contract lists %v", codes, enums[0])
	}
}
