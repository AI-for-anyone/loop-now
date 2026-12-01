package e2e_test

import (
	"context"
	"encoding/json"
	"encoding/pem"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"sync/atomic"
	"testing"

	"github.com/google/uuid"
)

// This matrix starts only a dedicated TEST App/schema/Redis prefix and TLS ports.
// It never sends a model turn or starts a real OAuth helper. Shared project accounts
// are CLI accounts only (the platform keeps no model accounts); gh stands for all.
func TestProjectCredentialCLIWithApp(t *testing.T) {
	w := newWorld(t, true)
	s := w.start(nil)
	defer s.stop()
	t.Logf("isolated resources: dataDir=%s consoleAddr=%s tlsAddr=%s", w.cfg.DataDir, w.addr, w.extAddr)
	_, _, token := s.issueToken("", "project-credential-cli", nil)
	ext := newLoopctl(t, map[string]string{"LOOPCTL_URL": s.ext, "LOOPCTL_TOKEN": token, "LOOPCTL_CA_FILE": w.caFile})
	project := s.defaultProject()
	provider, model := piModel(t, ext)
	agent := ext.run("agent", "create", "--project", project, "--name", "Shared credential CLI check", "--provider", provider, "--model", model).ok(t)["id"].(string)
	selection := func() map[string]any { return ext.run("agent", "credential-selection", "get", agent).ok(t) }
	version := func() string { return fmt.Sprintf("%.0f", selection()["configVersion"]) }
	ghSelection := func() map[string]any {
		for _, v := range selection()["selections"].([]any) {
			item := v.(map[string]any)
			if item["purpose"] == "cli" && item["cli"] == "gh" {
				return item
			}
		}
		t.Fatal("gh selection missing")
		return nil
	}
	create := func(token string) map[string]any {
		b, _ := json.Marshal(map[string]any{"type": "cli", "fields": map[string]any{"token": token}})
		ext.stdin = string(b)
		r := ext.run("project", "cli-account", "create", project, "--cli", "gh", "--name", "Same display label", "--from-file", "-")
		data := r.ok(t)
		if r.Meta.RequestID == "" || strings.Contains(r.Stdout, token) {
			t.Fatal("missing real request ID or exposed token")
		}
		return data
	}
	cliVersionExists := func(id string) bool {
		var exists bool
		if err := s.a.Store.Pool.QueryRow(context.Background(), `SELECT EXISTS(SELECT 1 FROM project_cli_versions WHERE id=$1)`, uuid.MustParse(id)).Scan(&exists); err != nil {
			t.Fatal(err)
		}
		return exists
	}
	// Shared account rules: stable IDs with repeated labels, 0/1/2 candidates, CAS, history, tombstone, no fallback.
	ext.run("agent", "cli", "add", agent, "gh").ok(t)
	if v := ghSelection(); v["mode"] != "automatic" || v["status"] != "not_configured" {
		t.Fatal("new Agent must be automatic without account")
	}
	first := create("synthetic-project-gh-A")
	account := first["id"].(string)
	oldVersion := first["currentVersionId"].(string)
	if v := ghSelection(); v["resolvedAccountId"] != account || v["mode"] != "automatic" {
		t.Fatal("unique account not resolved")
	}
	second := create("synthetic-project-gh-B")
	other := second["id"].(string)
	if other == account {
		t.Fatal("duplicate labels merged account identities")
	}
	if v := ghSelection(); v["status"] != "selection_required" || len(v["candidates"].([]any)) != 2 {
		t.Fatal("second account did not require selection")
	}
	explicitVersion := version()
	ext.run("agent", "credential-selection", "set", agent, "--cli", "gh", "--account-id", account, "--expected-config-version", explicitVersion).ok(t)
	conflict := ext.run("agent", "credential-selection", "set", agent, "--cli", "gh", "--account-id", other, "--expected-config-version", explicitVersion)
	conflict.fails(t, "precondition_failed", 8)
	if v := ghSelection(); v["selectedAccountId"] != account || v["mode"] != "explicit" {
		t.Fatal("CAS failure changed selection")
	}
	ext.stdin = `{"type":"cli","fields":{"token":"synthetic-project-gh-C"}}`
	replaced := ext.run("project", "cli-account", "replace", project, account, "--expected-revision", "1", "--from-file", "-", "--yes").ok(t)
	if replaced["currentVersionId"] == oldVersion || replaced["revision"] == first["revision"] {
		t.Fatal("replacement did not make a new version")
	}
	ext.run("project", "cli-account", "rename", project, account, "--name", "stale name", "--expected-revision", "1").fails(t, "precondition_failed", 8)
	if !cliVersionExists(oldVersion) {
		t.Fatal("replacement removed historical version")
	}
	ext.run("project", "cli-account", "rename", project, account, "--name", "New label", "--expected-revision", fmt.Sprintf("%.0f", replaced["revision"])).ok(t)
	renamed := ext.run("project", "cli-account", "get", project, account).ok(t)
	ext.run("project", "cli-account", "delete", project, account, "--expected-revision", fmt.Sprintf("%.0f", renamed["revision"]), "--yes").ok(t)
	if v := ghSelection(); v["status"] != "account_deleted" || v["selectedAccountId"] != account || v["resolvedAccountId"] != nil {
		t.Fatal("deleted explicit selection fell back")
	}
	// Deleting an account cleans up the versions no running task is using (the cleanup rule since migration 030).
	for _, v := range []string{oldVersion, replaced["currentVersionId"].(string)} {
		if cliVersionExists(v) {
			t.Fatal("account deletion kept a CLI version no running task uses")
		}
	}
	tombstone := ext.run("project", "cli-account", "get", project, account).ok(t)
	if tombstone["status"] != "deleted" {
		t.Fatal("missing safe tombstone")
	}
	ext.run("agent", "credential-selection", "clear", agent, "--cli", "gh", "--expected-config-version", version(), "--yes").ok(t)
	if v := ghSelection(); v["mode"] != "automatic" || v["resolvedAccountId"] != other {
		t.Fatal("clear did not restore unique automatic")
	}
	impact := ext.run("project", "cli-account", "impact", project, "--cli", "gh", "--account-id", other).ok(t)
	if users := impact["agents"].([]any); len(users) != 1 || users[0].(map[string]any)["agentId"] != agent || users[0].(map[string]any)["mode"] != "automatic" {
		t.Fatal("impact did not reflect current automatic user")
	}
	ext.run("agent", "cli", "remove", agent, "gh", "--yes").ok(t)
	// CLI account lifecycle is independent of permission assignment.
	client := credentialTLSClient(t, w)
	ext.stdin = `{"type":"cli","fields":{"token":"synthetic-project-gh"}}`
	cliAccount := ext.run("project", "cli-account", "create", project, "--cli", "gh", "--name", "gh fixture", "--from-file", "-").ok(t)["id"].(string)
	ext.run("agent", "credential-selection", "set", agent, "--cli", "gh", "--account-id", cliAccount, "--expected-config-version", version()).fails(t, "validation_failed", 9)
	ext.run("agent", "cli", "add", agent, "gh").ok(t)
	ext.run("agent", "credential-selection", "set", agent, "--cli", "gh", "--account-id", cliAccount, "--expected-config-version", version()).ok(t)
	ext.run("agent", "cli", "remove", agent, "gh", "--yes").ok(t)
	if acct := ext.run("project", "cli-account", "get", project, cliAccount).ok(t); acct["status"] == "deleted" {
		t.Fatal("permission removal deleted shared account")
	}
	cliImpact := ext.run("project", "cli-account", "impact", project, "--cli", "gh", "--account-id", cliAccount).ok(t)
	if len(cliImpact["agents"].([]any)) != 0 {
		t.Fatal("CLI impact included agent without permission")
	}
	cliBefore := ext.run("project", "cli-account", "get", project, cliAccount).ok(t)
	ext.stdin = `{"type":"cli","fields":{"token":"synthetic-project-gh-replacement"}}`
	cliReplaced := ext.run("project", "cli-account", "replace", project, cliAccount, "--expected-revision", fmt.Sprintf("%.0f", cliBefore["revision"]), "--from-file", "-", "--yes").ok(t)
	if cliReplaced["currentVersionId"] == cliBefore["currentVersionId"] {
		t.Fatal("CLI replacement reused version")
	}
	ext.run("project", "cli-account", "rename", project, cliAccount, "--name", "gh renamed", "--expected-revision", fmt.Sprintf("%.0f", cliBefore["revision"])).fails(t, "precondition_failed", 8)
	cliRenamed := ext.run("project", "cli-account", "rename", project, cliAccount, "--name", "gh renamed", "--expected-revision", fmt.Sprintf("%.0f", cliReplaced["revision"])).ok(t)
	if cliRenamed["name"] != "gh renamed" || cliRenamed["currentVersionId"] != cliReplaced["currentVersionId"] {
		t.Fatal("CLI rename changed credential version")
	}
	deleted := ext.run("project", "cli-account", "delete", project, cliAccount, "--expected-revision", fmt.Sprintf("%.0f", cliRenamed["revision"]), "--yes").ok(t)
	for _, v := range []string{cliBefore["currentVersionId"].(string), cliReplaced["currentVersionId"].(string)} {
		if cliVersionExists(v) {
			t.Fatal("account deletion kept a CLI version no running task uses")
		}
	}
	if deleted["status"] != "deleted" || deleted["deletedAt"] == nil {
		t.Fatal("CLI delete missing tombstone")
	}
	ext.run("project", "cli-account", "delete", project, cliAccount, "--expected-revision", fmt.Sprintf("%.0f", cliRenamed["revision"]), "--yes").fails(t, "precondition_failed", 8)
	if got := ext.run("project", "cli-account", "get", project, cliAccount).ok(t); got["status"] != "deleted" {
		t.Fatal("CLI tombstone unreadable")
	}
	live := ext.run("project", "cli-account", "list", project, "--cli", "gh").ok(t)["accounts"].([]any)
	if len(live) != 1 || live[0].(map[string]any)["id"] != other {
		t.Fatal("CLI list lost purpose/CLI/deleted filtering")
	}
	// A manually issued TEST Agent token proves identity/routing, not autonomous Pi execution.
	internal := testTaskClient(t, s, agent)
	denied := internal.run("project", "cli-account", "list", project)
	denied.fails(t, "command_not_allowed", 2)
	if denied.Meta.RequestID != "" {
		t.Fatal("Agent configuration command reached network")
	}
	credentialAppRequest(t, client, s.ext+"/api/v1/projects/"+project+"/credential-accounts", internal.vars["LOOPCTL_AGENT_TOKEN"], "GET", "", 401)
	t.Log("actual dedicated TLS App: stable IDs/repeated labels, 0/1/2 candidates, CAS, replacement/history, deleted explicit no fallback, null automatic, exact impact, CLI complete CRUD/CAS and permission removal preserves shared account, filtering; no model/OAuth calls")
}

