package app

import (
	"context"
	"io"
	"log/slog"
	"os"
	"path/filepath"
	"slices"
	"testing"

	"github.com/google/uuid"

	cm "loop-now/internal/server/credentialmodel"
	"loop-now/internal/server/modelauth"
	"loop-now/internal/server/store"
	"loop-now/internal/testutil/sqlitetest"
)

// pluginState is the credential an earlier version stored for a plugin provider's subscription login: no secret, only
// the plugin.
const pluginState = `{"type":"plugin_state","plugin":"pi-grok-cli"}`

// Plugins no longer register model providers (2026-11-28), so at startup the subscription logins they left behind are
// removed, in the data shape an earlier version stored: a project model account whose current version is a
// plugin_state login is deleted like a normal account deletion (the Agent that chose it sees its account deleted), a
// platform Agent's own plugin_state login is cleared like "clear credential" (config version bumped, the Agent
// notified), and the provider state folders are deleted. Accounts and logins of other providers are untouched, and a
// second start finds nothing to do.
func TestRetirePluginProviders(t *testing.T) {
	ctx := context.Background()
	st := sqlitetest.NewStore(t)
	dc, err := st.EnsureDefaults(ctx, "Org", "Project")
	if err != nil {
		t.Fatal(err)
	}
	auth := modelauth.NewService(st, nil, nil, nil, modelauth.ServiceOptions{}, nil)
	var changed []uuid.UUID
	auth.Changed = func(id uuid.UUID) { changed = append(changed, id) }
	accounts := modelauth.NewProjectService(auth, nil, 0)
	a := &App{Store: st, ModelAuth: auth, Log: slog.New(slog.NewTextHandler(io.Discard, nil))}

	grok, err := st.CreateAgent(ctx, store.PlatformScope(), "platform assistant", "grok-cli", "grok-4", "")
	if err != nil {
		t.Fatal(err)
	}
	version := uuid.Must(uuid.NewV7())
	if _, err := st.Pool.Exec(ctx, `INSERT INTO model_auth_versions(id,agent_id,provider,auth_method,secret) VALUES($1,$2,'grok-cli','oauth',$3)`, version, grok.ID, []byte(pluginState)); err != nil {
		t.Fatal(err)
	}
	if _, err := st.Pool.Exec(ctx, `INSERT INTO agent_model_auth(agent_id,version_id) VALUES($1,$2)`, grok.ID, version); err != nil {
		t.Fatal(err)
	}
	keyed, err := st.CreateAgent(ctx, store.PlatformScope(), "uses a key", "anthropic", "claude-x", "")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := st.PutModelAuthKey(ctx, keyed.ID, "anthropic", nil, []byte(`{"type":"api_key","key":"fixture"}`)); err != nil {
		t.Fatal(err)
	}
	subscription, err := st.CreateProjectCredential(ctx, dc.Project.ID, "model", "grok-cli", "SuperGrok", store.ProjectCredentialWrite{AuthMethod: "oauth", Secret: []byte(pluginState)})
	if err != nil {
		t.Fatal(err)
	}
	key, err := st.CreateProjectCredential(ctx, dc.Project.ID, "model", "anthropic", "Team key", store.ProjectCredentialWrite{AuthMethod: "api_key", Secret: []byte(`{"type":"api_key","key":"fixture"}`)})
	if err != nil {
		t.Fatal(err)
	}
	worker, err := st.CreateAgent(ctx, store.ProjectScope(dc.Project.ID), "worker", "grok-cli", "grok-4", "")
	if err != nil {
		t.Fatal(err)
	}
	provider := "grok-cli"
	state, err := st.GetCredentialSelections(ctx, worker.ID)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := st.PutCredentialSelection(ctx, worker.ID, cm.SelectionPut{Purpose: "model", Provider: &provider, AccountID: &subscription.View.ID, ExpectedConfigVersion: state.ConfigVersion}); err != nil {
		t.Fatal(err)
	}
	platformDir := t.TempDir()
	folders := []string{filepath.Join(platformDir, "provider-states", version.String(), ".pi", "grok-cli"), filepath.Join(platformDir, "provider-states", ".pending-"+uuid.NewString()),
		filepath.Join(platformDir, "provider-login-123")}
	for _, f := range folders {
		if err := os.MkdirAll(f, 0o700); err != nil {
			t.Fatal(err)
		}
	}
	if err := os.WriteFile(filepath.Join(platformDir, "provider-states", version.String(), "auth.json"), []byte(`{"grok-cli":{}}`), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.MkdirAll(filepath.Join(platformDir, "auth-helper"), 0o700); err != nil {
		t.Fatal(err)
	}
	before, err := st.GetAgent(ctx, grok.ID)
	if err != nil {
		t.Fatal(err)
	}

	if err := a.retirePluginProviders(ctx, accounts, platformDir); err != nil {
		t.Fatal(err)
	}
	if !slices.Equal(changed, []uuid.UUID{worker.ID, grok.ID}) {
		t.Fatalf("the project Agent whose account was deleted and the platform Agent whose login was cleared should be notified: %v", changed)
	}
	if v, exists, err := st.CurrentModelAuthVersion(ctx, grok.ID); err != nil || !exists || v != nil {
		t.Fatalf("the platform Agent's plugin login should be cleared: %v %v %v", v, exists, err)
	}
	if after, _ := st.GetAgent(ctx, grok.ID); after.ConfigVersion != before.ConfigVersion+1 {
		t.Fatalf("as when clearing a credential, the config version should go up by one: %d → %d", before.ConfigVersion, after.ConfigVersion)
	}
	if v, _, err := st.CurrentModelAuthVersion(ctx, keyed.ID); err != nil || v == nil {
		t.Fatalf("another provider's key should be untouched: %v %v", v, err)
	}
	if r, err := st.GetProjectCredential(ctx, dc.Project.ID, subscription.View.ID); err != nil || r.View.DeletedAt == nil {
		t.Fatalf("the plugin provider's project account should be deleted: %+v %v", r.View, err)
	}
	if r, err := st.GetProjectCredential(ctx, dc.Project.ID, key.View.ID); err != nil || r.View.DeletedAt != nil {
		t.Fatalf("another provider's project account should be kept: %+v %v", r.View, err)
	}
	if _, err := st.CaptureExecutionIdentity(ctx, worker.ID); err == nil {
		t.Fatal("the project Agent that chose the deleted account cannot run on it")
	}
	for _, f := range []string{filepath.Join(platformDir, "provider-states"), folders[2]} {
		if _, err := os.Lstat(f); !os.IsNotExist(err) {
			t.Fatalf("%s should be deleted: %v", f, err)
		}
	}
	if _, err := os.Stat(filepath.Join(platformDir, "auth-helper")); err != nil {
		t.Fatalf("other platform folders are kept: %v", err)
	}

	if err := a.retirePluginProviders(ctx, accounts, platformDir); err != nil || len(changed) != 2 {
		t.Fatalf("a second start finds nothing to do: %v %v", changed, err)
	}
}
