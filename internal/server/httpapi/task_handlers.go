package httpapi

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"mime"
	"net/http"
	"net/url"
	"slices"
	"strconv"
	"unicode/utf8"

	"github.com/google/uuid"
	"loop-now/internal/server/agentruntime"
	"loop-now/internal/server/apitypes"
	"loop-now/internal/server/apperr"
	"loop-now/internal/server/auth"
	"loop-now/internal/server/taskmodel"
	"loop-now/internal/server/taskruntime"
)

func (s *Server) taskReady(w http.ResponseWriter, r *http.Request) bool {
	if s.Tasks == nil {
		s.fail(w, r, apperr.NotFound("Task service"))
		return false
	}
	return true
}
func (s *Server) taskBody(w http.ResponseWriter, r *http.Request, out any) error {
	r.Body = http.MaxBytesReader(w, r.Body, s.Tasks.Options.MaxRequest)
	data, err := io.ReadAll(r.Body)
	if err != nil {
		return apperr.TooLarge("The task request exceeds the size limit.")
	}
	if _, ok := out.(*taskmodel.SubmitInput); ok {
		var fields map[string]json.RawMessage
		if json.Unmarshal(data, &fields) != nil {
			return apperr.Invalid("body", "The task request body must be a JSON object.")
		}
		if _, present := fields["edgeId"]; !present {
			return apperr.Invalid("edgeId", "Required. Give the ID of the edge to leave by, or null at the last node.")
		}
	}
	decoder := json.NewDecoder(bytes.NewReader(data))
	decoder.UseNumber()
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(out); err != nil {
		return apperr.Invalid("body", "The task request body is not valid JSON, has unknown fields or exceeds a limit.")
	}
	var extra any
	if decoder.Decode(&extra) != io.EOF {
		return apperr.Invalid("body", "The request body must contain a single JSON object.")
	}
	return nil
}
func (s *Server) taskID(w http.ResponseWriter, r *http.Request) (uuid.UUID, bool) {
	id, e := pathUUID(r, "taskId")
	if e != nil {
		s.fail(w, r, e)
		return uuid.Nil, false
	}
	return id, true
}
func (s *Server) getTask(w http.ResponseWriter, r *http.Request) {
	if !s.taskReady(w, r) {
		return
	}
	id, ok := s.taskID(w, r)
	if !ok {
		return
	}
	if p := principal(r); p.Kind == auth.KindConsole {
		d, participants, err := s.Tasks.GetLarkSwitchParticipants(r.Context(), p, id)
		if err != nil {
			s.fail(w, r, err)
			return
		}
		writeJSON(w, http.StatusOK, apitypes.ConsoleTaskDetail{Detail: d, LarkSwitchParticipants: &participants})
		return
	}
	d, e := s.Tasks.Get(r.Context(), principal(r), id)
	if e != nil {
		s.fail(w, r, e)
		return
	}
	writeJSON(w, 200, d)
}
func (s *Server) getCurrentTask(w http.ResponseWriter, r *http.Request) {
	if !s.taskReady(w, r) {
		return
	}
	p := principal(r)
	if p.Kind != auth.KindAgent || p.TaskID == uuid.Nil {
		s.fail(w, r, apperr.NotFound("Current task"))
		return
	}
	d, e := s.Tasks.Get(r.Context(), p, p.TaskID)
	if e != nil {
		s.fail(w, r, e)
		return
	}
	writeJSON(w, 200, d)
}
func (s *Server) taskNode(w http.ResponseWriter, r *http.Request) (taskmodel.NodeRun, bool) {
	n, e := s.findTaskNode(r)
	if e != nil {
		s.fail(w, r, e)
		return taskmodel.NodeRun{}, false
	}
	return n, true
}

// findTaskNode returns the node run named by the taskId and nodeRunId of the path, as the caller may see it.
func (s *Server) findTaskNode(r *http.Request) (taskmodel.NodeRun, error) {
	_, n, e := s.findTaskDetailNode(r)
	return n, e
}

