package httpapi_test

import (
	"context"
	"net/http"
	"strings"
	"testing"

	"github.com/google/uuid"

	"loop-now/internal/server/apitypes"
	cm "loop-now/internal/server/credentialmodel"
)

func TestProjectCredentialHTTPCRUDSelections(t *testing.T) {
	e := newEnv(t)
	a, path := e.newAgent("Shared user")
	e.expect(200, "PUT", path+"/clis/gh", nil)
	_, token := e.identity("credential-admin")
	external := e.external(token)
	base := "/projects/" + e.dc.Project.ID.String() + "/credential-accounts"
	list := decode[cm.AccountList](t, external.expect(200, "GET", base+"?purpose=cli&cli=gh", nil))
	if len(list.Accounts) != 0 {
		t.Fatal("nonempty fixture")
	}
	state := decode[cm.Selections](t, e.expect(200, "GET", path+"/credential-selections", nil))
	if len(state.Selections) != 1 || state.Selections[0].Status != "not_configured" {
		t.Fatal("zero candidate")
	}
	create := func(name string) cm.Account {
		return decode[cm.Account](t, external.expect(201, "POST", base, map[string]any{"purpose": "cli", "cli": "gh", "name": name, "credential": map[string]any{"type": "cli", "fields": map[string]string{"token": "synthetic-project-token"}}}))
	}
	x := create("Shared X")
	state = decode[cm.Selections](t, e.expect(200, "GET", path+"/credential-selections", nil))
	if state.Selections[0].Mode != "automatic" || state.Selections[0].ResolvedAccountID == nil || *state.Selections[0].ResolvedAccountID != x.ID {
		t.Fatal("unique not automatic")
	}
	if got := agentCLICredential(t, e, path, "gh"); got == nil || got.ProjectID == nil || got.AccountID == nil || *got.AccountID != x.ID {
		t.Fatal("legacy read lost project source")
	}
	y := create("Shared Y")
	state = decode[cm.Selections](t, e.expect(200, "GET", path+"/credential-selections", nil))
	if state.Selections[0].Status != "selection_required" || len(state.Selections[0].Candidates) != 2 {
		t.Fatal("multi candidate silently picked")
	}
	state = decode[cm.Selections](t, external.expect(200, "PUT", path+"/credential-selections", map[string]any{"purpose": "cli", "cli": "gh", "accountId": x.ID, "expectedConfigVersion": state.ConfigVersion}))
	if state.Selections[0].Mode != "explicit" || *state.Selections[0].SelectedAccountID != x.ID {
		t.Fatal("explicit missing")
	}
	external.expectError(412, "precondition_failed", "PUT", path+"/credential-selections", map[string]any{"purpose": "cli", "cli": "gh", "accountId": y.ID, "expectedConfigVersion": state.ConfigVersion - 1})
	renamed := decode[cm.Account](t, external.expect(200, "PATCH", base+"/"+x.ID.String(), map[string]any{"name": "Renamed", "expectedRevision": x.Revision}))
	if renamed.ID != x.ID || renamed.CurrentVersionID == nil || *renamed.CurrentVersionID != *x.CurrentVersionID {
		t.Fatal("rename changed identity")
	}
	external.expectError(412, "precondition_failed", "DELETE", base+"/"+x.ID.String()+"?expectedRevision=1", nil)
	replacement := decode[cm.Account](t, external.expect(200, "PUT", base+"/"+x.ID.String()+"/credential", map[string]any{"expectedRevision": renamed.Revision, "credential": map[string]any{"type": "cli", "fields": map[string]string{"token": "synthetic-replacement-token"}}}))
	if *replacement.CurrentVersionID == *x.CurrentVersionID {
		t.Fatal("replacement reused version")
	}
	impact := decode[cm.Impact](t, external.expect(200, "GET", "/projects/"+e.dc.Project.ID.String()+"/credential-account-impact?purpose=cli&cli=gh&accountId="+x.ID.String(), nil))
	if len(impact.Agents) != 1 || impact.Agents[0].Mode != "explicit" || impact.Agents[0].AgentID != a.ID {
		t.Fatal("impact not current explicit")
	}
	external.expect(200, "DELETE", base+"/"+x.ID.String()+"?expectedRevision=3", nil)
	state = decode[cm.Selections](t, e.expect(200, "GET", path+"/credential-selections", nil))
	if state.Selections[0].Status != "account_deleted" || state.Selections[0].ResolvedAccountID != nil {
		t.Fatal("deleted explicit fell back")
	}
	state = decode[cm.Selections](t, external.expect(200, "PUT", path+"/credential-selections", map[string]any{"purpose": "cli", "cli": "gh", "accountId": nil, "expectedConfigVersion": state.ConfigVersion}))
	if state.Selections[0].Mode != "automatic" || *state.Selections[0].ResolvedAccountID != y.ID {
		t.Fatal("null did not restore automatic")
	}
	external.expectError(409, "project_credential_required", "PUT", path+"/clis/gh/credential", map[string]any{"fields": map[string]string{"token": "synthetic-legacy-gh"}})
	if got := agentCLICredential(t, e, path, "gh"); got == nil || got.ProjectID == nil || *got.ProjectID != e.dc.Project.ID || got.AccountID == nil || *got.AccountID != y.ID || got.Status != "set" {
		t.Fatal("old Agent CLI read lost shared safe source metadata")
	}
	// The platform keeps no model accounts: neither a model purpose nor a model key is accepted.
	external.expectError(422, "validation_failed", "POST", base, map[string]any{"purpose": "model", "provider": "anthropic", "name": "Model key", "credential": map[string]any{"type": "api_key", "key": "synthetic-model-key"}}, "X-Contract-Invalid-Request", "1")
	external.expect(422, "GET", base+"?purpose=model", nil, "X-Contract-Invalid-Request", "1")
	other := decode[cm.Account](t, external.expect(201, "POST", base, map[string]any{"purpose": "cli", "cli": "mysql", "name": "Shared db", "credential": map[string]any{"type": "cli", "fields": map[string]string{"host": "127.0.0.1", "port": "3306", "user": "synthetic-user", "password": "synthetic-db-password", "database": "synthetic-db", "sslMode": "DISABLED"}}}))
	state = decode[cm.Selections](t, e.expect(200, "GET", path+"/credential-selections", nil))
	external.expectError(422, "credential_scope_mismatch", "PUT", path+"/credential-selections", map[string]any{"purpose": "cli", "cli": "gh", "accountId": other.ID, "expectedConfigVersion": state.ConfigVersion})
	// A platform Agent keeps its own private CLI credential and is not managed through project accounts.
	platform := e.platformAgent("Private compat")
	platformPath := "/agents/" + platform.ID.String()
	e.expect(200, "PUT", platformPath+"/clis/gh", nil)
	e.expect(200, "PUT", platformPath+"/clis/gh/credential", map[string]any{"fields": map[string]string{"token": "synthetic-platform-token"}})
	external.expectError(422, "validation_failed", "GET", platformPath+"/credential-selections", nil)
	agentCaller := e.agentCaller(a.ID)
	agentCaller.client = &http.Client{}
	agentCaller.expectError(404, "not_found", "GET", base, nil)
	var versions int
	if err := e.st.Pool.QueryRow(context.Background(), `SELECT count(*) FROM project_cli_versions WHERE account_id=$1`, x.ID).Scan(&versions); err != nil || versions != 0 {
		t.Fatal("deleted account kept its versions", versions, err)
	}
	if failures := e.v.Failures(); len(failures) > 0 {
		t.Fatal(failures)
	}
}

