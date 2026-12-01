package httpapi_test

import (
	"encoding/json"
	"net/url"
	"testing"
	"time"

	"github.com/google/uuid"

	"loop-now/internal/server/taskmodel"
	"loop-now/internal/server/tasks"
)

// GET /tasks: filters, sort and pages reach the store, the response matches the contract, and bad values are 422; a
// missing project is 404.
func TestListTasks(t *testing.T) {
	e := newEnv(t)
	e.api.Tasks = &tasks.Service{Store: e.st, Options: tasks.Options{MaxRequest: 1 << 20}}
	other, err := e.st.CreateProject(t.Context(), e.dc.Organization.ID, "Other")
	if err != nil {
		t.Fatal(err)
	}
	agent := uuid.New()
	insert := func(project uuid.UUID, title, status string, updated int, agents ...uuid.UUID) uuid.UUID {
		t.Helper()
		id := uuid.New()
		nodes := []any{}
		for _, a := range agents {
			nodes = append(nodes, map[string]any{"nodeRunId": uuid.New(), "stepId": "s", "stepTitle": "S", "agentId": a, "branch": nil})
		}
		at := time.Date(2026, 12, 1, 0, 0, updated, 0, time.UTC)
		doc, _ := json.Marshal(map[string]any{"view": map[string]any{"task": map[string]any{"id": id, "projectId": project, "title": title,
			"status": status, "version": 1, "currentNodes": nodes, "currentNodeRunId": nil, "currentStepId": nil, "currentStepTitle": nil,
			"currentAgentId": nil, "reason": nil, "reasonCode": nil, "createdAt": at, "updatedAt": at, "endedAt": nil, "link": "", "branch": nil,
			"workspaceMode": nil}}})
		var ended *time.Time
		if status == "completed" || status == "cancelled" {
			ended = &at
		}
		if _, err := e.st.Pool.Exec(t.Context(), `INSERT INTO task_records(id,project_id,status,document,version,created_at,updated_at,ended_at) VALUES($1,$2,$3,json_set($4,'$.view.task.number',(SELECT coalesce(max(number),0)+1 FROM task_records WHERE project_id=$2)),1,$5,$5,$6)`,
			id, project, status, json.RawMessage(doc), at, ended); err != nil {
			t.Fatal(err)
		}
		return id
	}
	first := insert(e.dc.Project.ID, "Fix login", "running", 1, agent)
	second := insert(e.dc.Project.ID, "Write docs", "blocked", 2)
	third := insert(other.ID, "Other login", "cancelled", 3, agent)

	page := decode[taskmodel.ListPage](t, e.expect(200, "GET", "/tasks", nil))
	if len(page.Tasks) != 3 || page.Tasks[0].ID != third || page.Total != 3 || page.Page != 1 || page.PageSize != 50 ||
		page.Counts != (taskmodel.StatusCounts{Running: 1, Blocked: 1, Cancelled: 1}) {
		t.Fatalf("every task, newest change first: %+v", page)
	}
	q := url.Values{"projectId": {e.dc.Project.ID.String()}, "status": {"running", "blocked", "running"}, "agentId": {agent.String()},
		"q": {"LOGIN"}, "sort": {"number"}, "order": {"asc"}, "page": {"1"}, "pageSize": {"1"}}
	page = decode[taskmodel.ListPage](t, e.expect(200, "GET", "/tasks?"+q.Encode(), nil))
	if len(page.Tasks) != 1 || page.Tasks[0].ID != first || page.Total != 1 || page.PageSize != 1 || page.Counts != (taskmodel.StatusCounts{Running: 1}) {
		t.Fatalf("every filter: %+v", page)
	}
	page = decode[taskmodel.ListPage](t, e.expect(200, "GET", "/tasks?sort=created&order=asc&pageSize=2&page=2", nil))
	if len(page.Tasks) != 1 || page.Tasks[0].ID != third || page.Page != 2 {
		t.Fatalf("second page by creation: %+v", page)
	}
	page = decode[taskmodel.ListPage](t, e.expect(200, "GET", "/tasks?page=9", nil))
	if len(page.Tasks) != 0 || page.Total != 3 || page.Page != 9 {
		t.Fatalf("a page past the end: %+v", page)
	}
	page = decode[taskmodel.ListPage](t, e.expect(200, "GET", "/tasks?q=%232", nil))
	if len(page.Tasks) != 1 || page.Tasks[0].ID != second {
		t.Fatalf("#2: %+v", page)
	}

	for _, bad := range []string{"page=0", "page=100001", "page=x", "pageSize=0", "pageSize=101", "sort=title", "order=up",
		"status=done", "projectId=nope", "agentId=nope", "q=" + url.QueryEscape(string(make([]rune, 201)))} {
		e.expect(422, "GET", "/tasks?"+bad, nil, "X-Contract-Invalid-Request", "1")
	}
	e.expectError(404, "not_found", "GET", "/tasks?projectId="+uuid.New().String(), nil)
}
