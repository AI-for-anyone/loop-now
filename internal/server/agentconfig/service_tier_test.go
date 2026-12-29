package agentconfig_test

import (
	"bytes"
	"context"
	"encoding/json"
	"testing"

	"loop-now/internal/server/agentconfig"
	"loop-now/internal/server/auth"
	"loop-now/internal/server/modelcatalog"
	"loop-now/internal/server/taskmodel"
	"loop-now/internal/server/taskruntime"
	"loop-now/internal/server/tasks"
	"loop-now/internal/server/workflow"

	"github.com/google/uuid"
)

func TestServiceTierNormalNextRoundAndTaskFrozenCapture(t *testing.T) {
	e := newEnv(t)
	ctx := context.Background()
	e.svc.Models = modelcatalog.New([]modelcatalog.Provider{{ID: "openai-codex", Models: []modelcatalog.Model{{ID: "claude-x", Reasoning: true, ThinkingLevels: []string{"low", "medium", "high"}, DefaultThinkingLevel: "medium"}}}})
	high := "priority"
	a, err := e.svc.CreateAgent(ctx, e.scope, "speed", "openai-codex", "claude-x", "", nil, &high)
	if err != nil {
		t.Fatal(err)
	}
	project := *a.ProjectID
	before, err := e.svc.ExecutionSnapshot(ctx, a.ID)
	if err != nil || before.ServiceTier == nil || *before.ServiceTier != "priority" {
		t.Fatal("normal capture", err)
	}
	if _, err = e.st.SetProjectManager(ctx, project, a.ID); err != nil {
		t.Fatal(err)
	}
	svc := tasks.New(e.st, e.svc, nil, tasks.Options{MaxSteps: 10, MaxEdges: 10, MaxVisits: 10, MaxRequest: 1 << 20}, e.svc.Logger)
	raw, err := svc.Create(ctx, auth.Principal{Kind: auth.KindAgent, ID: a.ID}, taskmodel.CreateInput{ActionID: uuid.New(), Title: "thinking frozen", Request: map[string]any{}, Workflow: workflow.Definition{StartStepID: "work", Steps: []workflow.Step{{ID: "work", Title: "work", AgentID: a.ID, InputFields: []workflow.Field{}, OutputFields: []workflow.Field{}, Inputs: map[string]workflow.Source{}}}, Edges: []workflow.Edge{}}})
	if err != nil {
		t.Fatal(err)
	}
	var detail taskmodel.Detail
	if err = json.Unmarshal(raw, &detail); err != nil {
		t.Fatal(err)
	}
	instances, err := e.st.TaskInstances(ctx, detail.Task.ID)
	if err != nil || len(instances) != 1 {
		t.Fatal("task capture", err)
	}
	inst := instances[0]
	original := bytes.Clone(inst.Snapshot)
	snap, err := taskruntime.Decode(original)
	if err != nil || snap.Configuration().ServiceTier == nil || *snap.Configuration().ServiceTier != "priority" {
		t.Fatal("task did not freeze actual level", err)
	}
	if _, err = e.svc.UpdateAgent(ctx, a.ID, agentconfig.AgentPatch{ServiceTierSet: true, ServiceTier: nil}); err != nil {
		t.Fatal(err)
	}
	next, err := e.svc.ExecutionSnapshot(ctx, a.ID)
	if err != nil || next.ServiceTier == nil || *next.ServiceTier != "default" || *before.ServiceTier != "priority" {
		t.Fatal("normal next round/default reset", err)
	}
	after, err := e.st.TaskInstance(ctx, inst.ID)
	if err != nil || !bytes.Equal(after.Snapshot, original) {
		t.Fatal("rewrote old task snapshot", err)
	}
	// The ordinary task Source consumes the captured concrete level, never
	// the Agent's current choice. This TEST instance has no real session/provider.
	if _, err = e.st.Pool.Exec(ctx, `UPDATE task_instances SET prepared=true WHERE id=$1`, inst.ID); err != nil {
		t.Fatal(err)
	}
	source := &tasks.Source{Store: e.st}
	frozen, err := source.ExecutionSnapshot(ctx, inst.ID)
	if err != nil || frozen.ServiceTier == nil || *frozen.ServiceTier != "priority" {
		t.Fatal("task Source read current level", err)
	}
	// A later task under null/default freezes the resolved model default,
	// rather than leaving a nil that could resume the Agent's old high level.
	raw, err = svc.Create(ctx, auth.Principal{Kind: auth.KindAgent, ID: a.ID}, taskmodel.CreateInput{ActionID: uuid.New(), Title: "default frozen", Request: map[string]any{}, Workflow: detail.Workflow})
	if err != nil {
		t.Fatal(err)
	}
	var later taskmodel.Detail
	if err = json.Unmarshal(raw, &later); err != nil {
		t.Fatal(err)
	}
	newInstances, err := e.st.TaskInstances(ctx, later.Task.ID)
	if err != nil || len(newInstances) != 1 {
		t.Fatal("default task", err)
	}
	resolved, err := taskruntime.Decode(newInstances[0].Snapshot)
	if err != nil || resolved.Configuration().ServiceTier == nil || *resolved.Configuration().ServiceTier != "default" {
		t.Fatal("default task did not freeze concrete medium", err)
	}
}

