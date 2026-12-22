package httpapi_test

import (
	"context"
	"fmt"
	"slices"
	"testing"
	"time"

	"loop-now/internal/server/acpcli"
	"loop-now/internal/server/claudecli"
	"loop-now/internal/server/runtimes"
	"loop-now/internal/testutil/fakeclaudebin"
	"loop-now/internal/testutil/fakepibin"
)

// GET /runtimes is console only: each runtime's status is returned per the contract, Pi probed like the other CLIs
// (found, version, login from its model list) and not found when it is not on the login shell's PATH; refresh must be
// a boolean.
func TestListRuntimes(t *testing.T) {
	e := newEnv(t)
	home := t.TempDir()
	piEnv := func(_ context.Context, foundIn string) []string {
		return []string{"HOME=" + home, "PATH=/usr/bin:/bin:" + foundIn}
	}
	pi := fakepibin.Path(t)
	e.api.Runtimes = &runtimes.Checker{PiBin: pi, PiEnv: piEnv, PiLogin: func() string { return acpcli.LoggedIn },
		ClaudeBin: fakeclaudebin.Path(t), RealHome: func() (string, error) { return home, nil },
		HelperEnv: func(_ context.Context, home string) []string {
			return claudecli.Env(claudecli.EnvOptions{Home: home, User: "tester", Path: []string{"/usr/bin", "/bin"}})
		}}
	got := decode[struct {
		Runtimes []runtimes.Status `json:"runtimes"`
	}](t, e.expect(200, "GET", "/runtimes?refresh=true", nil))
	if len(got.Runtimes) != 5 || got.Runtimes[0].ID != "pi" || !got.Runtimes[0].Available || *got.Runtimes[0].Version != "1.5.1" || *got.Runtimes[0].BinaryPath != pi ||
		got.Runtimes[0].Login == nil || got.Runtimes[0].Login.State != "logged_in" ||
		got.Runtimes[1].ID != "claude-code" || !got.Runtimes[1].Available || got.Runtimes[1].Login.State != "logged_in" ||
		got.Runtimes[2].ID != "codex" || got.Runtimes[2].Available || *got.Runtimes[2].UnavailableReason != "not_found" ||
		got.Runtimes[3].ID != "grok" || got.Runtimes[3].Available || *got.Runtimes[3].UnavailableReason != "not_found" ||
		got.Runtimes[4].ID != "antigravity" || got.Runtimes[4].Available || *got.Runtimes[4].UnavailableReason != "not_found" {
		t.Fatalf("runtimes: %+v", got)
	}
	e.expect(422, "GET", "/runtimes?refresh=maybe", nil, "X-Contract-Invalid-Request", "1")
	e.api.Runtimes = &runtimes.Checker{UserPath: func(context.Context) []string { return []string{t.TempDir()} }, PiEnv: piEnv}
	got = decode[struct {
		Runtimes []runtimes.Status `json:"runtimes"`
	}](t, e.expect(200, "GET", "/runtimes?refresh=true", nil))
	if p := got.Runtimes[0]; p.ID != "pi" || p.Available || p.UnavailableReason == nil || *p.UnavailableReason != "not_found" || p.Login != nil {
		t.Fatalf("pi not on the login shell's PATH: %+v", p)
	}
}

