package tasks

import (
	"context"
	"errors"
	"testing"

	"github.com/google/uuid"

	"loop-now/internal/server/agentconfig"
	"loop-now/internal/server/db"
	"loop-now/internal/server/modelcatalog"
	"loop-now/internal/server/modelcredential"
	"loop-now/internal/server/prompts"
	"loop-now/internal/server/store"
	"loop-now/internal/server/taskruntime"
)

// A task step frozen on a model provider that is no longer in the model catalog (one a plugin registered before
// 2026-11-28, bound to its subscription login) gets ModelUnavailableError, which asks for another model, before its
// frozen credential is resolved: the login cannot be entered again. With the provider in the catalog the credential is
// resolved as before.
func TestTaskStepOnGoneProvider(t *testing.T) {
	svc, taskID, p := fixture(t, false)
	ctx := context.Background()
	provider, model := "grok-cli", "grok-4"
	if _, err := svc.Store.UpdateAgent(ctx, p.ID, store.AgentPatch{ModelProvider: &provider, ModelID: &model}); err != nil {
		t.Fatal(err)
	}
	agent, err := svc.Store.GetAgent(ctx, p.ID)
	if err != nil {
		t.Fatal(err)
	}
	var captured taskruntime.Configuration
	err = svc.Store.Pool.InTx(ctx, func(tx *db.Tx) error {
		project := prompts.ProjectRules{ID: *agent.ProjectID}
		if err := tx.QueryRow(ctx, `SELECT prompt,prompt_version FROM projects WHERE id=$1`, project.ID).Scan(&project.Prompt, &project.Version); err != nil {
			return err
		}
		c, err := svc.Store.CaptureTaskAgent(ctx, tx, p.ID, p.RuntimeID, project)
		captured = c.Configuration
		return err
	})
	if err != nil || captured.Provider != provider {
		t.Fatalf("captured: %+v %v", captured, err)
	}
	scope, err := taskruntime.TaskScope(p.ID, taskID)
	if err != nil {
		t.Fatal(err)
	}
	binding := &modelcredential.Binding{VersionID: uuid.Must(uuid.NewV7()), AgentID: p.ID, Provider: provider}
	snap, err := taskruntime.Capture(scope, p.RuntimeID, taskruntime.CaptureInput{Configuration: captured, Credentials: taskruntime.Credentials{ModelAuth: binding, CLI: map[string]taskruntime.CredentialPayload{}}})
	if err != nil {
		t.Fatal(err)
	}
	data, err := snap.Encode()
	if err != nil {
		t.Fatal(err)
	}
	if _, err := svc.Store.Pool.Exec(ctx, `UPDATE task_instances SET snapshot=$2 WHERE id=$1`, p.RuntimeID, data); err != nil {
		t.Fatal(err)
	}
	without := modelcatalog.New("1.4.0", nil, []modelcatalog.Provider{{ID: "anthropic", AuthMethods: []string{"api_key"}}})
	_, err = (&Source{Store: svc.Store, Models: without}).ExecutionSnapshot(ctx, p.RuntimeID)
	var unavailable *agentconfig.ModelUnavailableError
	if !errors.As(err, &unavailable) || unavailable.Provider != provider || unavailable.ModelID != model {
		t.Fatalf("a gone provider should ask for another model: %v", err)
	}
	with := modelcatalog.New("1.4.0", nil, []modelcatalog.Provider{{ID: provider, AuthMethods: []string{"oauth"}, Models: []modelcatalog.Model{{ID: model, Name: "Grok 4"}}}})
	if _, err = (&Source{Store: svc.Store, Models: with}).ExecutionSnapshot(ctx, p.RuntimeID); errors.As(err, &unavailable) || !errors.Is(err, agentconfig.ErrCredentialUnavailable) {
		t.Fatalf("with the provider in the catalog the frozen credential is resolved (and here missing): %v", err)
	}
}
