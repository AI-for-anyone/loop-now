package agentconfig_test

import (
	"context"
	"errors"
	"strings"
	"testing"

	"loop-now/internal/server/agentconfig"
	cm "loop-now/internal/server/credentialmodel"
	"loop-now/internal/server/modelauth"
	"loop-now/internal/server/store"
)

func TestProjectCredentialExecutionFailureAndTemplateSource(t *testing.T) {
	e := newEnv(t)
	ctx := context.Background()
	a := e.agent(t)
	coordinator := modelauth.NewCoordinator(e.st, nil, modelauth.CoordinatorOptions{}, nil)
	auth := modelauth.NewService(e.st, nil, coordinator, e.svc.Models, modelauth.ServiceOptions{}, nil)
	defer auth.Close(ctx)
	project := modelauth.NewProjectService(auth, e.svc.Templates, 4096)
	e.svc.ModelAuth = auth
	provider := "anthropic"
	first, err := project.Create(ctx, *a.ProjectID, cm.Create{Purpose: "model", Provider: &provider, Name: "A", Credential: cm.CredentialInput{Type: "api_key", Key: "synthetic-A"}})
	if err != nil {
		t.Fatal(err)
	}
	second, err := project.Create(ctx, *a.ProjectID, cm.Create{Purpose: "model", Provider: &provider, Name: "B", Credential: cm.CredentialInput{Type: "api_key", Key: "synthetic-B"}})
	if err != nil {
		t.Fatal(err)
	}
	if _, err = e.svc.ExecutionSnapshot(ctx, a.ID); !errors.Is(err, agentconfig.ErrCredentialUnavailable) {
		t.Fatal("ambiguous account escaped as internal failure", err)
	}
	if _, err = project.Delete(ctx, *a.ProjectID, second.ID, second.Revision); err != nil {
		t.Fatal(err)
	}
	if _, err = e.svc.ExecutionSnapshot(ctx, a.ID); err != nil {
		t.Fatal("unique account not restored", err)
	}
	cli := "gh"
	if _, err = e.svc.AddCLI(ctx, a.ID, cli); err != nil {
		t.Fatal(err)
	}
	account, err := project.Create(ctx, *a.ProjectID, cm.Create{Purpose: "cli", CLI: &cli, Name: "gh", Credential: cm.CredentialInput{Type: "cli", Fields: map[string]string{"token": "synthetic-gh"}}})
	if err != nil {
		t.Fatal(err)
	}
	snap, err := e.svc.ExecutionSnapshot(ctx, a.ID)
	if err != nil || snap.CLIPayloads[cli].Env["GH_TOKEN"] != "synthetic-gh" {
		t.Fatal("shared CLI not injected", err)
	}
	if _, err = e.st.Pool.Exec(ctx, `UPDATE project_cli_versions SET template_source='plugin:foreign' WHERE id=$1`, *account.CurrentVersionID); err != nil {
		t.Fatal(err)
	}
	if _, err = e.svc.ExecutionSnapshot(ctx, a.ID); !errors.Is(err, agentconfig.ErrCredentialUnavailable) {
		t.Fatal("foreign CLI source injected", err)
	}
	if _, err = e.st.Pool.Exec(ctx, `UPDATE project_cli_versions SET template_source='builtin' WHERE id=$1`, *account.CurrentVersionID); err != nil {
		t.Fatal(err)
	}
	if _, err = e.st.Pool.Exec(ctx, `UPDATE model_auth_versions SET refresh_state='unavailable' WHERE id=$1`, *first.CurrentVersionID); err != nil {
		t.Fatal(err)
	}
	if _, err = e.svc.ExecutionSnapshot(ctx, a.ID); !errors.Is(err, agentconfig.ErrCredentialUnavailable) {
		t.Fatal("unavailable grant escaped as internal failure", err)
	}
}

// An Agent whose model provider is no longer in the model catalog (one a plugin registered before 2026-11-28) gets
// ModelUnavailableError, which asks for another model, also when its explicitly picked project account was deleted
// with that provider: entering the credentials again cannot help. The same deleted pick on a provider that is still
// in the catalog keeps the credential error.
func TestGoneProviderWithDeletedExplicitAccount(t *testing.T) {
	e := newEnv(t)
	ctx := context.Background()
	for _, c := range []struct {
		provider string
		gone     bool
	}{{"grok-cli", true}, {"anthropic", false}} {
		a := e.agent(t)
		model := "claude-x"
		if c.gone {
			model = "grok-4"
		}
		if _, err := e.st.UpdateAgent(ctx, a.ID, store.AgentPatch{ModelProvider: &c.provider, ModelID: &model}); err != nil {
			t.Fatal(err)
		}
		account, err := e.st.CreateProjectCredential(ctx, *a.ProjectID, "model", c.provider, "subscription "+c.provider, store.ProjectCredentialWrite{AuthMethod: "oauth", Secret: []byte(`{"type":"plugin_state","plugin":"pi-grok-cli"}`)})
		if err != nil {
			t.Fatal(err)
		}
		state, err := e.st.GetCredentialSelections(ctx, a.ID)
		if err != nil {
			t.Fatal(err)
		}
		if _, err := e.st.PutCredentialSelection(ctx, a.ID, cm.SelectionPut{Purpose: "model", Provider: &c.provider, AccountID: &account.View.ID, ExpectedConfigVersion: state.ConfigVersion}); err != nil {
			t.Fatal(err)
		}
		if _, err := e.st.MutateProjectCredential(ctx, *a.ProjectID, account.View.ID, account.View.Revision, nil, nil, true); err != nil {
			t.Fatal(err)
		}
		_, err = e.svc.ExecutionSnapshot(ctx, a.ID)
		var unavailable *agentconfig.ModelUnavailableError
		if c.gone && (!errors.As(err, &unavailable) || unavailable.Provider != "grok-cli" || unavailable.ModelID != "grok-4" || !strings.Contains(err.Error(), "Choose another model")) {
			t.Fatalf("a gone provider should ask for another model: %v", err)
		}
		if !c.gone && !errors.Is(err, agentconfig.ErrCredentialUnavailable) {
			t.Fatalf("a deleted account on a provider still in the catalog stays a credential error: %v", err)
		}
	}
}
