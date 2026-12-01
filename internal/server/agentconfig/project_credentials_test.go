package agentconfig_test

import (
	"context"
	"errors"
	"testing"

	"loop-now/internal/server/agentconfig"
	cm "loop-now/internal/server/credentialmodel"
	"loop-now/internal/server/projectaccounts"
)

func TestProjectCredentialExecutionFailureAndTemplateSource(t *testing.T) {
	e := newEnv(t)
	ctx := context.Background()
	a := e.agent(t)
	project := projectaccounts.New(e.st, e.svc.Templates, 4096, nil)
	e.svc.Accounts = project
	cli := "gh"
	if _, err := e.svc.AddCLI(ctx, a.ID, cli); err != nil {
		t.Fatal(err)
	}
	account, err := project.Create(ctx, *a.ProjectID, cm.Create{Purpose: "cli", CLI: &cli, Name: "gh", Credential: cm.CredentialInput{Type: "cli", Fields: map[string]string{"token": "synthetic-gh"}}})
	if err != nil {
		t.Fatal(err)
	}
	second, err := project.Create(ctx, *a.ProjectID, cm.Create{Purpose: "cli", CLI: &cli, Name: "gh 2", Credential: cm.CredentialInput{Type: "cli", Fields: map[string]string{"token": "synthetic-gh-2"}}})
	if err != nil {
		t.Fatal(err)
	}
	if _, err = e.svc.ExecutionSnapshot(ctx, a.ID); !errors.Is(err, agentconfig.ErrCredentialUnavailable) {
		t.Fatal("ambiguous account escaped as internal failure", err)
	}
	if _, err = project.Delete(ctx, *a.ProjectID, second.ID, second.Revision); err != nil {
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
}
