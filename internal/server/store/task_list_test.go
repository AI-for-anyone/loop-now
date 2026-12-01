package store_test

import (
	"context"
	"encoding/json"
	"fmt"
	"slices"
	"testing"
	"time"

	"github.com/google/uuid"

	"loop-now/internal/server/apperr"
	"loop-now/internal/server/store"
	"loop-now/internal/server/taskmodel"
	"loop-now/internal/testutil/sqlitetest"
)

type listedTask struct {
	id       uuid.UUID
	project  uuid.UUID
	number   int
	title    string
	status   string
	branch   string
	agents   []uuid.UUID // current nodes' Agents; one is also written as the legacy currentAgentId when legacy is set
	legacy   bool        // written as before forks: currentAgentId only, no currentNodes
	created  int64       // seconds after the base time
	updated  int64
	reason   string
	codeName string
}

type taskListFixture struct {
	s       *store.Store
	org     uuid.UUID
	alpha   store.Project
	beta    store.Project
	gone    store.Project
	tasks   map[string]listedTask
	base    time.Time
	numbers map[uuid.UUID]int
}

// newTaskListFixture writes tasks straight into task_records, with chosen numbers, times, current Agents and branches.
func newTaskListFixture(t *testing.T) *taskListFixture {
	t.Helper()
	ctx := context.Background()
	s := sqlitetest.NewStore(t)
	dc, err := s.EnsureDefaults(ctx, "o", "alpha")
	if err != nil {
		t.Fatal(err)
	}
	beta, err := s.CreateProject(ctx, dc.Organization.ID, "beta")
	if err != nil {
		t.Fatal(err)
	}
	gone, err := s.CreateProject(ctx, dc.Organization.ID, "gone")
	if err != nil {
		t.Fatal(err)
	}
	return &taskListFixture{s: s, org: dc.Organization.ID, alpha: dc.Project, beta: beta, gone: gone, tasks: map[string]listedTask{},
		base: time.Date(2026, 11, 1, 0, 0, 0, 0, time.UTC), numbers: map[uuid.UUID]int{}}
}

func (f *taskListFixture) add(t *testing.T, name string, task listedTask) {
	t.Helper()
	f.numbers[task.project]++
	task.number = f.numbers[task.project]
	if task.id == uuid.Nil {
		task.id = uuid.New()
	}
	created, updated := f.base.Add(time.Duration(task.created)*time.Second), f.base.Add(time.Duration(task.updated)*time.Second)
	view := map[string]any{"id": task.id, "projectId": task.project, "number": task.number, "title": task.title, "status": task.status,
		"version": 1, "createdAt": created, "updatedAt": updated, "reason": nil, "reasonCode": nil}
	if task.reason != "" {
		view["reason"] = task.reason
	}
	if task.codeName != "" {
		view["reasonCode"] = task.codeName
	}
	if task.branch != "" {
		view["branch"] = task.branch
	}
	nodes := []any{}
	for i, a := range task.agents {
		nodes = append(nodes, map[string]any{"nodeRunId": uuid.New(), "stepId": fmt.Sprint("s", i), "stepTitle": "Step", "agentId": a, "branch": nil})
	}
	if task.legacy {
		view["currentAgentId"] = task.agents[0]
	} else {
		view["currentNodes"] = nodes
		if len(task.agents) == 1 {
			view["currentAgentId"] = task.agents[0]
		}
	}
	doc, _ := json.Marshal(map[string]any{"view": map[string]any{"task": view, "nodes": []any{}}})
	var ended *time.Time
	if task.status == "completed" || task.status == "cancelled" {
		ended = &updated
	}
	mustExec(t, f.s, `INSERT INTO task_records(id,project_id,status,document,version,created_at,updated_at,ended_at) VALUES($1,$2,$3,$4,1,$5,$6,$7)`,
		task.id, task.project, task.status, json.RawMessage(doc), created, updated, ended)
	f.tasks[name] = task
}

func (f *taskListFixture) list(t *testing.T, q taskmodel.ListQuery) taskmodel.ListPage {
	t.Helper()
	if q.Page == 0 {
		q.Page = 1
	}
	if q.PageSize == 0 {
		q.PageSize = 50
	}
	if q.Sort == "" {
		q.Sort = taskmodel.SortUpdated
	}
	page, err := f.s.ListTaskPage(context.Background(), f.org, q)
	if err != nil {
		t.Fatal(err)
	}
	return page
}

// names are the fixture names of the page's tasks, in order.
func (f *taskListFixture) names(page taskmodel.ListPage) []string {
	out := []string{}
	for _, task := range page.Tasks {
		for name, v := range f.tasks {
			if v.id == task.ID {
				out = append(out, name)
			}
		}
	}
	return out
}

