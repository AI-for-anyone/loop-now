package store_test

import (
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"

	"loop-now/internal/server/agentactivity"
	"loop-now/internal/server/apperr"
	"loop-now/internal/server/store"
	"loop-now/internal/server/toolcommand"
	"loop-now/internal/testutil/sqlitetest"
)

func (e *recEnv) activityOf(agent uuid.UUID) agentactivity.Activity {
	e.t.Helper()
	all, err := e.s.AgentActivities(e.ctx, []uuid.UUID{agent})
	if err != nil {
		e.t.Fatal(err)
	}
	return all[agent]
}

// wantActivity checks the Agent's activity without its time, which it returns.
func (e *recEnv) wantActivity(when string, want agentactivity.Activity) *time.Time {
	e.t.Helper()
	return e.wantActivityOf(e.agent, when, want)
}

func (e *recEnv) wantActivityOf(agent uuid.UUID, when string, want agentactivity.Activity) *time.Time {
	e.t.Helper()
	got := e.activityOf(agent)
	at := got.At
	if (at == nil) != (want.State == agentactivity.StateNone) {
		e.t.Fatalf("%s: at = %v in state %s", when, at, got.State)
	}
	same := func(a, b *uuid.UUID) bool { return a == nil && b == nil || a != nil && b != nil && *a == *b }
	sameTask := got.Task == nil && want.Task == nil || got.Task != nil && want.Task != nil && *got.Task == *want.Task
	if got.State != want.State || got.Kind != want.Kind || got.Text != want.Text || got.Unseen != want.Unseen || !same(got.RunID, want.RunID) || !sameTask {
		e.t.Fatalf("%s: %+v (run %v, task %+v), want %+v (run %v, task %+v)", when, got, got.RunID, got.Task, want, want.RunID, want.Task)
	}
	return at
}

func (e *recEnv) seen(run uuid.UUID) {
	e.t.Helper()
	if err := e.s.MarkAgentSeen(e.ctx, e.agent, run); err != nil {
		e.t.Fatal(err)
	}
}

func (e *recEnv) end(run uuid.UUID, end store.RunEnd) store.Run {
	e.t.Helper()
	r, _, ok, err := e.s.FinishRun(e.ctx, run, end)
	if err != nil || !ok {
		e.t.Fatal(ok, err)
	}
	return r
}

// The last reply: its first line, how it ended, and whether the person has seen it.
func TestActivityOfTheLastReply(t *testing.T) {
	e := newRecEnv(t)
	e.wantActivity("no reply yet", agentactivity.Activity{State: agentactivity.StateNone})

	run := e.turn("go", "completed", "## Two pages moved\n\nThe rest tomorrow.")
	at := e.wantActivity("a reply", agentactivity.Activity{State: agentactivity.StateDone, Text: "Two pages moved", RunID: &run.ID, Unseen: true})
	if ended, err := e.s.GetRun(e.ctx, run.ID); err != nil || !ended.EndedAt.Equal(*at) {
		t.Fatalf("at = %v, want when it ended, %v (%v)", at, ended.EndedAt, err)
	}
	e.seen(run.ID)
	e.wantActivity("seen", agentactivity.Activity{State: agentactivity.StateDone, Text: "Two pages moved", RunID: &run.ID})

	bad := e.turn("go", "failed", "Half a sentence")
	e.wantActivity("a failed reply says why", agentactivity.Activity{State: agentactivity.StateFailed, Text: "boom", RunID: &bad.ID, Unseen: true})
	e.seen(run.ID)
	e.wantActivity("an older run changes nothing", agentactivity.Activity{State: agentactivity.StateFailed, Text: "boom", RunID: &bad.ID, Unseen: true})
	e.seen(bad.ID)
	e.seen(run.ID)
	e.wantActivity("seen stays seen", agentactivity.Activity{State: agentactivity.StateFailed, Text: "boom", RunID: &bad.ID})

	stopped := e.turn("go", "interrupted", "I began with")
	e.wantActivity("a reply cut short by a new message", agentactivity.Activity{State: agentactivity.StateDone, Text: "I began with", RunID: &stopped.ID, Unseen: true})
	silent := e.turn("go", "interrupted", "")
	e.wantActivity("a reply stopped before it said anything", agentactivity.Activity{State: agentactivity.StateDone, RunID: &silent.ID, Unseen: true})

	cut := e.send(true, "")
	e.end(cut.ID, store.RunEnd{Status: "interrupted", EndReason: "server_restart", Text: "Half"})
	restarted := agentactivity.Activity{State: agentactivity.StateFailed, Text: "The server restarted before the reply ended.", RunID: &cut.ID, Unseen: true}
	e.wantActivity("cut off by a restart", restarted)

	// Neither is a reply: a message that never ran, and /compact.
	never := e.send(true, "")
	e.end(never.ID, store.RunEnd{Status: "interrupted", EndReason: "no_pending_messages"})
	merged := e.send(true, "")
	e.end(merged.ID, store.RunEnd{Status: "interrupted", EndReason: "merged_into_reply"})
	compact := e.compactRun("", store.RunEnd{Status: "completed"})
	e.wantActivity("after turns that are no replies", restarted)
	e.seen(compact.ID)
	restarted.Unseen = false
	e.wantActivity("seen with what came after it", restarted)
}

