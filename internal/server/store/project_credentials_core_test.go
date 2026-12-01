package store_test

import (
	"context"
	"encoding/json"
	"fmt"
	"sync"
	"sync/atomic"
	"testing"

	"github.com/google/uuid"
	"loop-now/internal/server/apperr"
	"loop-now/internal/server/clitemplate"
	cm "loop-now/internal/server/credentialmodel"
	"loop-now/internal/server/store"
)

// projectCLIWrite is a static CLI credential whose payload sets env to value.
func projectCLIWrite(t *testing.T, env, value string) store.ProjectCredentialWrite {
	t.Helper()
	plain, err := json.Marshal(clitemplate.Payload{Env: map[string]string{env: value}, Files: []clitemplate.PayloadFile{}})
	if err != nil {
		t.Fatal(err)
	}
	return store.ProjectCredentialWrite{AuthMethod: "static", TemplateSource: "builtin", Meta: store.CredentialMeta{TemplateVersion: "1", FieldNames: []string{"token"}, EnvNames: []string{env}}, Secret: plain}
}

// capturedVersion is the project CLI version the capture resolved for cli (uuid.Nil when none).
func capturedVersion(c store.ExecutionIdentity, cli string) uuid.UUID {
	for _, r := range c.CredentialRows {
		if r.CLIName == cli {
			return r.ID
		}
	}
	return uuid.Nil
}