// agentCLICredential returns the safe credential metadata the Agent read shows for one of its CLIs.
func agentCLICredential(t *testing.T, e *env, path, cli string) *apitypes.CredentialMeta {
	t.Helper()
	for _, tool := range decode[apitypes.Agent](t, e.expect(200, "GET", path, nil)).Clis {
		if tool.Name == cli {
			return tool.Credential
		}
	}
	return nil
}

func TestProjectCredentialHTTPResolutionErrors(t *testing.T) {
	e, manager, task := taskEnv(t)
	agent := task.Nodes[0].AgentID
	path := "/agents/" + agent.String()
	e.expect(200, "PUT", path+"/clis/gh", nil)
	x := e.sharedCredential(t, "gh", "A", "synthetic-A")
	e.sharedCredential(t, "gh", "B", "synthetic-B")
	manager.expectError(409, "credential_selection_required", "POST", "/tasks", map[string]any{"actionId": uuid.New(), "title": "Needs selection", "request": map[string]any{}, "workflow": task.Workflow})
	state := decode[cm.Selections](t, e.expect(200, "GET", path+"/credential-selections", nil))
	state = decode[cm.Selections](t, e.expect(200, "PUT", path+"/credential-selections", map[string]any{"purpose": "cli", "cli": "gh", "accountId": x.ID, "expectedConfigVersion": state.ConfigVersion}))
	e.expect(200, "DELETE", "/projects/"+e.dc.Project.ID.String()+"/credential-accounts/"+x.ID.String()+"?expectedRevision=1", nil)
	e.expectError(409, "credential_account_deleted", "PUT", path+"/credential-selections", map[string]any{"purpose": "cli", "cli": "gh", "accountId": x.ID, "expectedConfigVersion": state.ConfigVersion})
	manager.expectError(409, "credential_account_deleted", "POST", "/tasks", map[string]any{"actionId": uuid.New(), "title": "Explicit account deleted", "request": map[string]any{}, "workflow": task.Workflow})
	if failures := e.v.Failures(); len(failures) > 0 {
		t.Fatal(failures)
	}
}

