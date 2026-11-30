package push_test

import (
	"context"
	"errors"
	"testing"
	"time"

	"github.com/google/uuid"

	"loop-now/internal/server/executor"
	"loop-now/internal/server/push"
	"loop-now/internal/server/relay"
	"loop-now/internal/server/store"
	"loop-now/internal/server/taskmodel"
)

var errNotFound = errors.New("not found")

type lookup struct {
	agents   map[uuid.UUID]store.Agent
	projects map[uuid.UUID]store.Project
	tasks    map[uuid.UUID]taskmodel.Record
}

func (l *lookup) GetAgent(_ context.Context, id uuid.UUID) (store.Agent, error) {
	if a, ok := l.agents[id]; ok {
		return a, nil
	}
	return store.Agent{}, errNotFound
}

func (l *lookup) GetProject(_ context.Context, id uuid.UUID) (store.Project, error) {
	if p, ok := l.projects[id]; ok {
		return p, nil
	}
	return store.Project{}, errNotFound
}

func (l *lookup) GetTask(_ context.Context, id uuid.UUID) (taskmodel.Record, error) {
	if t, ok := l.tasks[id]; ok {
		return t, nil
	}
	return taskmodel.Record{}, errNotFound
}

var (
	projectID = uuid.MustParse("01a215dc-c930-7372-8082-73044755c643")
	agentID   = uuid.MustParse("01a215dc-cbbb-7718-bcb8-35b9fd609081")
	managerID = uuid.MustParse("01a215dc-cd71-7ba4-a190-31142f6caf0f")
	platform  = uuid.MustParse("01a215dc-c937-7f2e-98f6-a4473725a49f")
	taskID    = uuid.MustParse("01a22c47-ebf4-74f5-814b-28014e264f71")
	nodeID    = uuid.MustParse("01a22c47-ebf4-7ec5-aaa8-38f44f863a1f")
	runID     = uuid.MustParse("01a22c47-f8af-7203-8b9f-c4855fce514c")
)

// sourcesEnv is a signed-in computer whose project is called "手机 App" (a name the path must percent-encode).
func sourcesEnv(t *testing.T) (*env, *push.Sources, *lookup) {
	e := newEnv(t, true)
	pid := projectID
	l := &lookup{
		agents: map[uuid.UUID]store.Agent{
			agentID:   {ID: agentID, Name: "loop-now-server", ProjectID: &pid, ProjectName: "手机 App"}, // check-english: zh (a Chinese project name is percent-encoded in paths)
			managerID: {ID: managerID, Name: "loop-now-main", ProjectID: &pid, ProjectName: "手机 App"}, // check-english: zh (as above)
			platform:  {ID: platform, Name: "helper"},
		},
		projects: map[uuid.UUID]store.Project{projectID: {ID: projectID, Name: "手机 App", ManagerAgentID: &[]uuid.UUID{managerID}[0]}}, // check-english: zh (as above)
		tasks: map[uuid.UUID]taskmodel.Record{taskID: {View: taskmodel.Detail{Task: taskmodel.Summary{ID: taskID, ProjectID: projectID,
			Title: "Push notifications", Status: "running"}}}},
	}
	if err := e.acc.SetNotify(relay.NotificationSettings{Enabled: true, ApprovalRequested: true, QuestionAsked: true, TaskFinished: true,
		TaskBlocked: true, ReplyFinished: true}); err != nil {
		t.Fatal(err)
	}
	return e, &push.Sources{N: e.n, St: l, LongReply: time.Minute}, l
}

const encoded = "/p/%E6%89%8B%E6%9C%BA%20App"

// sent waits for the relay to accept n events and checks the last one; title nil means none.
func (e *env) sent(n int, kind, agent string, project any, title any, path string) {
	e.t.Helper()
	b := e.waitEvents(n)[n-1].Body
	want := map[string]any{"kind": kind, "agentName": agent, "projectName": project, "title": title, "path": path}
	for k, v := range want {
		if b[k] != v {
			e.t.Errorf("event %d: %s = %#v, want %#v", n, k, b[k], v)
		}
	}
}