// The line of a reply is the first line of what it says after its last tool call, not of what it said before it began to work.
func TestActivityOfAReplyWithTools(t *testing.T) {
	e := newRecEnv(t)
	say := func(run uuid.UUID, deltas ...string) {
		for _, d := range deltas {
			e.s.Work.Words(run, d)
		}
	}
	use := func(run uuid.UUID, id string) {
		t.Helper()
		for _, state := range []string{"started", "succeeded"} {
			if err := e.s.AddToolEvent(e.ctx, run, store.ToolEvent{ToolCallID: id, ToolName: "Bash", State: state, At: time.Now()}); err != nil {
				t.Fatal(err)
			}
		}
	}
	begin := func() store.Run {
		t.Helper()
		run := e.send(true, "")
		if err := e.s.SetRunRunning(e.ctx, run.ID, 1); err != nil {
			t.Fatal(err)
		}
		return run
	}
	run := begin()
	say(run.ID, "Let me look ", "at the notes.")
	use(run.ID, "1")
	say(run.ID, "\n\nNow the ", "second one.")
	use(run.ID, "2")
	say(run.ID, "\n\n**Two pages** ", "moved.\n\nThe rest tomorrow.")
	e.end(run.ID, store.RunEnd{Status: "completed", Text: "Let me look at the notes.\n\nNow the second one.\n\n**Two pages** moved.\n\nThe rest tomorrow."})
	e.wantActivity("what it said last", agentactivity.Activity{State: agentactivity.StateDone, Text: "Two pages moved.", RunID: &run.ID, Unseen: true})

	quiet := begin()
	say(quiet.ID, "I send it now.")
	use(quiet.ID, "1")
	say(quiet.ID, "\n\n")
	e.end(quiet.ID, store.RunEnd{Status: "completed", Text: "I send it now.\n\n"})
	e.wantActivity("nothing said after the tool", agentactivity.Activity{State: agentactivity.StateDone, Text: "I send it now.", RunID: &quiet.ID, Unseen: true})
}

// What the person saw while the Agent was still working is not the end of the reply.
func TestSeenWhileWorkingIsUnseenWhenItEnds(t *testing.T) {
	e := newRecEnv(t)
	first := e.send(true, "")
	e.seen(first.ID) // before any reply ended: nothing is stored of a reply yet
	e.wantActivity("working", agentactivity.Activity{State: agentactivity.StateBusy, RunID: &first.ID})
	queued := e.send(false, "queue")
	e.end(first.ID, store.RunEnd{Status: "completed", Text: "One"})
	e.wantActivity("the reply ended out of sight", agentactivity.Activity{State: agentactivity.StateDone, Text: "One", RunID: &first.ID, Unseen: true})

	// The next reply on screen has the one before it above it.
	if _, ok, err := e.s.StartQueuedRun(e.ctx, queued.ID, uuid.Must(uuid.NewV7())); err != nil || !ok {
		t.Fatal(ok, err)
	}
	e.seen(queued.ID)
	e.end(queued.ID, store.RunEnd{Status: "interrupted", EndReason: "no_pending_messages"})
	e.wantActivity("the reply before the one on screen is seen", agentactivity.Activity{State: agentactivity.StateDone, Text: "One", RunID: &first.ID})
}