func (f *taskListFixture) want(t *testing.T, label string, page taskmodel.ListPage, names ...string) {
	t.Helper()
	if got := f.names(page); !slices.Equal(got, names) {
		t.Fatalf("%s: got %v, want %v", label, got, names)
	}
}

// seed writes the tasks most cases use: alpha has six, beta three, and a deleted project one.
func (f *taskListFixture) seed(t *testing.T) (uuid.UUID, uuid.UUID, uuid.UUID) {
	t.Helper()
	ann, bob, cy := uuid.New(), uuid.New(), uuid.New()
	f.add(t, "a1", listedTask{project: f.alpha.ID, title: "Fix the LOGIN page", status: "running", branch: "task/login", agents: []uuid.UUID{ann}, created: 10, updated: 100})
	f.add(t, "a2", listedTask{project: f.alpha.ID, title: "Write docs", status: "blocked", agents: []uuid.UUID{bob}, created: 20, updated: 300,
		reason: "The node's turn ended without submitting a result or leaving an open question.", codeName: taskmodel.ReasonTurnEndedWithoutResult})
	f.add(t, "a3", listedTask{project: f.alpha.ID, title: "Ship 100% of it", status: "completed", agents: []uuid.UUID{ann}, created: 30, updated: 200})
	f.add(t, "a4", listedTask{project: f.alpha.ID, title: "Parallel work", status: "waiting", agents: []uuid.UUID{ann, bob}, created: 40, updated: 400})
	f.add(t, "a5", listedTask{project: f.alpha.ID, title: "Old record", status: "cancelled", agents: []uuid.UUID{cy}, legacy: true, created: 50, updated: 150,
		reason: "Stop for now.", codeName: ""})
	f.add(t, "a6", listedTask{project: f.alpha.ID, title: "Prepare", status: "preparing", agents: []uuid.UUID{bob}, created: 60, updated: 600})
	f.add(t, "b1", listedTask{project: f.beta.ID, title: "Beta login", status: "running", agents: []uuid.UUID{cy}, created: 15, updated: 500})
	f.add(t, "b2", listedTask{project: f.beta.ID, title: "Beta tests", status: "completed", branch: "task/12-beta", agents: []uuid.UUID{bob}, created: 25, updated: 250})
	f.add(t, "b3", listedTask{project: f.beta.ID, title: "Beta release", status: "blocked", agents: []uuid.UUID{ann}, created: 35, updated: 350})
	f.add(t, "g1", listedTask{project: f.gone.ID, title: "Gone login", status: "running", agents: []uuid.UUID{ann}, created: 5, updated: 900})
	mustExec(t, f.s, `UPDATE projects SET deleted_at=now() WHERE id=$1`, f.gone.ID)
	return ann, bob, cy
}

// With no filter, every task of the projects that are not deleted is listed, most recently changed first, with the
// counts by status, each task's link naming its project.
func TestListTaskPageEveryProject(t *testing.T) {
	f := newTaskListFixture(t)
	f.seed(t)
	page := f.list(t, taskmodel.ListQuery{})
	f.want(t, "all", page, "a6", "b1", "a4", "b3", "a2", "b2", "a3", "a5", "a1")
	want := taskmodel.StatusCounts{Preparing: 1, Running: 2, Waiting: 1, Blocked: 2, Completed: 2, Cancelled: 1}
	if page.Total != 9 || page.Counts != want || page.Page != 1 || page.PageSize != 50 {
		t.Fatalf("total %d counts %+v page %d size %d", page.Total, page.Counts, page.Page, page.PageSize)
	}
	for _, task := range page.Tasks {
		project := "alpha"
		if task.ProjectID == f.beta.ID {
			project = "beta"
		}
		if task.Link != "/p/"+project+"/tasks/"+task.ID.String() {
			t.Fatalf("link %s of a task in %s", task.Link, project)
		}
	}
	if a2 := page.Tasks[4]; a2.ReasonCode == nil || *a2.ReasonCode != taskmodel.ReasonTurnEndedWithoutResult || a2.Reason == nil {
		t.Fatalf("a task keeps its reason and code: %+v", a2)
	}
}