func TestProjectCredentialCASAndPinnedIdentity(t *testing.T) {
	e := projectMigrationFixture(t)
	ctx := context.Background()
	if err := e.s.Migrate(ctx, quietLogger()); err != nil {
		t.Fatal(err)
	}
	a := e.agent(t, "user", "openai")
	b := e.agent(t, "co-user", "openai")
	for _, id := range []uuid.UUID{a, b} {
		if err := e.s.AddAgentCLI(ctx, id, "gh"); err != nil {
			t.Fatal(err)
		}
	}
	write := projectCLIWrite(t, "GH_TOKEN", "synthetic-A")
	acct, err := e.s.CreateProjectCredential(ctx, e.project, "cli", "gh", "Same label", write)
	if err != nil {
		t.Fatal(err)
	}
	original := *acct.View.CurrentVersionID
	// Valid terminal v1 history keeps the old source configuration;
	// current-impact projection must ignore it after that Agent is deleted.
	e.oldTask(t, a, 1, true, true)
	snapshot, err := e.s.CaptureExecutionIdentity(ctx, a)
	if err != nil || capturedVersion(snapshot, "gh") != original {
		t.Fatal("capture did not resolve the only gh account", err)
	}
	rename := "New label"
	named, err := e.s.MutateProjectCredential(ctx, e.project, acct.View.ID, 1, &rename, nil, false)
	if err != nil {
		t.Fatal(err)
	}
	after, err := e.s.CaptureExecutionIdentity(ctx, a)
	if err != nil || snapshot.CredentialIdentity != after.CredentialIdentity {
		t.Fatal("rename changed effective identity", err)
	}
	var versionsBefore, versionsAfter int
	if err = e.s.Pool.QueryRow(ctx, `SELECT count(*) FROM project_cli_versions`).Scan(&versionsBefore); err != nil {
		t.Fatal(err)
	}
	if _, err = e.s.MutateProjectCredential(ctx, e.project, acct.View.ID, 1, nil, &write, false); !apperr.Is(err, apperr.CodePreconditionFailed) {
		t.Fatal("stale account CAS accepted", err)
	}
	if err = e.s.Pool.QueryRow(ctx, `SELECT count(*) FROM project_cli_versions`).Scan(&versionsAfter); err != nil || versionsAfter != versionsBefore {
		t.Fatal("stale account CAS wrote a version", err)
	}
	// An account of a CLI the Agent does not use.
	if _, err = e.s.CreateProjectCredential(ctx, e.project, "cli", "gcloud", "Unrelated", projectCLIWrite(t, "CLOUDSDK_AUTH_ACCESS_TOKEN", "synthetic-unrelated")); err != nil {
		t.Fatal(err)
	}
	after, err = e.s.CaptureExecutionIdentity(ctx, a)
	if err != nil || snapshot.CredentialIdentity != after.CredentialIdentity {
		t.Fatal("unrelated account changed identity", err)
	}
	next := projectCLIWrite(t, "GH_TOKEN", "synthetic-B")
	replaced, err := e.s.MutateProjectCredential(ctx, e.project, acct.View.ID, named.View.Revision, nil, &next, false)
	if err != nil {
		t.Fatal(err)
	}
	after, err = e.s.CaptureExecutionIdentity(ctx, a)
	if err != nil || capturedVersion(after, "gh") == original || capturedVersion(after, "gh") != *replaced.View.CurrentVersionID || after.CredentialIdentity == snapshot.CredentialIdentity {
		t.Fatal("replacement identity not observed", err)
	}
	if capturedVersion(snapshot, "gh") != original {
		t.Fatal("old captured version changed")
	}
	if _, _, err = e.s.GetProjectCLIVersion(ctx, acct.View.ID, original); err != nil {
		t.Fatal("replacement dropped the earlier version", err)
	}
	// Two concurrent single-item updates with one expected version admit one commit.
	state, err := e.s.GetCredentialSelections(ctx, a)
	if err != nil {
		t.Fatal(err)
	}
	gh := "gh"
	var win, stale atomic.Int32
	var wg sync.WaitGroup
	start := make(chan struct{})
	for range 2 {
		wg.Add(1)
		go func() {
			defer wg.Done()
			<-start
			_, err := e.s.PutCredentialSelection(ctx, a, cm.SelectionPut{Purpose: "cli", CLI: &gh, AccountID: &replaced.View.ID, ExpectedConfigVersion: state.ConfigVersion})
			if err == nil {
				win.Add(1)
			} else if apperr.Is(err, apperr.CodePreconditionFailed) {
				stale.Add(1)
			} else {
				t.Errorf("unexpected concurrent choice: %v", err)
			}
		}()
	}
	close(start)
	wg.Wait()
	if win.Load() != 1 || stale.Load() != 1 {
		t.Fatal("CAS did not serialize choice")
	}
	// Deleting one consumer Agent keeps the shared account's versions for the live consumer.
	if err = e.s.SoftDeleteAgent(ctx, a); err != nil {
		t.Fatal(err)
	}
	if shared, err := e.s.CaptureExecutionIdentity(ctx, b); err != nil || capturedVersion(shared, "gh") != *replaced.View.CurrentVersionID {
		t.Fatal("source Agent delete changed the live consumer's account", err)
	}
	if _, _, err = e.s.GetProjectCLIVersion(ctx, acct.View.ID, original); err != nil {
		t.Fatal("shared history GC", err)
	}
	// Deleting the account wipes every version no unfinished task uses; an
	// earlier non-task capture no longer resolves.
	if _, err = e.s.MutateProjectCredential(ctx, e.project, acct.View.ID, replaced.View.Revision, nil, nil, true); err != nil {
		t.Fatal(err)
	}
	for _, v := range []uuid.UUID{original, *replaced.View.CurrentVersionID} {
		if _, _, err = e.s.GetProjectCLIVersion(ctx, acct.View.ID, v); err == nil {
			t.Fatal("deleted account's unused version kept its secret")
		}
	}
	if gone, err := e.s.CaptureExecutionIdentity(ctx, b); err != nil || capturedVersion(gone, "gh") != uuid.Nil {
		t.Fatal("deleted account still resolves for the live consumer", err)
	}
	impact, err := e.s.ProjectCredentialImpact(ctx, e.project, "cli", "gh", &acct.View.ID)
	if err != nil || len(impact.Agents) != 0 {
		t.Fatal("historical task or deleted Agent counted as current consumer", err)
	}
}

