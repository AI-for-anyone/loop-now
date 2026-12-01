package commands_test

import (
	"encoding/json"
	"reflect"
	"strings"
	"testing"

	"loop-now/internal/loopctl/clitest"
)

const credentialProjectID = "0192f1a2-0000-7000-8000-0000000000aa"
const credentialAccountID = "0192f1a2-0000-7000-8000-0000000000ab"

// projectAccount is a saved project CLI account for gh; the platform keeps no model accounts.
func projectAccount() map[string]any {
	return map[string]any{"id": credentialAccountID, "projectId": credentialProjectID, "purpose": "cli", "cli": "gh", "name": "fixture label", "accountLabel": nil, "revision": 1, "currentVersionId": actionUUID, "authMethod": nil, "status": "saved",
		"template": map[string]any{"source": "builtin", "credentialFormat": "1", "fieldNames": []string{"token"}, "warnings": []any{}, "status": "available"}, "createdAt": "2026-10-15T00:00:00Z", "updatedAt": "2026-10-15T00:00:00Z", "deletedAt": nil}
}
func projectSelections() map[string]any {
	return map[string]any{"agentId": agentUUID, "projectId": credentialProjectID, "configVersion": 1, "credentialsRevision": 1, "selections": []any{
		map[string]any{"purpose": "cli", "cli": "gh", "mode": "automatic", "selectedAccountId": nil, "resolvedAccountId": credentialAccountID, "resolvedVersionId": actionUUID, "status": "resolved", "candidates": []any{projectAccount()}},
		map[string]any{"purpose": "cli", "cli": "lark-cli", "mode": "explicit", "selectedAccountId": actionUUID, "resolvedAccountId": nil, "resolvedVersionId": nil, "status": "account_deleted", "candidates": []any{}},
	}}
}
func projectCredentialSamples() map[string]clitest.Sample {
	ok := func(b any) clitest.Sample { return clitest.Sample{Status: 200, Body: b} }
	acct := projectAccount()
	return map[string]clitest.Sample{
		"GET /projects/{projectId}/credential-accounts":                        ok(map[string]any{"projectId": credentialProjectID, "credentialsRevision": 1, "accounts": []any{acct}}),
		"POST /projects/{projectId}/credential-accounts":                       {Status: 201, Body: acct},
		"GET /projects/{projectId}/credential-accounts/{accountId}":            ok(acct),
		"PATCH /projects/{projectId}/credential-accounts/{accountId}":          ok(acct),
		"DELETE /projects/{projectId}/credential-accounts/{accountId}":         ok(acct),
		"PUT /projects/{projectId}/credential-accounts/{accountId}/credential": ok(acct),
		"GET /projects/{projectId}/credential-account-impact":                  ok(map[string]any{"projectId": credentialProjectID, "credentialsRevision": 1, "accountId": nil, "agents": []any{}}),
		"GET /agents/{agentId}/credential-selections":                          ok(projectSelections()),
		"PUT /agents/{agentId}/credential-selections":                          ok(projectSelections()),
	}
}
func credentialStub(t *testing.T) (*clitest.Stub, *env) {
	s, e := stub(t)
	for op, sample := range projectCredentialSamples() {
		s.On(op, sample)
	}
	return s, e
}

func TestProjectCredentialRequests(t *testing.T) {
	const input = `{"type":"cli","fields":{"token":"synthetic-secret"}}`
	s, e := credentialStub(t)
	e.stdin = input
	e.run("project", "cli-account", "create", credentialProjectID, "--name", "fixture label", "--cli", "gh", "--from-file", "-").ok(t)
	b := lastBody(t, s)
	if len(b) != 4 || b["purpose"] != "cli" || b["cli"] != "gh" || b["name"] != "fixture label" {
		t.Fatalf("create body %v", b)
	}
	if _, ok := b["expectedRevision"]; ok {
		t.Fatal("create must not carry revision")
	}
	e.run("project", "cli-account", "replace", credentialProjectID, credentialAccountID, "--expected-revision", "7", "--from-file", writeFile(t, "cred.json", input), "--yes").ok(t)
	b = lastBody(t, s)
	if len(b) != 2 || b["expectedRevision"] != float64(7) {
		t.Fatalf("replace %v", b)
	}
	e.run("project", "cli-account", "rename", credentialProjectID, credentialAccountID, "--name", "new name", "--expected-revision", "8").ok(t)
	b = lastBody(t, s)
	if len(b) != 2 || b["name"] != "new name" {
		t.Fatalf("rename %v", b)
	}
	e.run("project", "cli-account", "delete", credentialProjectID, credentialAccountID, "--expected-revision", "9", "--yes").ok(t)
	reqs := s.Requests()
	req := reqs[len(reqs)-1]
	if req.RawQuery != "expectedRevision=9" || len(req.Body) != 0 {
		t.Fatalf("delete transport %s %s", req.RawQuery, req.Body)
	}
	e.run("project", "cli-account", "list", credentialProjectID, "--cli", "gh").ok(t)
	req = s.Requests()[len(s.Requests())-1]
	if !strings.Contains(req.RawQuery, "purpose=cli") || !strings.Contains(req.RawQuery, "cli=gh") {
		t.Fatalf("filter %s", req.RawQuery)
	}
	e.run("project", "cli-account", "impact", credentialProjectID, "--cli", "gh", "--account-id", credentialAccountID).ok(t)
	req = s.Requests()[len(s.Requests())-1]
	if !strings.Contains(req.RawQuery, "accountId="+credentialAccountID) {
		t.Fatal("impact account missing")
	}
}