// findTaskDetailNode is the task in the path and its node run.
func (s *Server) findTaskDetailNode(r *http.Request) (taskmodel.Detail, taskmodel.NodeRun, error) {
	if s.Tasks == nil {
		return taskmodel.Detail{}, taskmodel.NodeRun{}, apperr.NotFound("Task service")
	}
	id, e := pathUUID(r, "taskId")
	if e != nil {
		return taskmodel.Detail{}, taskmodel.NodeRun{}, e
	}
	node, e := pathUUID(r, "nodeRunId")
	if e != nil {
		return taskmodel.Detail{}, taskmodel.NodeRun{}, e
	}
	d, e := s.Tasks.Get(r.Context(), principal(r), id)
	if e != nil {
		return taskmodel.Detail{}, taskmodel.NodeRun{}, e
	}
	for _, n := range d.Nodes {
		if n.ID == node {
			return d, n, nil
		}
	}
	return taskmodel.Detail{}, taskmodel.NodeRun{}, apperr.NotFound("Node run")
}
func (s *Server) getTaskNode(w http.ResponseWriter, r *http.Request) {
	if !s.taskReady(w, r) {
		return
	}
	n, ok := s.taskNode(w, r)
	if ok {
		writeJSON(w, 200, n)
	}
}
func (s *Server) listTaskNodeMessages(w http.ResponseWriter, r *http.Request) {
	if !s.taskReady(w, r) {
		return
	}
	n, ok := s.taskNode(w, r)
	if !ok {
		return
	}
	limit, e := taskLimit(r)
	if e != nil {
		s.fail(w, r, e)
		return
	}
	page, e := s.Store.TaskNodeMessages(r.Context(), n.TaskID, n.ID, r.URL.Query().Get("cursor"), limit)
	if e != nil {
		s.fail(w, r, e)
		return
	}
	if runtime := s.taskInstanceRuntime(r.Context(), n.RuntimeID); runtime != "" {
		for i := range page.Messages {
			page.Messages[i].Runtime = runtime
		}
	}
	writeJSON(w, 200, page)
}

// taskInstanceRuntime is the runtime a task instance runs on (from the configuration frozen when the task started);
// empty when it cannot be told.
func (s *Server) taskInstanceRuntime(ctx context.Context, instanceID uuid.UUID) string {
	inst, err := s.Store.TaskInstance(ctx, instanceID)
	if err != nil {
		return ""
	}
	snap, err := taskruntime.Decode(inst.Snapshot)
	if err != nil {
		return ""
	}
	return agentruntime.ForProvider(snap.Configuration().Provider).ID
}
func taskLimit(r *http.Request) (int, error) {
	v := r.URL.Query().Get("limit")
	if v == "" {
		return 20, nil
	}
	n, e := strconv.Atoi(v)
	if e != nil || n < 1 || n > 100 {
		return 0, apperr.Invalid("limit", "Must be an integer between 1 and 100.")
	}
	return n, nil
}
func (s *Server) listProjectTasks(w http.ResponseWriter, r *http.Request) {
	if !s.taskReady(w, r) {
		return
	}
	id, e := pathUUID(r, "projectId")
	if e != nil {
		s.fail(w, r, e)
		return
	}
	if _, e = s.Store.GetProject(r.Context(), id); e != nil {
		s.fail(w, r, e)
		return
	}
	limit, e := taskLimit(r)
	if e != nil {
		s.fail(w, r, e)
		return
	}
	page, e := s.Store.ListTasks(r.Context(), id, r.URL.Query().Get("cursor"), limit)
	if e != nil {
		s.fail(w, r, e)
		return
	}
	writeJSON(w, 200, page)
}

// listTasks lists the tasks of every project or one, filtered, sorted and in numbered pages (GET /tasks).
func (s *Server) listTasks(w http.ResponseWriter, r *http.Request) {
	if !s.taskReady(w, r) {
		return
	}
	q, e := taskListQuery(r.URL.Query())
	if e != nil {
		s.fail(w, r, e)
		return
	}
	page, e := s.Store.ListTaskPage(r.Context(), s.Config.OrgID, q)
	if e != nil {
		s.fail(w, r, e)
		return
	}
	writeJSON(w, 200, page)
}