// GET /runtime-definitions is console only and returns the registry per the contract, the default runtime first,
// without checking anything on this computer (no Checker is set).
func TestListRuntimeDefinitions(t *testing.T) {
	e := newEnv(t)
	got := decode[struct {
		Runtimes []struct {
			ID           string         `json:"id"`
			Name         string         `json:"name"`
			Providers    []string       `json:"providers"`
			IsDefault    bool           `json:"isDefault"`
			Capabilities map[string]any `json:"capabilities"`
			MinVersion   *string        `json:"minVersion"`
		} `json:"runtimes"`
	}](t, e.expect(200, "GET", "/runtime-definitions", nil))
	if len(got.Runtimes) != 5 || got.Runtimes[0].ID != "pi" ||
		got.Runtimes[3].ID != "grok" || got.Runtimes[3].Name != "Grok" || len(got.Runtimes[3].Providers) != 1 || got.Runtimes[3].Providers[0] != "grok-cli" ||
		got.Runtimes[4].ID != "antigravity" || got.Runtimes[4].Name != "Antigravity" || len(got.Runtimes[4].Providers) != 1 || got.Runtimes[4].Providers[0] != "antigravity-cli" || !got.Runtimes[0].IsDefault || len(got.Runtimes[0].Providers) != 0 ||
		got.Runtimes[2].ID != "codex" || got.Runtimes[2].Name != "Codex" || len(got.Runtimes[2].Providers) != 1 || got.Runtimes[2].Providers[0] != "codex-cli" ||
		got.Runtimes[1].ID != "claude-code" || got.Runtimes[1].Name != "Claude Code" || got.Runtimes[1].IsDefault ||
		len(got.Runtimes[1].Providers) != 1 || got.Runtimes[1].Providers[0] != "claude-code" {
		t.Fatalf("runtime definitions: %+v", got)
	}
	if caps := got.Runtimes[1].Capabilities; caps["realHome"] != true || caps["stopEndsBackgroundTasks"] != false ||
		caps["workingDirectory"] != true || caps["localConfig"] != true || caps["permissionAsksByOwnRules"] != false || caps["chrome"] != true || len(caps) != 8 {
		t.Fatalf("claude-code capabilities: %v", caps)
	}
	// Every runtime can use the person's Chrome through Loop Now's browser tools.
	for _, rt := range got.Runtimes {
		if rt.Capabilities["chrome"] != true {
			t.Fatalf("%s can use Chrome: %v", rt.ID, rt.Capabilities)
		}
	}
	if caps := got.Runtimes[3].Capabilities; caps["stopEndsBackgroundTasks"] != true {
		t.Fatalf("stopping a Grok reply ends its process and its background tasks: %v", caps)
	}
	if caps := got.Runtimes[4].Capabilities; caps["permissionAsksByOwnRules"] != true {
		t.Fatalf("Antigravity asks by its own permission rules: %v", caps)
	}
	// Every runtime uses its own CLI's login: no capability says where the accounts are or that a runtime is bundled.
	for _, rt := range got.Runtimes {
		if _, ok := rt.Capabilities["accounts"]; ok {
			t.Fatalf("%s: accounts is gone: %v", rt.ID, rt.Capabilities)
		}
		if _, ok := rt.Capabilities["bundled"]; ok {
			t.Fatalf("%s: bundled is gone: %v", rt.ID, rt.Capabilities)
		}
	}
	if caps := got.Runtimes[0].Capabilities; caps["workingDirectory"] != true || caps["localConfig"] != true ||
		fmt.Sprint(caps["permissionModes"]) != "[supervised accept_edits auto full]" || caps["permissionAsksByOwnRules"] != false {
		t.Fatalf("Pi works in a folder the person picks in every permission mode, asking about each action the mode does not allow, and can load the person's own Pi configuration: %v", caps)
	}
	if got.Runtimes[0].MinVersion == nil || *got.Runtimes[0].MinVersion != "1.5.1" {
		t.Fatalf("Pi needs at least 1.5.1: %v", got.Runtimes[0].MinVersion)
	}
}

// Checking the runtimes again (refresh=true) also reads the local CLIs' model lists again, so a CLI installed or
// logged in after startup shows its models without waiting; a plain read does not.
func TestRuntimesRefreshReadsModelsAgain(t *testing.T) {
	e := newEnv(t)
	calls := 0
	e.api.RefreshLocalModels = func(context.Context) { calls++ }
	var nudged []string
	e.api.ModelListRead = func(provider string) { nudged = append(nudged, provider) }
	e.expect(200, "GET", "/runtimes", nil)
	if calls != 0 {
		t.Fatalf("a plain read must not wait for the models: %d", calls)
	}
	if len(nudged) != 1 || nudged[0] != "" {
		t.Fatalf("a plain read lets old model lists and login conclusions be read again in the background: %v", nudged)
	}
	e.expect(200, "GET", "/runtimes?refresh=true", nil)
	if calls != 1 {
		t.Fatalf("refresh=true reads the models again: %d", calls)
	}
}

// GET /runtime-quotas is console only: per the contract it lists the CLIs that can tell their plan, in the registry's
// order, and does not wait for them; refresh must be a boolean.
func TestListRuntimeQuotas(t *testing.T) {
	e := newEnv(t)
	type list struct {
		Quotas []runtimes.Quota `json:"quotas"`
	}
	if got := decode[list](t, e.expect(200, "GET", "/runtime-quotas", nil)); len(got.Quotas) != 0 {
		t.Fatalf("without a reader: %+v", got)
	}
	e.api.RuntimeQuotas = &runtimes.Quotas{TempDir: t.TempDir(), Checker: &runtimes.Checker{UserPath: func(context.Context) []string { return []string{t.TempDir()} }}}
	t.Cleanup(func() { e.api.RuntimeQuotas.Close(context.Background()) })
	e.expect(422, "GET", "/runtime-quotas?refresh=maybe", nil, "X-Contract-Invalid-Request", "1")
	got := decode[list](t, e.expect(200, "GET", "/runtime-quotas?refresh=true", nil))
	var ids []string
	for _, q := range got.Quotas {
		ids = append(ids, q.Runtime)
	}
	if fmt.Sprint(ids) != "[claude-code codex grok antigravity]" {
		t.Fatalf("listed: %v", ids)
	}
	for deadline := time.Now().Add(10 * time.Second); slices.ContainsFunc(got.Quotas, func(q runtimes.Quota) bool { return q.Reading }); time.Sleep(10 * time.Millisecond) {
		if time.Now().After(deadline) {
			t.Fatalf("still reading: %+v", got)
		}
		got = decode[list](t, e.expect(200, "GET", "/runtime-quotas", nil))
	}
	for _, q := range got.Quotas {
		if q.Reason == nil || *q.Reason != "not_found" {
			t.Fatalf("%s is not installed: %+v", q.Runtime, q)
		}
	}
}
