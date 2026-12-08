package push

import (
	"context"
	"log/slog"
	"net/url"
	"time"

	"github.com/google/uuid"

	"loop-now/internal/server/executor"
	"loop-now/internal/server/relay"
	"loop-now/internal/server/store"
	"loop-now/internal/server/taskmodel"
)

// Lookup reads the names an event carries (*store.Store).
type Lookup interface {
	GetAgent(ctx context.Context, id uuid.UUID) (store.Agent, error)
	GetProject(ctx context.Context, id uuid.UUID) (store.Project, error)
	GetTask(ctx context.Context, id uuid.UUID) (taskmodel.Record, error)
}

// DefaultLongReply is how long a reply to the person's own message must take before its end is worth a notification:
// quick chats do not buzz the phone.
const DefaultLongReply = time.Minute

// Sources turns what happens on this computer into events for the Notifier: an approval waiting, a question to the
// person, a task that completed or blocked, a long reply to the person's own message that ended. Each method returns at
// once; names are read in the Notifier's loop. A nil Sources, or one without a Notifier, does nothing.
type Sources struct {
	N   *Notifier
	St  Lookup
	Log *slog.Logger
	// LongReply overrides DefaultLongReply.
	LongReply time.Duration
}

func (s *Sources) on() bool { return s != nil && s.N != nil && s.St != nil }

func (s *Sources) log() *slog.Logger {
	if s.Log != nil {
		return s.Log
	}
	return slog.New(slog.DiscardHandler)
}

// PermissionRequested follows a permission request after it changed: a new one (pending) waits for the person.
func (s *Sources) PermissionRequested(r store.PermissionRequest) {
	if !s.on() || r.State != "pending" {
		return
	}
	s.N.NotifyLater(relay.KindApprovalRequested, func(ctx context.Context) (Event, bool) {
		a, err := s.St.GetAgent(ctx, r.AgentID)
		if err != nil {
			s.log().Debug("no event for a permission request: its Agent could not be read", "agentId", r.AgentID, "err", err)
			return Event{}, false
		}
		ev := Event{AgentName: a.Name, ProjectName: a.ProjectName, Title: approvalLabel(r.Kind)}
		if r.TaskID != nil {
			ev.Path = s.taskPath(ctx, *r.TaskID, r.NodeRunID)
		} else {
			ev.Path = agentPath(a) + runAnchor(r.RunID)
		}
		return ev, true
	})
}

// approvalLabel says what kind of action waits for approval, never the command, file or input itself.
func approvalLabel(kind string) string {
	switch kind {
	case executor.PermissionCommand:
		return "Run a command"
	case executor.PermissionFileChange:
		return "Change files"
	case executor.PermissionNetwork:
		return "Use the network"
	case executor.PermissionTool:
		return "Use a tool"
	case executor.PermissionManage:
		return "Change projects or Agents"
	}
	return ""
}

// InboxCreated follows a new Inbox message: an open question from an Agent (or a task step) to the person, other than
// an approval (PermissionRequested has those).
func (s *Sources) InboxCreated(m store.InboxMessage) {
	if !s.on() || m.To.Kind != "console" || m.From.Kind != "agent" || m.Question == nil || m.Question.Kind != "" ||
		m.Question.State != "open" || m.CancelledAt != nil {
		return
	}
	s.N.NotifyLater(relay.KindQuestionAsked, func(ctx context.Context) (Event, bool) {
		// The question's text stays on this computer: a task step's question carries the task's title, an Agent's none.
		ev := Event{AgentName: m.From.Name, ProjectName: m.From.ProjectName}
		if m.Task != nil {
			ev.Path = s.taskPath(ctx, m.Task.TaskID, m.Task.NodeRunID)
			if rec, err := s.St.GetTask(ctx, m.Task.TaskID); err == nil {
				ev.Title = rec.View.Task.Title
			}
			return ev, true
		}
		a, err := s.St.GetAgent(ctx, m.From.ID)
		if err != nil {
			s.log().Debug("no event for a question: its Agent could not be read", "agentId", m.From.ID, "err", err)
			return Event{}, false
		}
		ev.Path = agentPath(a)
		return ev, true
	})
}