// taskListQuery reads the query of listTasks; an empty value counts as not given.
func taskListQuery(v url.Values) (taskmodel.ListQuery, error) {
	q := taskmodel.ListQuery{Sort: taskmodel.SortUpdated, Page: 1, PageSize: 50}
	id := func(name string) (*uuid.UUID, error) {
		raw := v.Get(name)
		if raw == "" {
			return nil, nil
		}
		parsed, err := uuid.Parse(raw)
		if err != nil {
			return nil, apperr.Invalid(name, "Must be a UUID.")
		}
		return &parsed, nil
	}
	number := func(name string, low, high int, into *int) error {
		raw := v.Get(name)
		if raw == "" {
			return nil
		}
		n, err := strconv.Atoi(raw)
		if err != nil || n < low || n > high {
			return apperr.Invalid(name, fmt.Sprintf("Must be an integer between %d and %d.", low, high))
		}
		*into = n
		return nil
	}
	var err error
	if q.ProjectID, err = id("projectId"); err != nil {
		return q, err
	}
	if q.AgentID, err = id("agentId"); err != nil {
		return q, err
	}
	for _, status := range v["status"] {
		switch status {
		case "":
		case "preparing", "running", "waiting", "blocked", "completed", "cancelled":
			if !slices.Contains(q.Statuses, status) {
				q.Statuses = append(q.Statuses, status)
			}
		default:
			return q, apperr.Invalid("status", "Must be one of preparing, running, waiting, blocked, completed and cancelled.")
		}
	}
	q.Search = v.Get("q")
	if utf8.RuneCountInString(q.Search) > 200 {
		return q, apperr.Invalid("q", "Must be at most 200 characters.")
	}
	switch sort := v.Get("sort"); sort {
	case "":
	case taskmodel.SortUpdated, taskmodel.SortCreated, taskmodel.SortNumber:
		q.Sort = sort
	default:
		return q, apperr.Invalid("sort", "Must be updated, created or number.")
	}
	switch order := v.Get("order"); order {
	case "", "desc":
	case "asc":
		q.Ascending = true
	default:
		return q, apperr.Invalid("order", "Must be desc or asc.")
	}
	if err = number("page", 1, 100000, &q.Page); err != nil {
		return q, err
	}
	return q, number("pageSize", 1, 100, &q.PageSize)
}