func TestProjectCredentialHTTPInvalidPresenceNoWrites(t *testing.T) {
	e := newEnv(t)
	_, path := e.newAgent("Input bounds")
	e.expect(200, "PUT", path+"/clis/gh", nil)
	base := "/projects/" + e.dc.Project.ID.String() + "/credential-accounts"
	for _, input := range []any{
		map[string]any{"purpose": "model", "provider": "anthropic", "cli": nil, "name": "bad", "credential": map[string]any{"type": "api_key", "key": "sentinel-secret"}},
		map[string]any{"purpose": "cli", "cli": "gh", "provider": "anthropic", "name": "bad", "credential": map[string]any{"type": "cli", "fields": map[string]any{"token": "sentinel-secret"}}},
		map[string]any{"purpose": "cli", "cli": "gh", "name": "bad", "credential": map[string]any{"type": "api_key", "key": "sentinel-secret"}},
		map[string]any{"purpose": "cli", "cli": "gh", "name": "bad", "credential": map[string]any{"type": "cli", "fields": map[string]any{"token": "sentinel-secret"}, "metadata": "sentinel-secret"}},
		map[string]any{"purpose": "cli", "cli": "gh", "name": "bad", "credential": map[string]any{"type": "cli", "fields": map[string]any{"token": nil}}},
	} {
		code, body, _ := e.do("POST", base, input, "X-Contract-Invalid-Request", "1")
		if code != 422 || strings.Contains(string(body), "sentinel-secret") {
			t.Fatal("unsafe invalid input response", code)
		}
	}
	for _, input := range []any{
		map[string]any{"purpose": "cli", "cli": "gh", "expectedConfigVersion": 1},
		map[string]any{"purpose": "cli", "cli": nil, "accountId": nil, "expectedConfigVersion": 1},
		map[string]any{"purpose": "model", "provider": "anthropic", "accountId": nil, "expectedConfigVersion": 2},
	} {
		e.expect(422, "PUT", path+"/credential-selections", input, "X-Contract-Invalid-Request", "1")
	}
	list := decode[cm.AccountList](t, e.expect(200, "GET", base, nil))
	if len(list.Accounts) != 0 {
		t.Fatal("invalid input wrote accounts")
	}
	var version int64
	if err := e.st.Pool.QueryRow(context.Background(), `SELECT config_version FROM agents WHERE id=$1`, strings.TrimPrefix(path, "/agents/")).Scan(&version); err != nil || version != 2 {
		t.Fatal("invalid selection changed Agent", version, err)
	}
}

// sharedCredential creates a project account for the template CLI cli whose token field is token (gh's template).
func (e *env) sharedCredential(t *testing.T, cli, name, token string) cm.Account {
	t.Helper()
	return decode[cm.Account](t, e.expect(201, "POST", "/projects/"+e.dc.Project.ID.String()+"/credential-accounts",
		map[string]any{"purpose": "cli", "cli": cli, "name": name, "credential": map[string]any{"type": "cli", "fields": map[string]string{"token": token}}}))
}

func TestProjectCredentialHTTPSelectionScopeAndTemplate(t *testing.T) {
	e := newEnv(t)
	a, path := e.newAgent("Selection bounds")
	cli := e.sharedCredential(t, "gh", "Shared tool", "synthetic-gh")
	e.expect(200, "PUT", path+"/clis/gh", nil)
	e.expect(200, "PUT", path+"/clis/jq", nil)
	state := decode[cm.Selections](t, e.expect(200, "GET", path+"/credential-selections", nil))
	for _, item := range state.Selections {
		if item.CLI != nil && *item.CLI == "jq" {
			t.Fatal("no-template CLI offered account selection")
		}
	}
	e.expectError(422, "validation_failed", "PUT", path+"/credential-selections", map[string]any{"purpose": "cli", "cli": "jq", "accountId": cli.ID, "expectedConfigVersion": state.ConfigVersion})
	project := decode[apitypes.Project](t, e.expect(201, "POST", "/projects", map[string]any{"name": "Other project accounts"}))
	other := decode[cm.Account](t, e.expect(201, "POST", "/projects/"+project.ID.String()+"/credential-accounts", map[string]any{"purpose": "cli", "cli": "gh", "name": "Another project", "credential": map[string]any{"type": "cli", "fields": map[string]string{"token": "synthetic-other"}}}))
	e.expectError(404, "not_found", "PUT", path+"/credential-selections", map[string]any{"purpose": "cli", "cli": "gh", "accountId": other.ID, "expectedConfigVersion": state.ConfigVersion})
	after := decode[cm.Selections](t, e.expect(200, "GET", path+"/credential-selections", nil))
	if after.ConfigVersion != state.ConfigVersion {
		t.Fatal("invalid scope/template changed config")
	}
	var rows int
	if err := e.st.Pool.QueryRow(context.Background(), `SELECT count(*) FROM agent_credential_selections WHERE agent_id=$1`, a.ID).Scan(&rows); err != nil || rows != 0 {
		t.Fatal("rejected selection persisted", err)
	}
	if failures := e.v.Failures(); len(failures) > 0 {
		t.Fatal(failures)
	}
}