func TestApprovalsOfAnAgentAndOfATaskStep(t *testing.T) {
	e, s, _ := sourcesEnv(t)
	run := runID
	r := store.PermissionRequest{ID: uuid.New(), AgentID: agentID, RunID: &run, Kind: executor.PermissionCommand,
		Title: "Run rm -rf ./build", Detail: &[]string{"rm -rf ./build"}[0], State: "pending"}
	s.PermissionRequested(r)
	e.sent(1, "approval_requested", "loop-now-server", "手机 App", "Run a command", encoded+"/agents/"+agentID.String()+"/chat#run-"+runID.String()) // check-english: zh (as above)
	// Answered or cancelled: nothing.
	r.State = "approved"
	s.PermissionRequested(r)
	// A task step's request opens its node.
	node := nodeID
	s.PermissionRequested(store.PermissionRequest{ID: uuid.New(), AgentID: agentID, TaskID: &[]uuid.UUID{taskID}[0], NodeRunID: &node,
		Kind: executor.PermissionFileChange, Title: "Edit secret.go", State: "pending"})
	e.sent(2, "approval_requested", "loop-now-server", "手机 App", "Change files", encoded+"/tasks/"+taskID.String()+"?record="+nodeID.String()) // check-english: zh (as above)
	// A platform Agent's request of an unknown kind.
	s.PermissionRequested(store.PermissionRequest{ID: uuid.New(), AgentID: platform, RunID: &run, Kind: "other", State: "pending"})
	e.sent(3, "approval_requested", "helper", nil, nil, "/platform/agents/"+platform.String()+"/chat#run-"+runID.String())
	if n := len(e.fake.EventCalls()); n != 3 {
		t.Fatalf("%d events", n)
	}
}

func question(from store.PartyView) store.InboxMessage {
	return store.InboxMessage{ID: uuid.New(), From: from, To: store.PartyView{Party: store.ConsoleParty},
		Text: "Should I delete the old branch?\nIt has 3 commits.", Question: &store.InboxQuestion{State: "open"}}
}

func TestQuestionsToThePerson(t *testing.T) {
	e, s, _ := sourcesEnv(t)
	from := store.PartyView{Party: store.AgentParty(agentID), Name: "loop-now-server", ProjectName: "手机 App"} // check-english: zh (as above)
	m := question(from)
	s.InboxCreated(m)
	// The question's text is not sent.
	e.sent(1, "question_asked", "loop-now-server", "手机 App", nil, encoded+"/agents/"+agentID.String()+"/chat") // check-english: zh (as above)
	// A task step's question opens its node, titled with the task.
	node := nodeID
	inTask := question(from)
	inTask.Task = &store.InboxTaskRef{TaskID: taskID, NodeRunID: &node}
	s.InboxCreated(inTask)
	e.sent(2, "question_asked", "loop-now-server", "手机 App", "Push notifications", encoded+"/tasks/"+taskID.String()+"?record="+nodeID.String()) // check-english: zh (as above)
	// Not questions to the person: an approval's question, a plain message, one to another Agent, one from an
	// external identity, a cancelled one.
	approval := question(from)
	approval.Question.Kind = "permission"
	plain := question(from)
	plain.Question = nil
	toAgent := question(from)
	toAgent.To = store.PartyView{Party: store.AgentParty(managerID)}
	external := question(store.PartyView{Party: store.IdentityParty(uuid.New()), Name: "lark"})
	cancelled := question(from)
	cancelled.CancelledAt = &[]time.Time{time.Now()}[0]
	for _, m := range []store.InboxMessage{approval, plain, toAgent, external, cancelled} {
		s.InboxCreated(m)
	}
	// The next one that goes proves the others did not.
	s.InboxCreated(question(from))
	e.waitEvents(3)
	if n := len(e.fake.EventCalls()); n != 3 {
		t.Fatalf("%d events", n)
	}
}

func taskRecord(status string, nodes ...taskmodel.NodeRun) taskmodel.Record {
	return taskmodel.Record{View: taskmodel.Detail{Task: taskmodel.Summary{ID: taskID, ProjectID: projectID, Title: "Push notifications",
		Status: status}, Nodes: nodes}}
}