// TaskStatusChanged follows a task after a change was saved: it completed or blocked.
func (s *Sources) TaskStatusChanged(before, after taskmodel.Record) {
	if !s.on() || before.View.Task.Status == after.View.Task.Status {
		return
	}
	var kind string
	switch after.View.Task.Status {
	case "completed":
		kind = relay.KindTaskFinished
	case "blocked":
		kind = relay.KindTaskBlocked
	default:
		return
	}
	task := after.View.Task
	node := lastNode(after.View.Nodes, task.Status)
	s.N.NotifyLater(kind, func(ctx context.Context) (Event, bool) {
		ev := Event{Title: task.Title}
		var nodeID *uuid.UUID
		if node != nil {
			ev.AgentName, nodeID = node.AgentName, &node.ID
		}
		p, err := s.St.GetProject(ctx, task.ProjectID)
		if err != nil {
			s.log().Debug("no event for a task: its project could not be read", "taskId", task.ID, "err", err)
			return Event{}, false
		}
		ev.ProjectName, ev.Path = p.Name, taskPath(p.Name, task.ID, nodeID)
		if ev.AgentName == "" && p.ManagerAgentID != nil {
			// Blocked before any step ran: the Manager's task.
			if a, err := s.St.GetAgent(ctx, *p.ManagerAgentID); err == nil {
				ev.AgentName = a.Name
			}
		}
		return ev, true
	})
}

// lastNode is the latest node with status, else the latest node; nil when there is none.
func lastNode(nodes []taskmodel.NodeRun, status string) *taskmodel.NodeRun {
	for i := len(nodes) - 1; i >= 0; i-- {
		if nodes[i].Status == status {
			return &nodes[i]
		}
	}
	if len(nodes) > 0 {
		return &nodes[len(nodes)-1]
	}
	return nil
}

// RunEnded follows a regular Agent's reply after it ended: a reply to the person's own message that took at least
// LongReply, and did not end because it was stopped.
func (s *Sources) RunEnded(r store.Run) {
	long := s.longReply()
	if !s.on() || r.Origin != "console" || r.EndedAt == nil || r.Status != "completed" && r.Status != "failed" ||
		r.EndedAt.Sub(r.QueuedAt) < long {
		return
	}
	s.N.NotifyLater(relay.KindReplyFinished, func(ctx context.Context) (Event, bool) {
		a, err := s.St.GetAgent(ctx, r.AgentID)
		if err != nil {
			return Event{}, false
		}
		id := r.ID
		return Event{AgentName: a.Name, ProjectName: a.ProjectName, Path: agentPath(a) + runAnchor(&id)}, true
	})
}

func (s *Sources) longReply() time.Duration {
	if s != nil && s.LongReply > 0 {
		return s.LongReply
	}
	return DefaultLongReply
}

// agentPath is the Agent's conversation in the console: /p/<project>/agents/<id>/chat, or /platform/… for an Agent
// outside a project.
func agentPath(a store.Agent) string {
	if a.ProjectID == nil {
		return "/platform/agents/" + a.ID.String() + "/chat"
	}
	return "/p/" + url.PathEscape(a.ProjectName) + "/agents/" + a.ID.String() + "/chat"
}

// runAnchor centers the conversation on a reply (the console's #run-<id>); empty for none.
func runAnchor(runID *uuid.UUID) string {
	if runID == nil {
		return ""
	}
	return "#run-" + runID.String()
}

// taskPath is a task's page with the node selected: /p/<project>/tasks/<id>?record=<node run id>.
func taskPath(projectName string, taskID uuid.UUID, nodeRunID *uuid.UUID) string {
	p := "/p/" + url.PathEscape(projectName) + "/tasks/" + taskID.String()
	if nodeRunID != nil {
		p += "?record=" + nodeRunID.String()
	}
	return p
}

// taskPath reads the task's project for its page; the overview when it cannot.
func (s *Sources) taskPath(ctx context.Context, taskID uuid.UUID, nodeRunID *uuid.UUID) string {
	rec, err := s.St.GetTask(ctx, taskID)
	if err != nil {
		return "/"
	}
	p, err := s.St.GetProject(ctx, rec.View.Task.ProjectID)
	if err != nil {
		return "/"
	}
	return taskPath(p.Name, taskID, nodeRunID)
}