func TestMarkAgentSeenKnowsItsConversation(t *testing.T) {
	e := newRecEnv(t)
	run := e.turn("go", "completed", "One")
	other, err := e.s.CreateAgent(e.ctx, store.ProjectScope(e.dc.Project.ID), "B", "anthropic", "claude-x", "")
	if err != nil {
		t.Fatal(err)
	}
	taskID, _, _, turn := taskConsoleRecord(t, e.s)
	_ = taskID
	for name, c := range map[string][2]uuid.UUID{
		"another Agent's run": {other.ID, run.ID},
		"no such run":         {e.agent, uuid.Must(uuid.NewV7())},
		"no such Agent":       {uuid.Must(uuid.NewV7()), run.ID},
		"a task's turn":       {e.agent, turn.ID},
	} {
		if err := e.s.MarkAgentSeen(e.ctx, c[0], c[1]); !apperr.Is(err, apperr.CodeNotFound) {
			t.Errorf("%s: %v, want not_found", name, err)
		}
	}
	if err := e.s.SoftDeleteAgent(e.ctx, e.agent); err != nil {
		t.Fatal(err)
	}
	if err := e.s.MarkAgentSeen(e.ctx, e.agent, run.ID); !apperr.Is(err, apperr.CodeNotFound) {
		t.Errorf("a deleted Agent: %v, want not_found", err)
	}
}

// The conversation at work: the command or tool in use, in the run record's words.
func TestActivityWhileWorking(t *testing.T) {
	e := newRecEnv(t)
	before := e.turn("go", "completed", "One")
	run := e.send(true, "")
	busy := agentactivity.Activity{State: agentactivity.StateBusy, RunID: &run.ID}
	at := e.wantActivity("starting", busy)
	if !at.Equal(*run.StartedAt) {
		t.Fatalf("at = %v, want when it started, %v", at, run.StartedAt)
	}
	if err := e.s.SetRunRunning(e.ctx, run.ID, 1); err != nil {
		t.Fatal(err)
	}
	e.wantActivity("thinking", busy)
	detail := func(call, event string, data map[string]any) {
		t.Helper()
		data["toolCallId"] = call
		if err := e.s.AddEvent(e.ctx, store.LifecycleEvent{AgentID: e.agent, RunID: &run.ID, Type: event, Data: data}); err != nil {
			t.Fatal(err)
		}
	}
	e.tool(run.ID, "1", "Bash", "started")
	detail("1", "tool.command", map[string]any{"command": "npm run db:migrate"})
	busy.Kind, busy.Text = agentactivity.KindCommand, "npm run db:migrate"
	e.wantActivity("a command", busy)
	e.tool(run.ID, "1", "Bash", "succeeded")
	e.tool(run.ID, "2", "Read", "started")
	detail("2", "tool.target", map[string]any{"kind": "files", "target": "src/a.go"})
	busy.Kind, busy.Text = agentactivity.KindTool, "Read src/a.go"
	e.wantActivity("a file", busy)
	e.tool(run.ID, "2", "Read", "succeeded")
	busy.Kind, busy.Text = "", ""
	e.wantActivity("between tools", busy)

	e.tool(run.ID, "3", "Bash", "started")
	e.end(run.ID, store.RunEnd{Status: "completed", Text: "Two"})
	e.wantActivity("ended with a tool that never ended", agentactivity.Activity{State: agentactivity.StateDone, Text: "Two", RunID: &run.ID, Unseen: true})
	_ = before

	// /compact is work too, but no reply.
	mustExec(t, e.s, `UPDATE agent_sessions SET state = 'active', session_file = 'session.jsonl' WHERE agent_id = $1`, e.agent)
	compact, err := e.s.InsertConsoleCompactRun(e.ctx, e.agent, uuid.Must(uuid.NewV7()), uuid.Must(uuid.NewV7()), "")
	if err != nil {
		t.Fatal(err)
	}
	e.wantActivity("compacting", agentactivity.Activity{State: agentactivity.StateBusy, RunID: &compact.ID})
}