func (s *Server) countProjectTasks(w http.ResponseWriter, r *http.Request) {
	if !s.taskReady(w, r) {
		return
	}
	id, e := pathUUID(r, "projectId")
	if e != nil {
		s.fail(w, r, e)
		return
	}
	counts, e := s.Store.CountTasks(r.Context(), id)
	if e != nil {
		s.fail(w, r, e)
		return
	}
	writeJSON(w, 200, counts)
}
func (s *Server) createTask(w http.ResponseWriter, r *http.Request) {
	if !s.taskReady(w, r) {
		return
	}
	var in taskmodel.CreateInput
	if e := s.taskBody(w, r, &in); e != nil {
		s.fail(w, r, e)
		return
	}
	p := principal(r)
	if done, e := s.skipReplayedHook(r, p, in.ActionID); e != nil {
		s.fail(w, r, e)
		return
	} else if !done {
		project, agent, _ := s.principalScope(r, p)
		if e := s.intercept(r, "task.before_start", project, agent, nil, nil, map[string]any{"title": in.Title, "stepCount": len(in.Workflow.Steps),
			"sourceInboxMessageId": in.SourceInboxMessageID}); e != nil {
			s.fail(w, r, e)
			return
		}
	}
	out, e := s.Tasks.Create(r.Context(), p, in)
	if e != nil {
		s.fail(w, r, e)
		return
	}
	writeJSON(w, 201, out)
}
func (s *Server) retryTask(w http.ResponseWriter, r *http.Request) {
	if !s.taskReady(w, r) {
		return
	}
	id, ok := s.taskID(w, r)
	if !ok {
		return
	}
	var in taskmodel.RetryInput
	if e := s.taskBody(w, r, &in); e != nil {
		s.fail(w, r, e)
		return
	}
	out, e := s.Tasks.Retry(r.Context(), principal(r), id, in)
	if e != nil {
		s.fail(w, r, e)
		return
	}
	writeJSON(w, 200, out)
}
func (s *Server) cancelTask(w http.ResponseWriter, r *http.Request) {
	if !s.taskReady(w, r) {
		return
	}
	id, ok := s.taskID(w, r)
	if !ok {
		return
	}
	var in taskmodel.CancelInput
	if e := s.taskBody(w, r, &in); e != nil {
		s.fail(w, r, e)
		return
	}
	out, e := s.Tasks.Cancel(r.Context(), principal(r), id, in)
	if e != nil {
		s.fail(w, r, e)
		return
	}
	writeJSON(w, 200, out)
}
func (s *Server) submitTaskNode(w http.ResponseWriter, r *http.Request) {
	if !s.taskReady(w, r) {
		return
	}
	id, ok := s.taskID(w, r)
	if !ok {
		return
	}
	node, e := pathUUID(r, "nodeRunId")
	if e != nil {
		s.fail(w, r, e)
		return
	}
	var in taskmodel.SubmitInput
	if e = s.taskBody(w, r, &in); e != nil {
		s.fail(w, r, e)
		return
	}
	p := principal(r)
	if done, e := s.skipReplayedHook(r, p, in.ActionID); e != nil {
		s.fail(w, r, e)
		return
	} else if !done {
		_, agent, _ := s.principalScope(r, p)
		if e := s.intercept(r, "node.before_submit", s.taskProject(r, id), agent, &id, in.RunID, map[string]any{"nodeRunId": node, "edgeId": in.EdgeID}); e != nil {
			s.fail(w, r, e)
			return
		}
	}
	out, e := s.Tasks.Submit(r.Context(), p, id, node, in)
	if e != nil {
		s.fail(w, r, e)
		return
	}
	writeJSON(w, 200, out)
}
func (s *Server) failTaskNode(w http.ResponseWriter, r *http.Request) {
	if !s.taskReady(w, r) {
		return
	}
	id, ok := s.taskID(w, r)
	if !ok {
		return
	}
	node, e := pathUUID(r, "nodeRunId")
	if e != nil {
		s.fail(w, r, e)
		return
	}
	var in taskmodel.FailInput
	if e = s.taskBody(w, r, &in); e != nil {
		s.fail(w, r, e)
		return
	}
	out, e := s.Tasks.Fail(r.Context(), principal(r), id, node, in)
	if e != nil {
		s.fail(w, r, e)
		return
	}
	writeJSON(w, 200, out)
}
func (s *Server) publishTaskArtifact(w http.ResponseWriter, r *http.Request) {
	if !s.taskReady(w, r) {
		return
	}
	id, ok := s.taskID(w, r)
	if !ok {
		return
	}
	action, e := uuid.Parse(r.URL.Query().Get("actionId"))
	if e != nil {
		s.fail(w, r, apperr.Invalid("actionId", "Must be a valid UUID."))
		return
	}
	node, e := uuid.Parse(r.URL.Query().Get("nodeRunId"))
	if e != nil {
		s.fail(w, r, apperr.Invalid("nodeRunId", "Must be a valid UUID."))
		return
	}
	if r.Header.Get("Content-Type") != "application/octet-stream" {
		s.fail(w, r, apperr.Invalid("Content-Type", "Must be application/octet-stream."))
		return
	}
	data, e := io.ReadAll(http.MaxBytesReader(w, r.Body, s.Tasks.Options.MaxArtifact))
	if e != nil {
		s.fail(w, r, apperr.TooLarge("The artifact exceeds the size limit."))
		return
	}
	out, e := s.Tasks.Publish(r.Context(), principal(r), id, node, action, r.URL.Query().Get("name"), r.URL.Query().Get("contentType"), data)
	if e != nil {
		s.fail(w, r, e)
		return
	}
	writeJSON(w, 201, out)
}
func (s *Server) downloadTaskArtifact(w http.ResponseWriter, r *http.Request) {
	if !s.taskReady(w, r) {
		return
	}
	id, ok := s.taskID(w, r)
	if !ok {
		return
	}
	artifact, e := pathUUID(r, "artifactId")
	if e != nil {
		s.fail(w, r, e)
		return
	}
	a, data, e := s.Tasks.Download(r.Context(), principal(r), id, artifact)
	if e != nil {
		s.fail(w, r, e)
		return
	}
	w.Header().Set("Content-Type", "application/octet-stream")
	w.Header().Set("Content-Disposition", mime.FormatMediaType("attachment", map[string]string{"filename": a.Name}))
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.Header().Set("X-Content-SHA256", a.SHA256)
	w.Header().Set("Content-Length", strconv.Itoa(len(data)))
	w.WriteHeader(200)
	_, _ = w.Write(data)
}
func (s *Server) streamTaskEvents(w http.ResponseWriter, r *http.Request) { s.streamTasks(w, r, false) }
func (s *Server) streamProjectTaskEvents(w http.ResponseWriter, r *http.Request) {
	s.streamTasks(w, r, true)
}
func (s *Server) streamTasks(w http.ResponseWriter, r *http.Request, project bool) {
	if !s.taskReady(w, r) {
		return
	}
	var taskID, projectID *uuid.UUID
	if project {
		id, err := pathUUID(r, "projectId")
		if err != nil {
			s.fail(w, r, err)
			return
		}
		projectID = &id
	} else {
		id, ok := s.taskID(w, r)
		if !ok {
			return
		}
		taskID = &id
	}
	ls, err := s.openTaskStream(r.Context(), principal(r), taskID, projectID, r.Header.Get("Last-Event-ID"))
	if err != nil {
		s.fail(w, r, err)
		return
	}
	s.serveStream(w, r, ls, "stream", "tasks")
}

