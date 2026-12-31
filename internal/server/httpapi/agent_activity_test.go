package httpapi_test

import (
	"context"
	"net/url"
	"reflect"
	"slices"
	"testing"
	"time"

	"github.com/google/uuid"

	"loop-now/internal/server/apitypes"
	"loop-now/internal/server/store"
	"loop-now/internal/server/taskmodel"
	"loop-now/internal/server/tasks"
)

// listed is the Agent in its list, read with hdr.
func (e *env) listed(agent uuid.UUID, hdr ...string) apitypes.AgentListItem {
	e.t.Helper()
	for _, a := range decode[apitypes.AgentList](e.t, e.expect(200, "GET", e.agents(), nil, hdr...)).Agents {
		if a.ID == agent {
			return a
		}
	}
	e.t.Fatalf("Agent %s is not in the list", agent)
	return apitypes.AgentListItem{}
}

func (e *env) listedActivity(agent uuid.UUID, hdr ...string) apitypes.AgentActivity {
	e.t.Helper()
	return e.listed(agent, hdr...).Activity
}

// stepTurn is a turn at work of the task's node.
func (e *env) stepTurn(d taskmodel.Detail, node taskmodel.NodeRun) uuid.UUID {
	e.t.Helper()
	id := uuid.New()
	if _, err := e.st.Pool.Exec(context.Background(), `INSERT INTO task_turns(id,task_id,runtime_id,node_run_id,user_message_id,assistant_message_id,status,origin,text,started_at,queue_seq)
		VALUES($1,$2,$3,$4,$5,$6,'running','task_node','',clock_timestamp(),(SELECT coalesce(max(queue_seq),0)+1 FROM task_turns))`,
		id, d.Task.ID, node.RuntimeID, node.ID, uuid.New(), uuid.New()); err != nil {
		e.t.Fatal(err)
	}
	return id
}

func text(s *string) string {
	if s == nil {
		return "<null>"
	}
	return *s
}

// The list says what the Agent does and did last, wherever it is read: while it works, how the reply ended, and
// whether the person has seen it.
func TestAgentActivityInTheLists(t *testing.T) {
	e := newEnv(t)
	agent, a := e.newAgent("worker")
	e.expect(202, "POST", a+"/messages", map[string]any{"text": "block here"})
	deadline := time.Now().Add(5 * time.Second)
	for e.listedActivity(agent.ID).Text == nil && time.Now().Before(deadline) {
		time.Sleep(10 * time.Millisecond)
	}
	run := e.lastRun(agent.ID)
	busy := e.listedActivity(agent.ID)
	if busy.State != apitypes.ActivityBusy || text(busy.Kind) != apitypes.ActivityTool || text(busy.Text) != "bash" || busy.RunID == nil || *busy.RunID != run || busy.At == nil || busy.Unseen {
		t.Fatalf("working: %+v", busy)
	}
	e.expect(204, "POST", a+"/seen", map[string]any{"runId": run})
	e.expect(200, "POST", a+"/runs/"+run.String()+"/stop", map[string]any{"actionId": uuid.New()})
	e.waitAgentIdle(a)
	done := e.listedActivity(agent.ID)
	if done.State != apitypes.ActivityDone || done.Kind != nil || text(done.Text) != "Hello" || *done.RunID != run || !done.Unseen {
		t.Fatalf("stopped after it was seen at work: %+v", done)
	}
	e.expect(204, "POST", a+"/seen", map[string]any{"runId": run})
	if e.listedActivity(agent.ID).Unseen {
		t.Fatal("seen, but the list says it is not")
	}

	// Of a reply with tools the line is what it said after them.
	e.expect(202, "POST", a+"/messages", map[string]any{"text": "look, then go on"})
	e.waitAgentIdle(a)
	if last := e.listedActivity(agent.ID); last.State != apitypes.ActivityDone || text(last.Text) != "It works. Two files changed." {
		t.Fatalf("a reply with tools: %q %+v", text(last.Text), last)
	}

	e.expect(202, "POST", a+"/messages", map[string]any{"text": "fail please"})
	e.waitAgentIdle(a)
	failed := e.listedActivity(agent.ID)
	if failed.State != apitypes.ActivityFailed || text(failed.Text) != "source app: clone failed" || !failed.Unseen {
		t.Fatalf("failed: %+v", failed)
	}
	addr := agent.Address
	found := decode[apitypes.AgentList](t, e.expect(200, "GET", "/agents?address="+url.QueryEscape(*addr), nil))
	if len(found.Agents) != 1 || text(found.Agents[0].Activity.Text) != text(failed.Text) {
		t.Fatalf("found by address: %+v", found.Agents)
	}
	order := decode[apitypes.AgentList](t, e.expect(200, "PUT", e.agents()+"/order", map[string]any{"agentIds": []uuid.UUID{agent.ID}}))
	if len(order.Agents) != 1 || text(order.Agents[0].Activity.Text) != text(failed.Text) {
		t.Fatalf("the answer of the order: %+v", order.Agents)
	}
}

