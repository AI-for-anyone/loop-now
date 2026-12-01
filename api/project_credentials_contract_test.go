package api_test

import (
	"maps"

	"github.com/getkin/kin-openapi/openapi3"
	"github.com/google/uuid"
	"loop-now/internal/server/contracttest"
	"testing"
)

func TestProjectCredentialFormalContract(t *testing.T) {
	doc := contracttest.LoadFile(t, "openapi.yaml")
	agentDoc := contracttest.LoadFile(t, "agent-openapi.yaml")
	check := func(name string, value any) {
		t.Helper()
		if err := doc.Components.Schemas[name].Value.VisitJSON(value, openapi3.EnableJSONSchema2020()); err != nil {
			t.Fatalf("%s: %v", name, err)
		}
	}
	invalid := func(name string, value any) {
		t.Helper()
		if err := doc.Components.Schemas[name].Value.VisitJSON(value, openapi3.EnableJSONSchema2020()); err == nil {
			t.Fatalf("%s accepted invalid input", name)
		}
	}
	id, project, agent, version := uuid.NewString(), uuid.NewString(), uuid.NewString(), uuid.NewString()
	account := map[string]any{"id": id, "projectId": project, "purpose": "cli", "cli": "gh", "name": "Shared account", "accountLabel": nil, "revision": float64(1), "currentVersionId": version, "authMethod": nil, "status": "saved", "template": nil, "createdAt": "2026-10-15T12:00:00Z", "updatedAt": "2026-10-15T12:00:00Z", "deletedAt": nil}
	check("ProjectCredentialAccount", account)
	check("ProjectCredentialAccountList", map[string]any{"projectId": project, "credentialsRevision": float64(1), "accounts": []any{account}})
	check("ProjectCredentialCreate", map[string]any{"purpose": "cli", "cli": "gh", "name": "cli", "credential": map[string]any{"type": "cli", "fields": map[string]any{"token": "fixture-not-real"}}})
	// The platform keeps no model accounts: no model purpose, provider field or model key input.
	withProvider := maps.Clone(account)
	withProvider["provider"] = nil
	invalid("ProjectCredentialAccount", withProvider)
	model := maps.Clone(account)
	model["purpose"], model["cli"] = "model", nil
	invalid("ProjectCredentialAccount", model)
	invalid("ProjectCredentialCreate", map[string]any{"purpose": "model", "provider": "openai", "name": "key", "credential": map[string]any{"type": "api_key", "key": "fixture-not-real"}})
	invalid("ProjectCredentialCreate", map[string]any{"purpose": "cli", "cli": "gh", "provider": nil, "name": "cli", "credential": map[string]any{"type": "cli", "fields": map[string]any{"token": "fixture-not-real"}}})
	for _, mode := range []string{"automatic", "explicit"} {
		selection := map[string]any{"purpose": "cli", "cli": "gh", "mode": mode, "selectedAccountId": nil, "resolvedAccountId": id, "resolvedVersionId": version, "status": "resolved", "candidates": []any{account}}
		if mode == "explicit" {
			selection["selectedAccountId"] = id
		}
		check("CredentialSelections", map[string]any{"agentId": agent, "projectId": project, "configVersion": float64(2), "credentialsRevision": float64(1), "selections": []any{selection}})
	}
	for _, mode := range []string{"explicit", "legacy_cleared"} {
		bad := map[string]any{"purpose": "cli", "cli": "gh", "mode": mode, "selectedAccountId": nil, "resolvedAccountId": nil, "resolvedVersionId": nil, "status": "not_configured", "candidates": []any{account}}
		invalid("CredentialSelection", bad)
	}
	invalid("CredentialSelection", map[string]any{"purpose": "model", "provider": "openai-codex", "cli": nil, "mode": "automatic", "selectedAccountId": nil, "resolvedAccountId": nil, "resolvedVersionId": nil, "status": "not_configured", "candidates": []any{}})
	check("CredentialSelectionPut", map[string]any{"purpose": "cli", "cli": "gh", "accountId": nil, "expectedConfigVersion": float64(2)})
	invalid("CredentialSelectionPut", map[string]any{"purpose": "cli", "cli": "gh", "expectedConfigVersion": float64(2)})
	invalid("CredentialSelectionPut", map[string]any{"purpose": "model", "provider": "openai-codex", "accountId": nil, "expectedConfigVersion": float64(2)})
	for _, bad := range []map[string]any{{"type": "api_key", "key": "fixture"}, {"type": "cli", "fields": map[string]any{}}, {"type": "cli", "fields": map[string]any{"token": nil}}, {"type": "cli", "fields": map[string]any{"token": "fixture"}, "expectedRevision": float64(2)}, {"credential": map[string]any{"type": "cli", "fields": map[string]any{"token": "fixture"}}}} {
		invalid("ProjectCredentialInput", bad)
	}
	for _, removed := range []string{"ProjectModelAuthState", "ProjectModelAuthOperation"} {
		if doc.Components.Schemas[removed] != nil {
			t.Fatalf("%s is gone: the platform keeps no model logins", removed)
		}
	}
	for code, details := range map[string]any{
		"credential_selection_required": map[string]any{"agentId": agent, "projectId": project, "purpose": "cli", "cli": "gh", "accountId": nil, "candidateAccountIds": []any{id}},
		"credential_account_deleted":    map[string]any{"projectId": project, "accountId": id},
		"credential_scope_mismatch":     map[string]any{"agentId": agent, "projectId": project, "purpose": "cli", "cli": "gh", "accountId": id, "candidateAccountIds": []any{}},
		"project_credential_required":   map[string]any{"agentId": agent, "projectId": project},
		"precondition_failed":           map[string]any{"resourceKind": "account", "resourceId": id, "expectedVersion": float64(1), "currentVersion": float64(2)},
		"task_not_idle":                 map[string]any{"projectId": project, "tasks": []any{map[string]any{"id": id, "status": "running"}}},
	} {
		check("Error", map[string]any{"error": map[string]any{"code": code, "message": "Fixed safe message", "details": details}})
	}
	for _, code := range []string{"model_auth_in_progress", "model_auth_busy"} {
		invalid("Error", map[string]any{"error": map[string]any{"code": code, "message": "Fixed safe message"}})
	}
	for path, item := range doc.Paths.Map() {
		for _, op := range item.Operations() {
			switch op.OperationID {
			case "listProjectCredentialAccounts", "createProjectCredentialAccount", "getProjectCredentialAccount", "renameProjectCredentialAccount", "deleteProjectCredentialAccount", "replaceProjectCredentialAccount", "getProjectCredentialAccountImpact", "getAgentCredentialSelections", "putAgentCredentialSelection":
				if op.Extensions["x-access"] != "console-and-external" {
					t.Fatal(path, "access")
				}
				if agentDoc.Paths.Value(path) != nil {
					t.Fatal(path, "management path exposed to Agent")
				}
				for status, code := range map[string]string{"401": "unauthenticated", "403": "forbidden", "404": "not_found", "409": "project_credential_required", "412": "precondition_failed", "422": "validation_failed"} {
					r := op.Responses.Value(status)
					if r == nil {
						t.Fatal(path, status)
					}
					if err := r.Value.Content["application/json"].Schema.Value.VisitJSON(map[string]any{"error": map[string]any{"code": code, "message": "safe"}}, openapi3.EnableJSONSchema2020()); err != nil {
						t.Fatal(err)
					}
				}
			}
		}
	}
}