func (e *recEnv) permission(r store.PermissionRequest) store.PermissionRequest {
	e.t.Helper()
	r.ID, r.Runtime = uuid.Must(uuid.NewV7()), "claude-code"
	r, err := e.s.CreatePermissionRequest(e.ctx, r)
	if err != nil {
		e.t.Fatal(err)
	}
	return r
}

// question writes a question of the Agent to the person, open for an hour, asked by run.
func (e *recEnv) question(agent uuid.UUID, text string, run *uuid.UUID) uuid.UUID {
	e.t.Helper()
	id := uuid.Must(uuid.NewV7())
	mustExec(e.t, e.s, `INSERT INTO inbox_messages (id, thread_id, from_kind, from_agent_id, to_kind, text, created_at) VALUES ($1, $1, 'agent', $2, 'console', $3, $4)`, id, agent, text, time.Now())
	mustExec(e.t, e.s, `INSERT INTO inbox_questions (message_id, options, expires_at, asked_run_id) VALUES ($1, '[]', $2, $3)`, id, time.Now().Add(time.Hour), run)
	return id
}

// Something that waits for the person comes before everything else; of several, the one asked first.
func TestActivityWaitsForThePerson(t *testing.T) {
	e := newRecEnv(t)
	run := e.send(true, "")
	detail := "npm run db:migrate\n\nneeds the database"
	first := e.permission(store.PermissionRequest{AgentID: e.agent, RunID: &run.ID, Kind: "command", Title: "Run npm run db:migrate", Detail: &detail})
	waiting := agentactivity.Activity{State: agentactivity.StateWaiting, Kind: agentactivity.KindApproval, Text: "npm run db:migrate", RunID: &run.ID}
	at := e.wantActivity("an approval", waiting)
	if !at.Equal(first.CreatedAt) {
		t.Fatalf("at = %v, want when it was asked, %v", at, first.CreatedAt)
	}
	// The approval's own message in the Inbox is the same thing, not another.
	linked := e.question(e.agent, "Run npm run db:migrate?", &run.ID)
	mustExec(t, e.s, `UPDATE permission_requests SET question_message_id = $2 WHERE id = $1`, first.ID, linked)
	mustExec(t, e.s, `UPDATE inbox_messages SET created_at = 1 WHERE id = $1`, linked)
	e.wantActivity("an approval with its Inbox message", waiting)

	second := e.question(e.agent, "**Merge** now?\n\nIt is green.", nil)
	e.wantActivity("a question after it", waiting)
	mustExec(t, e.s, `UPDATE permission_requests SET state = 'approved', answered_at = now() WHERE id = $1`, first.ID)
	mustExec(t, e.s, `UPDATE inbox_questions SET state = 'closed', closed_at = now(), closed_reason = 'node_completed' WHERE message_id = $1`, linked)
	asked := agentactivity.Activity{State: agentactivity.StateWaiting, Kind: agentactivity.KindQuestion, Text: "Merge now?"}
	e.wantActivity("a question no run asked", asked)

	// Still waiting when the reply that is not waiting for it has ended.
	e.end(run.ID, store.RunEnd{Status: "completed", Text: "I asked you"})
	e.wantActivity("after the reply", asked)
	mustExec(t, e.s, `UPDATE inbox_questions SET expires_at = now() WHERE message_id = $1`, second)
	e.wantActivity("expired", agentactivity.Activity{State: agentactivity.StateDone, Text: "I asked you", RunID: &run.ID, Unseen: true})
	third := e.question(e.agent, "Again?", &run.ID)
	asked.Text, asked.RunID = "Again?", &run.ID
	e.wantActivity("asked by a run", asked)
	mustExec(t, e.s, `UPDATE inbox_messages SET to_kind = 'agent', to_agent_id = $2, when_busy = 'queue' WHERE id = $1`, third, e.agent)
	if got := e.activityOf(e.agent); got.State == agentactivity.StateWaiting {
		t.Fatalf("a question to another Agent waits for no person: %+v", got)
	}
}

