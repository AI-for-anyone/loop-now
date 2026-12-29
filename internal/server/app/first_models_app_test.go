package app_test

import (
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"testing"
	"time"

	"loop-now/internal/server/apitypes"
	"loop-now/internal/server/app"
	"loop-now/internal/server/auth"
	"loop-now/internal/server/config"
	"loop-now/internal/server/taskmodel"
	"loop-now/internal/server/workflow"
	"loop-now/internal/testutil/fakecodexbin"

	"github.com/google/uuid"
)

// listsLater is a server with an Agent on Codex and one on Antigravity that was started again, while neither CLI has
// listed its models yet: they do once list is called.
type listsLater struct {
	*server
	w          *world
	realHome   string
	codex, agy string
	waits      []string // the files that keep the fake CLIs from listing
	mutate     func(c *config.Config)
}

func newListsLater(t *testing.T, options func(o *app.Options)) *listsLater {
	t.Helper()
	l := &listsLater{w: newWorld(t), realHome: t.TempDir(), mutate: func(c *config.Config) { c.CodexModelsRefresh = time.Hour }}
	agy := fakeAgy(t)
	noGrok := filepath.Join(t.TempDir(), "no-grok") // else the server finds and starts the one of the computer the test runs on
	l.w.options = func(o *app.Options) {
		o.CodexBin, o.AntigravityBin, o.GrokBin = fakecodexbin.Path(t), agy, noGrok
		o.RealHome = func() (string, error) { return l.realHome, nil }
	}
	l.waits = []string{filepath.Join(l.realHome, ".codex", ".fakecodex-models-wait"), filepath.Join(l.realHome, ".fakeacp", ".models-wait")}
	l.server = l.w.start(l.mutate)
	l.must(200, "GET", "/runtimes?refresh=true", nil)
	l.codex, _ = l.createAgent("codex Agent")
	l.must(200, "PATCH", l.codex, map[string]any{"model": map[string]string{"provider": "codex-cli", "modelId": "gpt-test"}, "thinkingLevel": "high"})
	l.agy, _ = l.createAgent("agy Agent")
	l.must(200, "PATCH", l.agy, map[string]any{"model": map[string]string{"provider": "antigravity-cli", "modelId": "fake"}, "thinkingLevel": "high"})
	l.stop()
	if options != nil {
		before := l.w.options
		l.w.options = func(o *app.Options) { before(o); options(o) }
	}
	for _, f := range l.waits {
		if err := os.MkdirAll(filepath.Dir(f), 0o700); err != nil {
			t.Fatal(err)
		}
		if err := os.WriteFile(f, nil, 0o600); err != nil {
			t.Fatal(err)
		}
	}
	l.server = l.w.start(l.mutate)
	t.Cleanup(func() {
		l.list()
		l.stop()
	})
	return l
}

func (l *listsLater) list() {
	for _, f := range l.waits {
		_ = os.Remove(f)
	}
}

func (l *listsLater) send(agent, text, whenBusy string) apitypes.Run {
	l.t.Helper()
	return decode[apitypes.SendMessageResult](l.t, l.must(202, "POST", agent+"/messages", map[string]any{"text": text, "whenBusy": whenBusy})).Run
}

// run returns a run as it is now.
func (l *listsLater) run(id uuid.UUID) apitypes.Run {
	l.t.Helper()
	r, err := l.a.Store.GetRun(context.Background(), id)
	if err != nil {
		l.t.Fatal(err)
	}
	return apitypes.FromRun(r)
}

// ended waits until a run has ended and returns it with how long that took.
func (l *listsLater) ended(id uuid.UUID) (apitypes.Run, time.Duration) {
	l.t.Helper()
	began := time.Now()
	for time.Since(began) < 14*time.Second { // less than a list is waited for
		if r := l.run(id); r.EndReason != nil || r.Status == "completed" || r.Status == "failed" || r.Status == "interrupted" {
			return r, time.Since(began)
		}
		time.Sleep(10 * time.Millisecond)
	}
	l.t.Fatalf("the run has not ended: %+v", l.run(id))
	return apitypes.Run{}, 0
}

// waiting checks that a run has begun and goes on waiting: its CLI is not started.
func (l *listsLater) waiting(agent string, id uuid.UUID) {
	l.t.Helper()
	for end := time.Now().Add(5 * time.Second); l.run(id).Status == "queued" && time.Now().Before(end); {
		time.Sleep(10 * time.Millisecond)
	}
	time.Sleep(300 * time.Millisecond)
	if r := l.run(id); r.Status != "starting" {
		l.t.Fatalf("the message waits for the list: %s", failedWith(r))
	}
	if st := decode[apitypes.AgentStatus](l.t, l.must(200, "GET", agent+"/status", nil)); !st.Busy || st.CurrentRun == nil || st.CurrentRun.ID != id {
		l.t.Fatalf("the Agent works on the message: %+v", st)
	}
}