// lastRun is the Agent's run that was queued last.
func (e *env) lastRun(agent uuid.UUID) uuid.UUID {
	e.t.Helper()
	var id uuid.UUID
	if err := e.st.Pool.QueryRow(context.Background(), `SELECT id FROM runs WHERE agent_id = $1 ORDER BY queue_seq DESC LIMIT 1`, agent).Scan(&id); err != nil {
		e.t.Fatal(err)
	}
	return id
}

// A question names the run that asked it; asked outside every run, it names none. A question of a task's step waits in the
// task: the conversation stays as it is.
func TestAgentActivityOfAQuestion(t *testing.T) {
	e, manager, d := taskEnv(t)
	ctx := context.Background()
	e.api.Tasks.Source = &tasks.Source{CloseQuestion: store.CloseInboxQuestion, ViewQuestion: e.api.Inbox.ViewQuestion}
	node := d.Nodes[0]
	ask := func(from caller, body map[string]any) uuid.UUID {
		t.Helper()
		body["to"], body["options"] = "@console", []string{"Yes", "No"}
		return decode[apitypes.InboxMessage](t, from.expect(201, "POST", "/inbox/messages", body)).ID
	}
	answer := func(q uuid.UUID) {
		t.Helper()
		e.expect(201, "POST", "/inbox/messages/"+q.String()+"/reply", map[string]any{"text": "Yes"})
		e.waitAgentIdle("/agents/" + node.AgentID.String())
	}
	check := func(when, words string, run *uuid.UUID) {
		t.Helper()
		got := e.listedActivity(node.AgentID)
		if got.State != apitypes.ActivityWaiting || text(got.Kind) != apitypes.ActivityQuestion || text(got.Text) != words || got.At == nil {
			t.Fatalf("%s: %+v", when, got)
		}
		if (got.RunID == nil) != (run == nil) || run != nil && *got.RunID != *run {
			t.Fatalf("%s: run %v, want %v", when, got.RunID, run)
		}
	}
	q := ask(manager, map[string]any{"text": "Between runs?"})
	check("outside a run", "Between runs?", nil)
	answer(q)

	_, run, err := e.st.InsertMessageAndRun(ctx, store.NewRun{AgentID: node.AgentID, RunID: uuid.Must(uuid.NewV7()), Text: "Hello", Start: true, InstanceID: uuid.Must(uuid.NewV7())})
	if err != nil {
		t.Fatal(err)
	}
	q = ask(manager, map[string]any{"text": "## Merge now?"})
	check("in a run", "Merge now?", &run.ID)
	if _, _, _, err := e.st.FinishRun(ctx, run.ID, store.RunEnd{Status: "completed", Text: "Asked"}); err != nil {
		t.Fatal(err)
	}
	check("after the run", "Merge now?", &run.ID)
	answer(q)

	before := e.listed(node.AgentID)
	e.stepTurn(d, node)
	ask(e.agentCaller(node.RuntimeID), map[string]any{"text": "Continue?", "nodeRunId": node.ID})
	got := e.listed(node.AgentID)
	if !reflect.DeepEqual(got.Activity, before.Activity) || got.Busy {
		t.Fatalf("a step asks: %+v, want the conversation as before, %+v", got.Activity, before.Activity)
	}
	if want := []apitypes.AgentTaskStep{{TaskID: d.Task.ID, Number: d.Task.Number, Title: "General task", StepTitle: "Handle", Waiting: true}}; !slices.Equal(got.TaskSteps, want) {
		t.Fatalf("a step asks: %+v, want %+v", got.TaskSteps, want)
	}
}

// An approval and the Inbox message about it are one thing that waits.
func TestAgentActivityOfAnApproval(t *testing.T) {
	p := newPermissionEnv(t)
	r, answered := p.ask(context.Background(), "Run make deploy")
	p.question(r.ID)
	got := p.listedActivity(p.agent.ID)
	if got.State != apitypes.ActivityWaiting || text(got.Kind) != apitypes.ActivityApproval || text(got.Text) != "make deploy" || *got.RunID != p.run {
		t.Fatalf("%+v", got)
	}
	p.expect(200, "POST", "/permission-requests/"+r.ID.String()+"/answer", map[string]any{"decision": "approve"})
	wait(t, answered)
	if got := p.listedActivity(p.agent.ID); got.State != apitypes.ActivityBusy {
		t.Fatalf("after the answer: %+v", got)
	}
}