// Whatever kind it is, the one asked first is shown.
func TestActivityShowsWhatWasAskedFirst(t *testing.T) {
	e := newRecEnv(t)
	run := e.send(true, "")
	question := e.question(e.agent, "Which one?", &run.ID)
	approval := e.permission(store.PermissionRequest{AgentID: e.agent, RunID: &run.ID, Kind: "command", Title: "Run make"})
	mustExec(t, e.s, `UPDATE inbox_messages SET created_at = $2 WHERE id = $1`, question, approval.CreatedAt.Add(-time.Minute))
	e.wantActivity("the question first", agentactivity.Activity{State: agentactivity.StateWaiting, Kind: agentactivity.KindQuestion, Text: "Which one?", RunID: &run.ID})
	mustExec(t, e.s, `UPDATE inbox_messages SET created_at = $2 WHERE id = $1`, question, approval.CreatedAt.Add(time.Minute))
	e.wantActivity("the approval first", agentactivity.Activity{State: agentactivity.StateWaiting, Kind: agentactivity.KindApproval, Text: "make", RunID: &run.ID})
}

// The last reply, what is seen of it and an open question are there again right after a restart.
func TestActivityAfterARestart(t *testing.T) {
	e := newRecEnv(t)
	seen := e.turn("go", "completed", "One")
	e.seen(seen.ID)
	other, err := e.s.CreateAgent(e.ctx, store.ProjectScope(e.dc.Project.ID), "B", "anthropic", "claude-x", "")
	if err != nil {
		t.Fatal(err)
	}
	e.question(other.ID, "Which one?", nil)
	e.s.Pool.Close()
	e.s = sqlitetest.NewStoreIn(t, e.s.Pool.Dir())
	want := agentactivity.Activity{State: agentactivity.StateDone, Text: "One", RunID: &seen.ID}
	e.wantActivity("seen before the restart", want)
	e.wantActivityOf(other.ID, "asked before the restart", agentactivity.Activity{State: agentactivity.StateWaiting, Kind: agentactivity.KindQuestion, Text: "Which one?"})
}

func TestActivityApprovalWords(t *testing.T) {
	e := newRecEnv(t)
	run := e.send(true, "")
	str := func(s string) *string { return &s }
	for name, c := range map[string]struct {
		request store.PermissionRequest
		want    string
	}{
		"credentials in the command":   {store.PermissionRequest{Kind: "command", Title: "Run deploy --token=abc123", Detail: str("deploy --token=abc123")}, toolcommand.Hidden},
		"credentials cut from a title": {store.PermissionRequest{Kind: "command", Title: "Run curl https://me:secret", Detail: str("curl https://me:secret@example.com")}, toolcommand.Hidden},
		"a file":                       {store.PermissionRequest{Kind: "file_change", Title: "Write src/a.go", Detail: str("+password = 1")}, "Write src/a.go"},
		"a page with credentials":      {store.PermissionRequest{Kind: "tool", Title: "Fetch https://example.com/?token=abc"}, toolcommand.HiddenQuery},
		"a tool":                       {store.PermissionRequest{Kind: "tool", Title: "Fetch https://example.com/"}, "Fetch https://example.com/"},
		"a long one":                   {store.PermissionRequest{Kind: "command", Title: "Run " + strings.Repeat("a", 190)}, strings.Repeat("a", 159) + "…"},
	} {
		c.request.AgentID, c.request.RunID = e.agent, &run.ID
		r := e.permission(c.request)
		if got := e.activityOf(e.agent); got.Text != c.want || got.Kind != agentactivity.KindApproval {
			t.Errorf("%s: %s %q, want %q", name, got.Kind, got.Text, c.want)
		}
		mustExec(t, e.s, `UPDATE permission_requests SET state = 'rejected', answered_at = now() WHERE id = $1`, r.ID)
	}
}