func (l *listsLater) config(agent string) (cfg struct{ Model, Effort string }) {
	l.t.Helper()
	l.waitIdle(agent)
	r := l.replies(agent)
	last := r[len(r)-1]
	if last.Run.Status != "completed" || json.Unmarshal([]byte(last.Text), &cfg) != nil {
		l.t.Fatalf("the reply: %q %+v %v %v", last.Text, last.Run, last.Run.ErrorCode, last.Run.ErrorMessage)
	}
	return cfg
}

func failedWith(r apitypes.Run) string {
	if r.Status != "failed" || r.ErrorCode == nil || r.ErrorMessage == nil {
		return r.Status
	}
	return *r.ErrorCode + ": " + *r.ErrorMessage
}

const codexNotListed = "model_not_listed: Codex does not list gpt-test right now; try again shortly or choose another model."

// A message sent right after the start, before Codex and Antigravity have listed their models, waits for the list and is
// answered, with the settings the Agent has by then: those can be changed meanwhile, as everything else.
func TestMessageWaitsForTheFirstModelList(t *testing.T) {
	l := newListsLater(t, nil)
	// An Agent saved before Antigravity's levels were merged is moved to the model and its level by the first list.
	if _, err := l.a.Store.Pool.Exec(context.Background(), `UPDATE agents SET model_id = 'fake-low', thinking_level = NULL WHERE model_provider = 'antigravity-cli'`); err != nil {
		t.Fatal(err)
	}
	l.waiting(l.codex, l.send(l.codex, "fake:config", "queue").ID)
	l.waiting(l.agy, l.send(l.agy, "fake:config", "queue").ID)
	l.must(200, "PATCH", l.codex, map[string]any{"name": "renamed"})
	l.list()
	if got := l.config(l.codex); got.Model != "gpt-test" || got.Effort != "high" {
		t.Fatalf("Codex runs with %+v", got)
	}
	if got := l.config(l.agy); got.Model != "fake-low" {
		t.Fatalf("Antigravity runs with %+v", got)
	}
}

// The messages a restart left queued wait for the list too, and a server that ends while one waits does not fail it.
func TestQueuedMessageWaitsForTheFirstModelList(t *testing.T) {
	l := newListsLater(t, nil)
	first := l.send(l.codex, "one", "queue")
	l.waiting(l.codex, first.ID)
	second := l.send(l.codex, "fake:config", "queue")
	l.stop()
	l.server = l.w.start(l.mutate)
	if r := l.run(first.ID); r.Status != "interrupted" || r.EndReason == nil || *r.EndReason != "server_restart" {
		t.Fatalf("the message that waited when the server ended: %s", failedWith(r))
	}
	l.waiting(l.codex, second.ID)
	l.list()
	if got := l.config(l.codex); got.Model != "gpt-test" {
		t.Fatalf("Codex runs with %+v", got)
	}
}

// Stopping a reply that waits for the list ends it at once, and it does not run later.
func TestStopWhileWaitingForTheFirstModelList(t *testing.T) {
	l := newListsLater(t, nil)
	run := l.send(l.agy, "hello", "queue")
	l.waiting(l.agy, run.ID)
	l.must(200, "POST", l.agy+"/runs/"+run.ID.String()+"/stop", map[string]any{"actionId": uuid.New()})
	r, took := l.ended(run.ID)
	if r.Status != "interrupted" || r.EndReason == nil || *r.EndReason != "user_stopped" || took > time.Second {
		t.Fatalf("stopped after %s: %s", took, failedWith(r))
	}
	l.list()
	l.must(200, "GET", "/runtimes?refresh=true", nil)
	l.waitIdle(l.agy)
	if r := l.run(run.ID); r.Status != "interrupted" {
		t.Fatalf("it runs after it was stopped: %+v", r)
	}
}

// A list that does not come is not waited for forever: the message fails as it did before there was a wait, and so does
// the next one, at once. When the list comes after all, messages run.
func TestFirstModelListThatDoesNotCome(t *testing.T) {
	l := newListsLater(t, func(o *app.Options) { o.FirstReadTimeout = 2 * time.Second })
	r, took := l.ended(l.send(l.codex, "hello", "queue").ID)
	if failedWith(r) != codexNotListed || took < time.Second || took > 5*time.Second {
		t.Fatalf("after %s: %s", took, failedWith(r))
	}
	if r, took = l.ended(l.send(l.codex, "hello", "queue").ID); failedWith(r) != codexNotListed || took > time.Second {
		t.Fatalf("the next one after %s: %s", took, failedWith(r))
	}
	l.list()
	l.waitCodexModel("gpt-test")
	l.send(l.codex, "fake:config", "queue")
	if got := l.config(l.codex); got.Model != "gpt-test" {
		t.Fatalf("Codex runs with %+v", got)
	}
}