func TestProjectCredentialSelectionSingleItem(t *testing.T) {
	for _, action := range []string{"set", "clear"} {
		t.Run(action, func(t *testing.T) {
			s, e := credentialStub(t)
			args := []string{"agent", "credential-selection", action, agentUUID, "--cli", "gh", "--expected-config-version", "3"}
			var account any
			if action == "set" {
				args = append(args, "--account-id", credentialAccountID)
				account = credentialAccountID
			} else {
				args = append(args, "--yes")
			}
			data := e.run(args...).ok(t)
			b := lastBody(t, s)
			if !reflect.DeepEqual(b, map[string]any{"purpose": "cli", "cli": "gh", "accountId": account, "expectedConfigVersion": float64(3)}) {
				t.Fatalf("single item %v", b)
			}
			if len(s.Requests()) != 1 {
				t.Fatal("selection must not GET revision or replace collection")
			}
			if other := data["selections"].([]any)[1].(map[string]any); other["mode"] != "explicit" || other["status"] != "account_deleted" {
				t.Fatal("mode incorrectly normalized")
			}
		})
	}
}
func TestProjectCredentialErrorDetails(t *testing.T) {
	for _, tc := range []struct {
		status  int
		code    string
		exit    int
		details any
	}{
		{412, "precondition_failed", 8, map[string]any{"resourceKind": "agent", "resourceId": agentUUID, "expectedVersion": 1, "currentVersion": 2}},
		{409, "project_credential_required", 8, map[string]any{"agentId": agentUUID, "projectId": credentialProjectID}},
		{409, "credential_account_deleted", 8, map[string]any{"projectId": credentialProjectID, "accountId": credentialAccountID}},
		{409, "credential_selection_required", 8, map[string]any{"agentId": agentUUID, "projectId": credentialProjectID, "purpose": "cli", "cli": "gh", "accountId": nil, "candidateAccountIds": []string{credentialAccountID}}},
		{422, "credential_scope_mismatch", 9, map[string]any{"agentId": agentUUID, "projectId": credentialProjectID, "purpose": "cli", "cli": "gh", "accountId": credentialAccountID, "candidateAccountIds": []string{}}},
		{403, "forbidden", 6, nil},
		{401, "unauthenticated", 5, nil},
		{404, "not_found", 7, nil},
		{422, "validation_failed", 9, nil},
	} {
		t.Run(tc.code, func(t *testing.T) {
			s, e := credentialStub(t)
			body := map[string]any{"code": tc.code, "message": "sanitized error"}
			if tc.details != nil {
				body["details"] = tc.details
			}
			s.On("PUT /agents/{agentId}/credential-selections", clitest.Sample{Status: tc.status, Body: map[string]any{"error": body}})
			r := e.run("agent", "credential-selection", "set", agentUUID, "--cli", "gh", "--account-id", credentialAccountID, "--expected-config-version", "1")
			r.fails(t, tc.code, tc.exit)
			if len(s.Requests()) != 1 {
				t.Fatal("failure must not reread or retry")
			}
			var got any
			if len(r.Env.Error.Details) > 0 {
				_ = json.Unmarshal(r.Env.Error.Details, &got)
			}
			want, _ := json.Marshal(tc.details)
			actual, _ := json.Marshal(got)
			if string(want) != string(actual) {
				t.Fatalf("details %s != %s", actual, want)
			}
		})
	}
}

func TestProjectCredentialSelectionStatesTransparent(t *testing.T) {
	for _, tc := range []struct {
		mode, status string
		count        int
	}{
		{"automatic", "not_configured", 0}, {"automatic", "resolved", 1}, {"automatic", "selection_required", 2},
		{"explicit", "account_deleted", 0}, {"explicit", "unavailable", 1}, {"explicit", "requires_login", 1},
	} {
		t.Run(tc.mode+"/"+tc.status, func(t *testing.T) {
			s, e := credentialStub(t)
			view := projectSelections()
			selection := view["selections"].([]any)[0].(map[string]any)
			selection["mode"], selection["status"] = tc.mode, tc.status
			selection["selectedAccountId"], selection["resolvedAccountId"], selection["resolvedVersionId"] = nil, nil, nil
			if tc.mode == "explicit" {
				selection["selectedAccountId"] = credentialAccountID
			}
			if tc.status == "resolved" {
				selection["resolvedAccountId"], selection["resolvedVersionId"] = credentialAccountID, actionUUID
			}
			candidates := []any{}
			for i := 0; i < tc.count; i++ {
				a := projectAccount()
				if i > 0 {
					a["id"] = actionUUID
					a["status"] = "unavailable"
				}
				candidates = append(candidates, a)
			}
			selection["candidates"] = candidates
			s.On("GET /agents/{agentId}/credential-selections", clitest.Sample{Status: 200, Body: view})
			got := e.run("agent", "credential-selection", "get", agentUUID).ok(t)
			b, _ := json.Marshal(view)
			actual, _ := json.Marshal(got)
			if string(b) != string(actual) {
				t.Fatal("CLI filtered candidates, changed null/mode, or inferred fallback")
			}
		})
	}
}