// A step of a task at work or waiting is the Agent's activity too, after its own conversation; how the step ended is not.
func TestActivityOfATasksStep(t *testing.T) {
	e := newRecEnv(t)
	taskID, node, agent, turn := taskConsoleRecord(t, e.s)
	number := int64(1)
	task := &agentactivity.Task{ID: taskID, Number: number, Title: "fixture", StepTitle: "work"}
	e.wantActivityOf(agent, "a queued step", agentactivity.Activity{State: agentactivity.StateNone})
	claimed, ok, err := e.s.ClaimTaskTurn(e.ctx, taskID, turn.RuntimeID)
	if err != nil || !ok {
		t.Fatal("claim", ok, err)
	}
	busy := agentactivity.Activity{State: agentactivity.StateBusy, RunID: &turn.ID, Task: task}
	e.wantActivityOf(agent, "a step at work", busy)
	if err := e.s.MarkTaskRunning(e.ctx, claimed, 1); err != nil {
		t.Fatal(err)
	}
	if err := e.s.RecordTaskObservation(e.ctx, claimed, "tool.changed", map[string]any{"toolCallId": "1", "toolName": "shell", "state": "started"}); err != nil {
		t.Fatal(err)
	}
	e.s.Work.Detail(turn.ID, agentactivity.EventCommand, map[string]any{"toolCallId": "1", "command": "make test"})
	busy.Kind, busy.Text = agentactivity.KindCommand, "make test"
	e.wantActivityOf(agent, "a step's command", busy)

	// Its own conversation comes first.
	_, own, err := e.s.InsertMessageAndRun(e.ctx, store.NewRun{AgentID: agent, RunID: uuid.Must(uuid.NewV7()), Text: "go", Start: true, InstanceID: uuid.Must(uuid.NewV7())})
	if err != nil {
		t.Fatal(err)
	}
	e.wantActivityOf(agent, "both at work", agentactivity.Activity{State: agentactivity.StateBusy, RunID: &own.ID})
	r := e.permission(store.PermissionRequest{AgentID: agent, TaskTurnID: &turn.ID, TaskID: &taskID, NodeRunID: &node, Kind: "command", Title: "Run make install"})
	e.wantActivityOf(agent, "the step waits", agentactivity.Activity{State: agentactivity.StateWaiting, Kind: agentactivity.KindApproval, Text: "make install", RunID: &turn.ID, Task: task})
	mustExec(t, e.s, `UPDATE permission_requests SET state = 'cancelled', answered_at = now() WHERE id = $1`, r.ID)

	// The step's question.
	q := e.question(agent, "Which one?", &turn.ID)
	mustExec(t, e.s, `UPDATE inbox_messages SET from_runtime_id = $2 WHERE id = $1`, q, turn.RuntimeID)
	mustExec(t, e.s, `INSERT INTO task_questions (question_message_id, task_id, runtime_id, node_run_id) VALUES ($1, $2, $3, $4)`, q, taskID, turn.RuntimeID, node)
	e.wantActivityOf(agent, "the step asks", agentactivity.Activity{State: agentactivity.StateWaiting, Kind: agentactivity.KindQuestion, Text: "Which one?", RunID: &turn.ID, Task: task})
	mustExec(t, e.s, `UPDATE inbox_questions SET state = 'closed', closed_at = now(), closed_reason = 'task_retry' WHERE message_id = $1`, q)

	e.end(own.ID, store.RunEnd{Status: "completed", Text: "My own reply"})
	if _, err := e.s.UpdateTaskTurn(e.ctx, taskID, turn.ID, "completed", "The step's reply", nil, nil); err != nil {
		t.Fatal(err)
	}
	e.wantActivityOf(agent, "both ended", agentactivity.Activity{State: agentactivity.StateDone, Text: "My own reply", RunID: &own.ID, Unseen: true})
	if kind, text := e.s.Work.Now(turn.ID); kind != "" || text != "" {
		t.Fatalf("the ended turn still has a tool: %q %q", kind, text)
	}
}