func TestTasksThatCompleteOrBlock(t *testing.T) {
	e, s, _ := sourcesEnv(t)
	first := taskmodel.NodeRun{ID: uuid.New(), AgentName: "loop-now-server", Status: "completed"}
	last := taskmodel.NodeRun{ID: nodeID, AgentName: "loop-now-web", Status: "completed"}
	s.TaskStatusChanged(taskRecord("running", first, last), taskRecord("completed", first, last))
	e.sent(1, "task_finished", "loop-now-web", "手机 App", "Push notifications", encoded+"/tasks/"+taskID.String()+"?record="+nodeID.String()) // check-english: zh (as above)
	blocked := taskmodel.NodeRun{ID: nodeID, AgentName: "loop-now-server", Status: "blocked"}
	later := taskmodel.NodeRun{ID: uuid.New(), AgentName: "loop-now-web", Status: "cancelled"}
	s.TaskStatusChanged(taskRecord("running", first, blocked, later), taskRecord("blocked", first, blocked, later))
	e.sent(2, "task_blocked", "loop-now-server", "手机 App", "Push notifications", encoded+"/tasks/"+taskID.String()+"?record="+nodeID.String()) // check-english: zh (as above)
	// Blocked before any step ran: the Manager's.
	s.TaskStatusChanged(taskRecord("preparing"), taskRecord("blocked"))
	e.sent(3, "task_blocked", "loop-now-main", "手机 App", "Push notifications", encoded+"/tasks/"+taskID.String()) // check-english: zh (as above)
	// No change of status, or another status: nothing.
	for _, c := range [][2]string{{"blocked", "blocked"}, {"completed", "completed"}, {"running", "waiting"}, {"running", "cancelled"},
		{"blocked", "running"}, {"preparing", "running"}} {
		s.TaskStatusChanged(taskRecord(c[0], last), taskRecord(c[1], last))
	}
	s.TaskStatusChanged(taskRecord("waiting", last), taskRecord("completed", last))
	e.waitEvents(4)
	if n := len(e.fake.EventCalls()); n != 4 {
		t.Fatalf("%d events", n)
	}
}

func run(origin, status string, took time.Duration) store.Run {
	queued := time.Now().Add(-took)
	ended := time.Now()
	return store.Run{ID: runID, AgentID: agentID, Origin: origin, Status: status, QueuedAt: queued, EndedAt: &ended}
}

func TestLongRepliesToThePersonsOwnMessage(t *testing.T) {
	e, s, _ := sourcesEnv(t)
	s.RunEnded(run("console", "completed", 61*time.Second))
	e.sent(1, "reply_finished", "loop-now-server", "手机 App", nil, encoded+"/agents/"+agentID.String()+"/chat#run-"+runID.String()) // check-english: zh (as above)
	// Quick replies, replies to anything but the person's message, and stopped ones: nothing.
	s.RunEnded(run("console", "completed", 20*time.Second))
	s.RunEnded(run("inbox_reminder", "completed", 5*time.Minute))
	s.RunEnded(run("sleep_wake", "completed", 5*time.Minute))
	s.RunEnded(run("console_compact", "completed", 5*time.Minute))
	s.RunEnded(run("console", "interrupted", 5*time.Minute))
	s.RunEnded(run("console", "failed", 2*time.Minute))
	e.sent(2, "reply_finished", "loop-now-server", "手机 App", nil, encoded+"/agents/"+agentID.String()+"/chat#run-"+runID.String()) // check-english: zh (as above)
	if n := len(e.fake.EventCalls()); n != 2 {
		t.Fatalf("%d events", n)
	}
}

func TestNothingIsBuiltWhenNotWanted(t *testing.T) {
	e, s, l := sourcesEnv(t)
	if err := e.acc.SetNotify(relay.NotificationSettings{Enabled: true, TaskFinished: true}); err != nil {
		t.Fatal(err)
	}
	// Kinds that are off never reach the lookup.
	l.agents = nil
	s.PermissionRequested(store.PermissionRequest{AgentID: agentID, RunID: &[]uuid.UUID{runID}[0], State: "pending"})
	s.InboxCreated(question(store.PartyView{Party: store.AgentParty(agentID), Name: "loop-now-server"}))
	s.RunEnded(run("console", "completed", time.Hour))
	if e.n.Pending() != 0 {
		t.Fatalf("%d events queued", e.n.Pending())
	}
	// Nil sources do nothing.
	var none *push.Sources
	none.PermissionRequested(store.PermissionRequest{State: "pending"})
	none.InboxCreated(store.InboxMessage{})
	none.TaskStatusChanged(taskRecord("running"), taskRecord("completed"))
	none.RunEnded(run("console", "completed", time.Hour))
}