// A plugin reads what its scopes allow: without runs.read no words of a run, without tasks.read no steps.
func TestAgentActivityForPlugins(t *testing.T) {
	e, _, d := taskEnv(t)
	node := d.Nodes[0]
	e.stepTurn(d, node)
	quiet, a := e.newAgent("quiet")
	e.expect(202, "POST", a+"/messages", map[string]any{"text": "Hello"})
	e.waitAgentIdle(a)
	busy, b := e.newAgent("busy")
	e.expect(202, "POST", b+"/messages", map[string]any{"text": "block here"})
	deadline := time.Now().Add(5 * time.Second)
	for e.listedActivity(busy.ID).Text == nil && time.Now().Before(deadline) {
		time.Sleep(10 * time.Millisecond)
	}

	for id, c := range map[string]struct {
		scopes      []string
		words, task bool
	}{
		"agents": {[]string{"agents.read"}, false, false},
		"runs":   {[]string{"agents.read", "runs.read"}, true, false},
		"tasks":  {[]string{"agents.read", "tasks.read"}, false, true},
		"all":    {[]string{"agents.read", "runs.read", "tasks.read"}, true, true},
	} {
		e.installPlugin(writePluginDir(t, id, c.scopes...))
		e.expect(200, "PUT", "/projects/"+e.dc.Project.ID.String()+"/plugins/"+id, map[string]any{"enabled": true, "values": map[string]any{}, "expectedRevision": 0})
		bearer := []string{"Authorization", "Bearer " + e.pluginTokenFor(id)}
		inTask, works, done := e.listed(node.AgentID, bearer...), e.listedActivity(busy.ID, bearer...), e.listedActivity(quiet.ID, bearer...)
		if inTask.Activity.State != apitypes.ActivityNone || (len(inTask.TaskSteps) == 1) != c.task {
			t.Errorf("%s, a step at work: %+v, steps %+v", id, inTask.Activity, inTask.TaskSteps)
		}
		if works.State != apitypes.ActivityBusy || (works.Text != nil) != c.words || (works.Kind != nil) != c.words {
			t.Errorf("%s, a reply at work: %+v (text %s)", id, works, text(works.Text))
		}
		if done.State != apitypes.ActivityDone || (done.Text != nil) != c.words {
			t.Errorf("%s, a reply: %+v (text %s)", id, done, text(done.Text))
		}
	}
	e.expect(200, "POST", b+"/runs/"+e.lastRun(busy.ID).String()+"/stop", map[string]any{"actionId": uuid.New()})
	e.waitAgentIdle(b)
}

// An Agent that has never replied has no activity, in its project's list and in the platform's (every answer is also
// checked against the contract).
func TestAgentActivityOfANewAgent(t *testing.T) {
	e := newEnv(t)
	model := map[string]string{"provider": "anthropic", "modelId": "claude-x"}
	for _, path := range []string{"/projects/" + e.dc.Project.ID.String() + "/agents", "/platform/agents"} {
		e.expect(201, "POST", path, map[string]any{"name": "new", "model": model})
		list := decode[apitypes.AgentList](t, e.expect(200, "GET", path, nil))
		if len(list.Agents) != 1 || list.Agents[0].Activity != (apitypes.AgentActivity{State: apitypes.ActivityNone}) || len(list.Agents[0].TaskSteps) != 0 {
			t.Fatalf("%s: %+v", path, list.Agents)
		}
	}
}

// markAgentSeen takes a reply of the Agent's own conversation, any number of times, and is for the console only.
func TestMarkAgentSeen(t *testing.T) {
	e := newEnv(t)
	model := map[string]string{"provider": "anthropic", "modelId": "claude-x"}
	agents := "/projects/" + e.dc.Project.ID.String() + "/agents"
	mine := decode[apitypes.Agent](t, e.expect(201, "POST", agents, map[string]any{"name": "mine", "model": model}))
	other := decode[apitypes.Agent](t, e.expect(201, "POST", agents, map[string]any{"name": "other", "model": model}))
	reply := func(agent uuid.UUID) uuid.UUID {
		t.Helper()
		_, run, err := e.st.InsertMessageAndRun(context.Background(), store.NewRun{AgentID: agent, RunID: uuid.Must(uuid.NewV7()), Text: "Hello", Start: true, InstanceID: uuid.Must(uuid.NewV7())})
		if err != nil {
			t.Fatal(err)
		}
		return run.ID
	}
	run, foreign := reply(mine.ID), reply(other.ID)
	path := "/agents/" + mine.ID.String() + "/seen"
	for range 2 {
		e.expect(204, "POST", path, map[string]any{"runId": run})
	}
	e.expectError(404, "not_found", "POST", path, map[string]any{"runId": foreign})
	e.expectError(404, "not_found", "POST", path, map[string]any{"runId": uuid.Must(uuid.NewV7())})
	e.expectError(404, "not_found", "POST", "/agents/"+uuid.Must(uuid.NewV7()).String()+"/seen", map[string]any{"runId": run})
	if missing := decode[apitypes.ErrorBody](t, e.expect(422, "POST", path, map[string]any{}, "X-Contract-Invalid-Request", "1")); len(missing.Error.Fields) != 1 || missing.Error.Fields[0].Field != "runId" {
		t.Fatalf("a missing run points at runId: %+v", missing)
	}
	_, tok := e.identity("seen-bot")
	e.external(tok).expectError(403, "forbidden", "POST", path, map[string]any{"runId": run})
}