// Lists are read every few seconds: the document of a task, which can be large, is read once for a turn, also for a turn
// outside every step.
func TestActivityReadsATasksDocumentOnce(t *testing.T) {
	for name, step := range map[string]bool{"a step's turn": true, "a turn outside every step": false} {
		t.Run(name, func(t *testing.T) {
			e := newRecEnv(t)
			taskID, _, agent, turn := taskConsoleRecord(t, e.s)
			if _, ok, err := e.s.ClaimTaskTurn(e.ctx, taskID, turn.RuntimeID); err != nil || !ok {
				t.Fatal("claim", ok, err)
			}
			if !step {
				mustExec(t, e.s, `UPDATE task_turns SET node_run_id = NULL WHERE id = $1`, turn.ID)
			}
			want := agentactivity.Activity{State: agentactivity.StateBusy, RunID: &turn.ID,
				Task: &agentactivity.Task{ID: taskID, Number: 1, Title: "fixture", StepTitle: "work"}}
			e.wantActivityOf(agent, "first read", want)
			mustExec(t, e.s, `UPDATE task_records SET document = json_set(document, '$.view.task.title', 'read again') WHERE id = $1`, taskID)
			e.wantActivityOf(agent, "second read", want)
		})
	}
}

// One answer covers any number of Agents, each with its own.
func TestActivitiesOfSeveralAgents(t *testing.T) {
	e := newRecEnv(t)
	run := e.turn("go", "completed", "One")
	other, err := e.s.CreateAgent(e.ctx, store.ProjectScope(e.dc.Project.ID), "B", "anthropic", "claude-x", "")
	if err != nil {
		t.Fatal(err)
	}
	got, err := e.s.AgentActivities(e.ctx, []uuid.UUID{e.agent, other.ID})
	if err != nil || len(got) != 2 || got[e.agent].RunID == nil || *got[e.agent].RunID != run.ID || got[other.ID].State != agentactivity.StateNone {
		t.Fatalf("%+v %v", got, err)
	}
	if got, err = e.s.AgentActivities(e.ctx, nil); err != nil || len(got) != 0 {
		t.Fatalf("no Agents: %+v %v", got, err)
	}
}

// An imported conversation shows its last reply, which the person has read in the terminal.
func TestActivityOfAnImportedConversation(t *testing.T) {
	e := newRecEnv(t)
	at := time.Date(2026, 12, 1, 9, 0, 0, 0, time.UTC)
	imported := func(session string, turns ...store.ImportedTurn) store.Agent {
		t.Helper()
		a, err := e.s.CreateImportedAgent(e.ctx, store.NewImportedAgent{ID: uuid.Must(uuid.NewV7()), ProjectID: e.dc.Project.ID, Name: "Imported", Provider: "anthropic", ModelID: "claude-x",
			WorkingDirectory: "/work", From: store.ImportedFrom{CLI: "claude", SessionID: session, Path: "/s.jsonl", Capture: "copy", ImportedAt: at.Add(time.Hour)}, Turns: turns})
		if err != nil {
			t.Fatal(err)
		}
		return a
	}
	a := imported("s1", store.ImportedTurn{Prompt: "one", PromptAt: at, Reply: "First", ReplyAt: at.Add(time.Minute)},
		store.ImportedTurn{Prompt: "two", PromptAt: at.Add(2 * time.Minute), Reply: "- **Second**", ReplyAt: at.Add(3 * time.Minute)},
		store.ImportedTurn{Prompt: "three", PromptAt: at.Add(4 * time.Minute)})
	got := e.activityOf(a.ID)
	if got.State != agentactivity.StateDone || got.Text != "Second" || got.Unseen || got.RunID == nil || got.At == nil || !got.At.Equal(at.Add(3*time.Minute)) {
		t.Fatalf("%+v at %v", got, got.At)
	}
	if got := e.activityOf(imported("s2").ID); got.State != agentactivity.StateNone {
		t.Fatalf("without a reply: %+v", got)
	}
}