// On the Codex CLI nothing chosen stays nil, in a regular round and in a task's snapshot (the CLI's own settings decide
// then); a chosen speed is kept, and a task keeps the one it started with when the Agent's changes.
func TestServiceTierCodexCLI(t *testing.T) {
	e := newEnv(t)
	ctx := context.Background()
	e.svc.Models = modelcatalog.New([]modelcatalog.Provider{modelcatalog.CodexProvider([]modelcatalog.CodexModel{{ID: "sol", Efforts: []string{"low"},
		ServiceTiers: []modelcatalog.ServiceTier{{ID: "priority"}}, DefaultServiceTier: "priority"}})})
	a, err := e.svc.CreateAgent(ctx, e.scope, "codex", "codex-cli", "sol", "")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := e.st.SetProjectManager(ctx, *a.ProjectID, a.ID); err != nil {
		t.Fatal(err)
	}
	tasksSvc := tasks.New(e.st, e.svc, nil, tasks.Options{MaxSteps: 10, MaxEdges: 10, MaxVisits: 10, MaxRequest: 1 << 20}, e.svc.Logger)
	// frozen starts a task and returns what reads the speed its step runs at.
	frozen := func() func() *string {
		t.Helper()
		raw, err := tasksSvc.Create(ctx, auth.Principal{Kind: auth.KindAgent, ID: a.ID}, taskmodel.CreateInput{ActionID: uuid.New(), Title: "t", Request: map[string]any{},
			Workflow: workflow.Definition{StartStepID: "work", Steps: []workflow.Step{{ID: "work", Title: "work", AgentID: a.ID, InputFields: []workflow.Field{}, OutputFields: []workflow.Field{}, Inputs: map[string]workflow.Source{}}}, Edges: []workflow.Edge{}}})
		if err != nil {
			t.Fatal(err)
		}
		var detail taskmodel.Detail
		if err := json.Unmarshal(raw, &detail); err != nil {
			t.Fatal(err)
		}
		instances, err := e.st.TaskInstances(ctx, detail.Task.ID)
		if err != nil || len(instances) != 1 {
			t.Fatal(instances, err)
		}
		if _, err := e.st.Pool.Exec(ctx, `UPDATE task_instances SET prepared=true WHERE id=$1`, instances[0].ID); err != nil {
			t.Fatal(err)
		}
		return func() *string {
			t.Helper()
			snap, err := (&tasks.Source{Store: e.st}).ExecutionSnapshot(ctx, instances[0].ID)
			if err != nil {
				t.Fatal(err)
			}
			return snap.ServiceTier
		}
	}
	regular := func() *string {
		t.Helper()
		snap, err := e.svc.ExecutionSnapshot(ctx, a.ID)
		if err != nil {
			t.Fatal(err)
		}
		return snap.ServiceTier
	}
	choose := func(tier *string) {
		t.Helper()
		if _, err := e.svc.UpdateAgent(ctx, a.ID, agentconfig.AgentPatch{ServiceTierSet: true, ServiceTier: tier}); err != nil {
			t.Fatal(err)
		}
	}
	unchosen := frozen()
	if got := regular(); got != nil {
		t.Fatalf("nothing chosen: %s", *got)
	}
	choose(new("default"))
	standard := frozen()
	choose(new("priority"))
	if got := regular(); got == nil || *got != "priority" {
		t.Fatalf("the next round: %v", got)
	}
	if got := standard(); got == nil || *got != "default" {
		t.Fatalf("a task keeps the speed it started with: %v", got)
	}
	if got := unchosen(); got != nil {
		t.Fatalf("a task started with nothing chosen: %s", *got)
	}
}