// Each filter alone: project, statuses, current Agent (the nodes of a fork, a record from before forks, ended tasks),
// and the search over title, branch and number. The counts follow every filter but the statuses.
func TestListTaskPageFilters(t *testing.T) {
	f := newTaskListFixture(t)
	ann, bob, cy := f.seed(t)
	alpha, beta := f.alpha.ID, f.beta.ID

	page := f.list(t, taskmodel.ListQuery{ProjectID: &alpha})
	f.want(t, "project", page, "a6", "a4", "a2", "a3", "a5", "a1")
	if page.Total != 6 || page.Counts != (taskmodel.StatusCounts{Preparing: 1, Running: 1, Waiting: 1, Blocked: 1, Completed: 1, Cancelled: 1}) {
		t.Fatalf("project total %d counts %+v", page.Total, page.Counts)
	}

	page = f.list(t, taskmodel.ListQuery{Statuses: []string{"blocked"}})
	f.want(t, "blocked", page, "b3", "a2")
	if page.Total != 2 || page.Counts != (taskmodel.StatusCounts{Preparing: 1, Running: 2, Waiting: 1, Blocked: 2, Completed: 2, Cancelled: 1}) {
		t.Fatalf("statuses do not narrow the counts: total %d counts %+v", page.Total, page.Counts)
	}
	page = f.list(t, taskmodel.ListQuery{Statuses: []string{"preparing", "running", "waiting"}})
	f.want(t, "active", page, "a6", "b1", "a4", "a1")
	if page.Total != 4 {
		t.Fatalf("active total %d", page.Total)
	}
	f.want(t, "cancelled", f.list(t, taskmodel.ListQuery{Statuses: []string{"cancelled"}}), "a5")

	page = f.list(t, taskmodel.ListQuery{AgentID: &ann})
	f.want(t, "ann", page, "a4", "b3", "a3", "a1")
	if page.Total != 4 || page.Counts != (taskmodel.StatusCounts{Running: 1, Waiting: 1, Blocked: 1, Completed: 1}) {
		t.Fatalf("agent total %d counts %+v", page.Total, page.Counts)
	}
	f.want(t, "bob, also in a fork", f.list(t, taskmodel.ListQuery{AgentID: &bob}), "a6", "a4", "a2", "b2")
	f.want(t, "cy, also before forks", f.list(t, taskmodel.ListQuery{AgentID: &cy}), "b1", "a5")
	nobody := uuid.New()
	if page := f.list(t, taskmodel.ListQuery{AgentID: &nobody}); len(page.Tasks) != 0 || page.Total != 0 || page.Counts != (taskmodel.StatusCounts{}) {
		t.Fatalf("an Agent without tasks matches none: %+v", page)
	}

	f.want(t, "title ignores case", f.list(t, taskmodel.ListQuery{Search: "login"}), "b1", "a1")
	f.want(t, "branch", f.list(t, taskmodel.ListQuery{Search: "task/log"}), "a1")
	f.want(t, "trimmed", f.list(t, taskmodel.ListQuery{Search: "  docs "}), "a2")
	f.want(t, "a percent sign is literal", f.list(t, taskmodel.ListQuery{Search: "100%"}), "a3")
	f.want(t, "an underscore is literal", f.list(t, taskmodel.ListQuery{Search: "_"}))
	f.want(t, "number", f.list(t, taskmodel.ListQuery{Search: "2"}), "a2", "b2")
	f.want(t, "number or text", f.list(t, taskmodel.ListQuery{Search: "12"}), "b2")
	f.want(t, "#number", f.list(t, taskmodel.ListQuery{Search: "#3", ProjectID: &beta}), "b3")
	f.want(t, "#number in every project", f.list(t, taskmodel.ListQuery{Search: "#1"}), "b1", "a1")
	f.want(t, "blank", f.list(t, taskmodel.ListQuery{Search: "   "}), "a6", "b1", "a4", "b3", "a2", "b2", "a3", "a5", "a1")
	f.want(t, "a huge number is text", f.list(t, taskmodel.ListQuery{Search: "#99999999999999999999999"}))
	f.want(t, "a deleted project's tasks never show", f.list(t, taskmodel.ListQuery{Search: "gone"}))
}

// Filters combine, and the counts follow all of them but the statuses.
func TestListTaskPageCombinedFilters(t *testing.T) {
	f := newTaskListFixture(t)
	ann, bob, _ := f.seed(t)
	alpha := f.alpha.ID
	page := f.list(t, taskmodel.ListQuery{ProjectID: &alpha, AgentID: &ann, Statuses: []string{"running", "completed"}})
	f.want(t, "project+agent+status", page, "a3", "a1")
	if page.Total != 2 || page.Counts != (taskmodel.StatusCounts{Running: 1, Waiting: 1, Completed: 1}) {
		t.Fatalf("total %d counts %+v", page.Total, page.Counts)
	}
	page = f.list(t, taskmodel.ListQuery{AgentID: &bob, Search: "beta", Statuses: []string{"blocked"}})
	f.want(t, "agent+search+status", page)
	if page.Total != 0 || page.Counts != (taskmodel.StatusCounts{Completed: 1}) {
		t.Fatalf("total %d counts %+v", page.Total, page.Counts)
	}
}