// The proxy forwards exactly one actual App write, consumes its success, then
// drops only the CLI response. No fixture invents the committed account.
func TestProjectCredentialUnknownWriteWithApp(t *testing.T) {
	w := newWorld(t, true)
	s := w.start(nil)
	defer s.stop()
	_, _, token := s.issueToken("", "project-credential-unknown", nil)
	project := s.defaultProject()
	direct := newLoopctl(t, map[string]string{"LOOPCTL_URL": s.ext, "LOOPCTL_TOKEN": token, "LOOPCTL_CA_FILE": w.caFile})
	backend := credentialTLSClient(t, w)
	var forwards atomic.Int32
	accountID := make(chan string, 1)
	proxy := httptest.NewTLSServer(http.HandlerFunc(func(out http.ResponseWriter, in *http.Request) {
		forwards.Add(1)
		body, err := io.ReadAll(in.Body)
		if err != nil {
			t.Error("proxy request read failed")
			return
		}
		request, err := http.NewRequestWithContext(in.Context(), in.Method, s.ext+in.URL.RequestURI(), strings.NewReader(string(body)))
		if err != nil {
			t.Error("proxy request failed")
			return
		}
		request.Header = in.Header.Clone()
		response, err := backend.Do(request)
		if err != nil {
			t.Error("actual App request failed")
			return
		}
		defer response.Body.Close()
		data, err := io.ReadAll(response.Body)
		if err != nil || response.StatusCode != 201 {
			t.Error("actual App did not commit account")
			return
		}
		var account map[string]any
		if json.Unmarshal(data, &account) != nil {
			t.Error("actual App response invalid")
			return
		}
		id, ok := account["id"].(string)
		if !ok {
			t.Error("actual App did not return stable ID")
			return
		}
		accountID <- id
		connection, _, err := out.(http.Hijacker).Hijack()
		if err != nil {
			t.Error("proxy drop failed")
			return
		}
		_ = connection.Close()
	}))
	defer proxy.Close()
	ca := filepath.Join(t.TempDir(), "proxy-ca.pem")
	if err := os.WriteFile(ca, pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: proxy.Certificate().Raw}), 0600); err != nil {
		t.Fatal(err)
	}
	external := newLoopctl(t, map[string]string{"LOOPCTL_URL": proxy.URL, "LOOPCTL_TOKEN": token, "LOOPCTL_CA_FILE": ca, "LOOPCTL_RETRY_MAX": "3"})
	external.stdin = `{"type":"cli","fields":{"token":"synthetic-response-loss-key"}}`
	result := external.run("project", "cli-account", "create", project, "--cli", "gh", "--name", "nonunique label", "--from-file", "-")
	result.fails(t, "connection_failed", 4)
	if !strings.Contains(result.Stdout, "The write result is unknown") || forwards.Load() != 1 {
		t.Fatal("response loss was retried or claimed known")
	}
	if strings.Contains(result.Stdout, "synthetic-response-loss-key") {
		t.Fatal("unknown outcome leaked secret")
	}
	select {
	case id := <-accountID:
		if got := direct.run("project", "cli-account", "get", project, id).ok(t); got["id"] != id {
			t.Fatal("committed account not readable")
		}
	default:
		t.Fatal("no actual committed account ID")
	}
	if len(direct.run("project", "cli-account", "list", project, "--cli", "gh").ok(t)["accounts"].([]any)) != 1 {
		t.Fatal("unknown response created duplicate account")
	}
	t.Logf("actual TLS App response loss: committed once, CLI unknown/exit4, no replay; dataDir=%s", w.cfg.DataDir)
}