func (s *Server) listTaskAgents(w http.ResponseWriter, r *http.Request) {
	if !s.taskReady(w, r) {
		return
	}
	out, e := s.Tasks.AvailableAgents(r.Context(), principal(r))
	if e != nil {
		s.fail(w, r, e)
		return
	}
	writeJSON(w, 200, out)
}

func (s *Server) taskEventView(ctx context.Context, p auth.Principal, kind string, data json.RawMessage) (json.RawMessage, error) {
	if kind == "message.created" {
		var message taskmodel.Message
		if e := json.Unmarshal(data, &message); e != nil {
			return nil, e
		}
		message.ErrorMessage = taskmodel.PublicError(message.ErrorCode, message.ErrorMessage)
		return json.Marshal(message)
	}
	if kind != "node.updated" {
		return data, nil
	}
	var event struct {
		Node taskmodel.NodeRun `json:"node"`
	}
	decoder := json.NewDecoder(bytes.NewReader(data))
	decoder.UseNumber()
	if err := decoder.Decode(&event); err != nil {
		return nil, err
	}
	if q := event.Node.Question; q != nil {
		view, e := s.Tasks.QuestionView(ctx, p, *q)
		if e != nil {
			return nil, e
		}
		event.Node.Question = &view
	}
	return json.Marshal(event)
}

func (s *Server) listManagerTasks(w http.ResponseWriter, r *http.Request) {
	if !s.taskReady(w, r) {
		return
	}
	limit, e := taskLimit(r)
	if e != nil {
		s.fail(w, r, e)
		return
	}
	out, e := s.Tasks.ManagerTasks(r.Context(), principal(r), r.URL.Query().Get("cursor"), limit)
	if e != nil {
		s.fail(w, r, e)
		return
	}
	writeJSON(w, 200, out)
}
func (s *Server) removeTaskWorkspace(w http.ResponseWriter, r *http.Request) {
	if !s.taskReady(w, r) {
		return
	}
	id, ok := s.taskID(w, r)
	if !ok {
		return
	}
	var in taskmodel.RemoveWorkspaceInput
	if e := s.taskBody(w, r, &in); e != nil {
		s.fail(w, r, e)
		return
	}
	out, e := s.Tasks.RemoveWorkspace(r.Context(), principal(r), id, in)
	if e != nil {
		s.fail(w, r, e)
		return
	}
	writeJSON(w, http.StatusOK, out)
}