// Every order both ways, with ties broken by the task id in the same direction so pages do not overlap.
func TestListTaskPageSorts(t *testing.T) {
	f := newTaskListFixture(t)
	low, high := uuid.MustParse("00000000-0000-7000-8000-000000000001"), uuid.MustParse("00000000-0000-7000-8000-000000000002")
	f.add(t, "x1", listedTask{project: f.alpha.ID, title: "x1", status: "running", agents: []uuid.UUID{uuid.New()}, created: 1, updated: 50})
	f.add(t, "x2", listedTask{id: high, project: f.alpha.ID, title: "x2", status: "running", agents: []uuid.UUID{uuid.New()}, created: 2, updated: 70})
	f.add(t, "x3", listedTask{id: low, project: f.alpha.ID, title: "x3", status: "running", agents: []uuid.UUID{uuid.New()}, created: 2, updated: 70})
	f.add(t, "y1", listedTask{project: f.beta.ID, title: "y1", status: "running", agents: []uuid.UUID{uuid.New()}, created: 3, updated: 60})
	cases := []struct {
		sort string
		asc  bool
		want []string
	}{
		{taskmodel.SortUpdated, false, []string{"x2", "x3", "y1", "x1"}},
		{taskmodel.SortUpdated, true, []string{"x1", "y1", "x3", "x2"}},
		{taskmodel.SortCreated, false, []string{"y1", "x2", "x3", "x1"}},
		{taskmodel.SortCreated, true, []string{"x1", "x3", "x2", "y1"}},
		// As older tasks of different projects can, x1 and y1 are both #1 (x2 #2, x3 #3); equal numbers follow by
		// creation time.
		{taskmodel.SortNumber, false, []string{"x3", "x2", "y1", "x1"}},
		{taskmodel.SortNumber, true, []string{"x1", "y1", "x2", "x3"}},
	}
	for _, c := range cases {
		f.want(t, fmt.Sprintf("%s asc=%v", c.sort, c.asc), f.list(t, taskmodel.ListQuery{Sort: c.sort, Ascending: c.asc}), c.want...)
		// Page by page, one task each, the same order with nothing repeated or skipped.
		var paged []string
		for p := 1; p <= 4; p++ {
			paged = append(paged, f.names(f.list(t, taskmodel.ListQuery{Sort: c.sort, Ascending: c.asc, Page: p, PageSize: 1}))...)
		}
		if !slices.Equal(paged, c.want) {
			t.Fatalf("%s asc=%v by pages: %v, want %v", c.sort, c.asc, paged, c.want)
		}
	}
}

// Pages hold pageSize tasks; a page past the end holds none and still says the total.
func TestListTaskPagePages(t *testing.T) {
	f := newTaskListFixture(t)
	f.seed(t)
	page := f.list(t, taskmodel.ListQuery{Page: 2, PageSize: 4})
	f.want(t, "page 2", page, "a2", "b2", "a3", "a5")
	if page.Page != 2 || page.PageSize != 4 || page.Total != 9 {
		t.Fatalf("page %d size %d total %d", page.Page, page.PageSize, page.Total)
	}
	f.want(t, "last page", f.list(t, taskmodel.ListQuery{Page: 3, PageSize: 4}), "a1")
	page = f.list(t, taskmodel.ListQuery{Page: 4, PageSize: 4})
	if len(page.Tasks) != 0 || page.Total != 9 || page.Page != 4 || page.Counts.Running != 2 {
		t.Fatalf("past the end: %+v", page)
	}
	page = f.list(t, taskmodel.ListQuery{Page: 100000, PageSize: 100})
	if len(page.Tasks) != 0 || page.Total != 9 {
		t.Fatalf("far past the end: %+v", page)
	}
}

// A project that does not exist or is deleted is 404.
func TestListTaskPageMissingProject(t *testing.T) {
	f := newTaskListFixture(t)
	f.seed(t)
	for _, id := range []uuid.UUID{uuid.New(), f.gone.ID} {
		if _, err := f.s.ListTaskPage(context.Background(), f.org, taskmodel.ListQuery{ProjectID: &id, Sort: taskmodel.SortUpdated, Page: 1, PageSize: 50}); !apperr.Is(err, apperr.CodeNotFound) {
			t.Fatalf("project %s: %v", id, err)
		}
	}
}