func TestProjectCredentialSelectionRejectsWithoutMutation(t *testing.T) {
	e := projectMigrationFixture(t)
	ctx := context.Background()
	if err := e.s.Migrate(ctx, quietLogger()); err != nil {
		t.Fatal(err)
	}
	a := e.agent(t, "selector", "openai")
	if err := e.s.AddAgentCLI(ctx, a, "gh"); err != nil {
		t.Fatal(err)
	}
	before, err := e.s.GetAgent(ctx, a)
	if err != nil {
		t.Fatal(err)
	}
	w := projectCLIWrite(t, "GH_TOKEN", "fixture")
	one, err := e.s.CreateProjectCredential(ctx, e.project, "cli", "gh", "Duplicate name", w)
	if err != nil {
		t.Fatal(err)
	}
	two, err := e.s.CreateProjectCredential(ctx, e.project, "cli", "gh", "Duplicate name", w)
	if err != nil {
		t.Fatal(err)
	}
	other, err := e.s.CreateProjectCredential(ctx, e.project, "cli", "gcloud", "Other CLI", projectCLIWrite(t, "CLOUDSDK_AUTH_ACCESS_TOKEN", "fixture"))
	if err != nil {
		t.Fatal(err)
	}
	// An account without a current version is unavailable, but still a candidate.
	mustExec(t, e.s, `UPDATE project_credential_accounts SET current_cli_version_id=NULL WHERE id=$1`, two.View.ID)
	state, err := e.s.GetCredentialSelections(ctx, a)
	if err != nil || len(state.Selections) != 1 || len(state.Selections[0].Candidates) != 2 || state.Selections[0].Status != "selection_required" {
		t.Fatal("unavailable candidate removed from cardinality", err)
	}
	if state.Selections[0].Candidates[1].Status != "unavailable" {
		t.Fatal("fixture candidate should be unavailable", state.Selections[0].Candidates[1].Status)
	}
	gcloud, gh := "gcloud", "gh"
	if _, err = e.s.PutCredentialSelection(ctx, a, cm.SelectionPut{Purpose: "cli", CLI: &gcloud, AccountID: &other.View.ID, ExpectedConfigVersion: before.ConfigVersion}); !apperr.Is(err, apperr.CodeValidationFailed) {
		t.Fatal("permission bypass", err)
	}
	if _, err = e.s.PutCredentialSelection(ctx, a, cm.SelectionPut{Purpose: "cli", CLI: &gh, AccountID: &other.View.ID, ExpectedConfigVersion: before.ConfigVersion}); !apperr.Is(err, apperr.CodeCredentialScopeMismatch) {
		t.Fatal("CLI mismatch", err)
	}
	if _, err = e.s.PutCredentialSelection(ctx, a, cm.SelectionPut{Purpose: "model", CLI: &gh, AccountID: &one.View.ID, ExpectedConfigVersion: before.ConfigVersion}); !apperr.Is(err, apperr.CodeValidationFailed) {
		t.Fatal("a selection for another purpose than cli accepted", err)
	}
	agent, err := e.s.GetAgent(ctx, a)
	if err != nil || agent.ConfigVersion != before.ConfigVersion {
		t.Fatal("rejected choice changed config", err)
	}
	snapshot, err := e.s.CaptureExecutionIdentity(ctx, a)
	if !apperr.Is(err, apperr.CodeCredentialSelectionRequired) || len(snapshot.CredentialRows) != 0 {
		t.Fatal("ambiguous capture used fallback", err)
	}
	var choices int
	if err = e.s.Pool.QueryRow(ctx, `SELECT count(*) FROM agent_credential_selections WHERE agent_id=$1`, a).Scan(&choices); err != nil || choices != 0 {
		t.Fatal("rejected choice wrote", err)
	}
	t.Log(fmt.Sprintf("candidates=%d rejectedChoiceRows=%d", len(state.Selections[0].Candidates), choices))
}