// A model Codex does not have fails with the words it always had, once the list says so, and from then on at once.
func TestModelMissingFromTheFirstList(t *testing.T) {
	l := newListsLater(t, nil)
	setCodexLevelModels(t, filepath.Join(l.realHome, ".codex"), "gpt-other")
	run := l.send(l.codex, "hello", "queue")
	l.waiting(l.codex, run.ID)
	l.list()
	if r, _ := l.ended(run.ID); failedWith(r) != codexNotListed {
		t.Fatal(failedWith(r))
	}
	if r, took := l.ended(l.send(l.codex, "hello", "queue").ID); failedWith(r) != codexNotListed || took > time.Second {
		t.Fatalf("the next one after %s: %s", took, failedWith(r))
	}
}

// A CLI that is not there any more, or signed out, says so at once.
func TestNoWaitForTheListOfAMissingCLI(t *testing.T) {
	l := newListsLater(t, func(o *app.Options) { o.CodexBin = filepath.Join(t.TempDir(), "no-codex") })
	r, took := l.ended(l.send(l.codex, "hello", "queue").ID)
	if r.ErrorCode == nil || *r.ErrorCode != "runtime_unavailable" || took > 3*time.Second {
		t.Fatalf("not installed, after %s: %s", took, failedWith(r))
	}
	if err := os.WriteFile(filepath.Join(l.realHome, ".fakeacp", ".logged-out"), nil, 0o600); err != nil {
		t.Fatal(err)
	}
	l.list()
	r, took = l.ended(l.send(l.agy, "hello", "queue").ID)
	if r.ErrorCode == nil || *r.ErrorCode != "runtime_login_required" || took > 3*time.Second {
		t.Fatalf("signed out, after %s: %s", took, failedWith(r))
	}
}

// What else needs an Agent's model before it runs waits as well, without keeping others from the database: /session, a
// picture for a message, and a task that is made for the Agent.
func TestOthersWaitForTheFirstModelList(t *testing.T) {
	l := newListsLater(t, nil)
	manager := decode[apitypes.Agent](t, l.must(200, "GET", l.codex, nil))
	dc := decode[apitypes.Context](t, l.must(200, "GET", "/context", nil))
	l.must(200, "PUT", "/projects/"+dc.Project.ID.String()+"/manager", map[string]any{"agentId": manager.ID})
	type answer struct {
		what string
		body []byte
		err  error
	}
	answers := make(chan answer, 3)
	go func() {
		status, body := l.call("POST", l.codex+"/messages", map[string]any{"text": "/session"})
		if status != 200 {
			t.Errorf("/session: %d %s", status, body)
		}
		answers <- answer{what: "session", body: body}
	}()
	picture := imageFixture(t)
	go func() {
		imageUpload(t, l.server, l.codex+"/message-images/"+uuid.NewString(), picture, 201)
		answers <- answer{what: "picture"}
	}()
	go func() {
		body, err := l.a.Tasks.Create(context.Background(), auth.Principal{Kind: auth.KindAgent, ID: manager.ID}, taskmodel.CreateInput{ActionID: uuid.New(), Title: "early task", Request: map[string]any{},
			Workflow: workflow.Definition{StartStepID: "work", Steps: []workflow.Step{{ID: "work", Title: "run", Description: " fake:sleep 1s", AgentID: manager.ID,
				InputFields: []workflow.Field{}, OutputFields: []workflow.Field{}, Inputs: map[string]workflow.Source{}}}, Edges: []workflow.Edge{}}})
		answers <- answer{what: "task", body: body, err: err}
	}()
	select {
	case a := <-answers:
		t.Fatalf("%s did not wait: %s %v", a.what, a.body, a.err)
	case <-time.After(500 * time.Millisecond):
	}
	l.must(200, "PATCH", l.agy, map[string]any{"name": "renamed"}) // the database is free
	l.list()
	for range 3 {
		a := <-answers
		switch {
		case a.err != nil:
			t.Fatalf("%s: %v", a.what, a.err)
		case a.what == "session":
			if got := decode[apitypes.ConsoleCommandResult](t, a.body); got.Session == nil || got.Session.ThinkingLevel != "high" {
				t.Fatalf("/session: %s", a.body)
			}
		case a.what == "task":
			created := decode[taskmodel.Detail](t, a.body)
			taskWait(t, l.server, created.Task.ID, func(d taskmodel.Detail) bool {
				return d.Task.Status == "running" && l.a.Executor.Process(d.Nodes[0].RuntimeID).State == "busy"
			})
			if _, err := l.a.Tasks.Cancel(context.Background(), auth.Console(), created.Task.ID, taskmodel.CancelInput{ActionID: uuid.New()}); err != nil {
				t.Fatal(err)
			}
			taskWait(t, l.server, created.Task.ID, func(d taskmodel.Detail) bool { return d.Task.Status == "cancelled" && d.Cleanup == "archived" })
		}
	}
}
