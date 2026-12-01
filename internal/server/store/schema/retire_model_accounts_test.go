package schema_test

import (
	"bytes"
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"log/slog"
	"reflect"
	"testing"

	"github.com/google/uuid"

	"loop-now/internal/server/db"
	"loop-now/internal/server/prompts"
	"loop-now/internal/server/store"
	"loop-now/internal/server/store/schema"
	"loop-now/internal/server/taskruntime"
)

// TestRetireModelAccountsMigration: migration 26, on rows shaped as version 24 wrote them, removes every model account
// and key (the project model accounts with their versions, operations, choices, pending wipes and legacy bindings; the
// Agents' own model keys, logins, login operations and legacy-cleared marks; the models.json text) and keeps the CLI
// accounts, versions, choices and Agent CLI credentials. Task snapshots lose credentials.modelAuth, credentials.model
// and configuration.modelsJson and keep everything else and their snapshot_sha. model_accounts_retired holds the counts
// once: the store reports them one time.
func TestRetireModelAccountsMigration(t *testing.T) {
	ctx := context.Background()
	log := slog.New(slog.DiscardHandler)
	d, err := db.Open(ctx, db.Options{Dir: t.TempDir(), Logger: log})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { d.Close() })
	if err := schema.MigrateTo(ctx, d, log, 24); err != nil {
		t.Fatal(err)
	}
	st := store.New(d)
	defaults, err := st.EnsureDefaults(ctx, "o", "p")
	if err != nil {
		t.Fatal(err)
	}
	project := defaults.Project.ID
	agent, err := oldAgent(ctx, d, project)
	if err != nil {
		t.Fatal(err)
	}
	exec := func(q string, args ...any) {
		t.Helper()
		if _, err := d.Exec(ctx, q, args...); err != nil {
			t.Fatalf("%s: %v", q, err)
		}
	}
	count := func(q string, args ...any) int {
		t.Helper()
		var n int
		if err := d.QueryRow(ctx, q, args...).Scan(&n); err != nil {
			t.Fatalf("%s: %v", q, err)
		}
		return n
	}

	// Version 24 data, written directly in SQL with its foreign keys and checks on.
	// A live project model account with a current version, its choice, login operation and legacy binding.
	modelAccount, modelVersion := uuid.New(), uuid.New()
	exec(`INSERT INTO project_credential_accounts(id,project_id,purpose,provider,name) VALUES($1,$2,'model','openai','Model')`, modelAccount, project)
	exec(`INSERT INTO model_auth_versions(id,project_account_id,provider,auth_method,secret) VALUES($1,$2,'openai','api_key',$3)`, modelVersion, modelAccount, []byte(`{"type":"api_key","key":"synthetic-project-model-key"}`))
	exec(`UPDATE project_credential_accounts SET current_model_version_id=$1 WHERE id=$2`, modelVersion, modelAccount)
	exec(`INSERT INTO agent_credential_selections(agent_id,project_id,purpose,slot_key,account_id,mode) VALUES($1,$2,'model','openai',$3,'explicit')`, agent.ID, project, modelAccount)
	exec(`INSERT INTO project_model_auth_operations(id,project_id,provider,target_account_id,target_revision,status,expires_at) VALUES($1,$2,'openai-codex',$3,1,'pending',now())`, uuid.New(), project, modelAccount)
	exec(`INSERT INTO project_model_legacy_bindings(version_id,source_agent_id,provider,account_id,project_id) VALUES($1,$2,'openai',$3,$4)`, modelVersion, agent.ID, modelAccount, project)
	// A deleted project model account still waiting for a wipe: removed, but not counted.
	deletedModel := uuid.New()
	exec(`INSERT INTO project_credential_accounts(id,project_id,purpose,provider,name,deleted_at) VALUES($1,$2,'model','anthropic','Deleted model',now())`, deletedModel, project)
	exec(`INSERT INTO credential_pending_wipes(account_id,project_id) VALUES($1,$2)`, deletedModel, project)
	// The Agent's own model key, login (a private version), login operation and legacy-cleared mark.
	exec(`INSERT INTO agent_credentials(id,agent_id,purpose,secret) VALUES($1,$2,'model',$3)`, uuid.New(), agent.ID, []byte(`{"ANTHROPIC_API_KEY":"synthetic-agent-model-key"}`))
	privateVersion := uuid.New()
	exec(`INSERT INTO model_auth_versions(id,agent_id,provider,auth_method,account_label,secret) VALUES($1,$2,'openai-codex','oauth','fixture@example.invalid',$3)`, privateVersion, agent.ID, []byte(`{"type":"oauth","refresh":"synthetic-agent-login"}`))
	exec(`INSERT INTO agent_model_auth(agent_id,version_id) VALUES($1,$2)`, agent.ID, privateVersion)
	exec(`INSERT INTO model_auth_operations(id,agent_id,provider,config_version,status,expires_at) VALUES($1,$2,'openai-codex',1,'pending',now())`, uuid.New(), agent.ID)
	exec(`INSERT INTO agent_model_legacy_cleared(agent_id,project_id) VALUES($1,$2)`, agent.ID, project)
	exec(`UPDATE model_settings SET models_json=$1`, `{"providers":{"openai":{"baseUrl":"https://example.invalid/v1"}}}`)
	// A CLI account with its version, the Agent's choice of it, and the Agent's own CLI credential: all stay.
	cliAccount, cliVersion, agentCLICredential := uuid.New(), uuid.New(), uuid.New()
	cliSecret := []byte(`{"env":{"GH_TOKEN":"synthetic-gh"},"files":[]}`)
	exec(`INSERT INTO project_credential_accounts(id,project_id,purpose,cli_name,name) VALUES($1,$2,'cli','gh','GitHub')`, cliAccount, project)
	exec(`INSERT INTO project_cli_versions(id,account_id,cli_name,template_source,template_version,secret,field_names,env_names,file_paths) VALUES($1,$2,'gh','builtin','1',$3,'["token"]','["GH_TOKEN"]','[]')`, cliVersion, cliAccount, cliSecret)
	exec(`UPDATE project_credential_accounts SET current_cli_version_id=$1 WHERE id=$2`, cliVersion, cliAccount)
	exec(`INSERT INTO agent_clis(agent_id,cli_name) VALUES($1,'gh')`, agent.ID)
	exec(`INSERT INTO agent_credential_selections(agent_id,project_id,purpose,slot_key,account_id,mode) VALUES($1,$2,'cli','gh',$3,'explicit')`, agent.ID, project, cliAccount)
	exec(`INSERT INTO agent_credentials(id,agent_id,purpose,cli_name,template_source,template_version,secret) VALUES($1,$2,'cli','gh','builtin','1',$3)`, agentCLICredential, agent.ID, cliSecret)

	// Task snapshots: one as today's capture writes it plus the three retired keys, one without them, one not JSON.
	task := func(number int, snapshot []byte) uuid.UUID {
		t.Helper()
		id, instance := uuid.New(), uuid.New()
		doc := fmt.Sprintf(`{"view":{"task":{"id":%q,"number":%d,"status":"running","version":1}}}`, id, number)
		exec(`INSERT INTO task_records(id,project_id,status,document,version) VALUES($1,$2,'running',$3,1)`, id, project, doc)
		sum := sha256.Sum256(snapshot)
		exec(`INSERT INTO task_instances(id,task_id,agent_id,agent_name,snapshot,snapshot_sha) VALUES($1,$2,$3,'a',$4,$5)`, instance, id, agent.ID, snapshot, hex.EncodeToString(sum[:]))
		return instance
	}
	capture := func() []byte {
		t.Helper()
		scope, err := taskruntime.TaskScope(agent.ID, uuid.New())
		if err != nil {
			t.Fatal(err)
		}
		snap, err := taskruntime.Capture(scope, uuid.New(), taskruntime.CaptureInput{
			Configuration: taskruntime.Configuration{AgentID: agent.ID, ConfigVersion: 1, Provider: "openai", ModelID: "fixture", Prompts: &prompts.Layers{Format: prompts.FormatV1, ProjectID: &project, ProjectVersion: 1, AgentVersion: 1}, Skills: []taskruntime.Skill{}, CLIs: []string{"gh"}},
			Credentials:   taskruntime.Credentials{CLI: map[string]taskruntime.CredentialPayload{"gh": {Env: map[string]string{"GH_TOKEN": "synthetic-gh"}, Files: []taskruntime.File{}}}},
		})
		if err != nil {
			t.Fatal(err)
		}
		raw, err := snap.Encode()
		if err != nil {
			t.Fatal(err)
		}
		return raw
	}
	// The migration reads only the JSON, so the snapshot's scope need not name the task row it is stored under.
	current := capture()
	var want map[string]any
	if err := json.Unmarshal(current, &want); err != nil {
		t.Fatal(err)
	}
	var legacy map[string]any
	if err := json.Unmarshal(current, &legacy); err != nil {
		t.Fatal(err)
	}
	legacy["credentials"].(map[string]any)["modelAuth"] = map[string]any{"versionId": modelVersion, "agentId": agent.ID, "provider": "openai", "ownerKind": "project", "projectId": project, "accountId": modelAccount}
	legacy["credentials"].(map[string]any)["model"] = map[string]any{"OPENAI_API_KEY": "synthetic-snapshot-model-key"}
	legacy["configuration"].(map[string]any)["modelsJson"] = map[string]any{"providers": map[string]any{"openai": map[string]any{"baseUrl": "https://example.invalid/v1"}}}
	legacyRaw, err := json.Marshal(legacy)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := taskruntime.Decode(legacyRaw); err == nil {
		t.Fatal("today's decoder should refuse a snapshot with the retired keys")
	}
	withKeys, untouched, notJSON := task(1, legacyRaw), task(2, current), task(3, []byte("not json"))
	snapshot := func(instance uuid.UUID) ([]byte, string) {
		t.Helper()
		var raw []byte
		var sha string
		if err := d.QueryRow(ctx, `SELECT snapshot,snapshot_sha FROM task_instances WHERE id=$1`, instance).Scan(&raw, &sha); err != nil {
			t.Fatal(err)
		}
		return raw, sha
	}
	_, legacySHA := snapshot(withKeys)

	if err := schema.Migrate(ctx, d, log); err != nil {
		t.Fatal(err)
	}

	dropped := []string{"project_model_legacy_bindings", "project_model_auth_operations", "agent_model_auth", "model_auth_operations", "agent_model_legacy_cleared", "model_settings"}
	for _, table := range dropped {
		if n := count(`SELECT count(*) FROM sqlite_schema WHERE type='table' AND name=$1`, table); n != 0 {
			t.Errorf("%s should be dropped", table)
		}
	}
	for q, want := range map[string]int{
		`SELECT count(*) FROM model_auth_versions`:                                                    0,
		`SELECT count(*) FROM project_credential_accounts WHERE purpose='model'`:                      0,
		`SELECT count(*) FROM project_credential_accounts WHERE current_model_version_id IS NOT NULL`: 0,
		`SELECT count(*) FROM agent_credentials WHERE purpose='model'`:                                0,
		`SELECT count(*) FROM agent_credential_selections WHERE purpose='model'`:                      0,
		`SELECT count(*) FROM credential_pending_wipes`:                                               0,
	} {
		if n := count(q); n != want {
			t.Errorf("%s = %d, want %d", q, n, want)
		}
	}

	// The CLI account, version, choice and Agent CLI credential are as they were.
	if n := count(`SELECT count(*) FROM project_credential_accounts WHERE id=$1 AND purpose='cli' AND cli_name='gh' AND current_cli_version_id=$2 AND deleted_at IS NULL`, cliAccount, cliVersion); n != 1 {
		t.Error("the CLI account should keep its current version")
	}
	var kept []byte
	if err := d.QueryRow(ctx, `SELECT secret FROM project_cli_versions WHERE id=$1 AND account_id=$2`, cliVersion, cliAccount).Scan(&kept); err != nil || !bytes.Equal(kept, cliSecret) {
		t.Errorf("the CLI version should keep its secret: %v", err)
	}
	if n := count(`SELECT count(*) FROM agent_credential_selections WHERE agent_id=$1 AND purpose='cli' AND slot_key='gh' AND account_id=$2 AND mode='explicit'`, agent.ID, cliAccount); n != 1 {
		t.Error("the CLI choice should stay")
	}
	if n := count(`SELECT count(*) FROM agent_credentials WHERE id=$1 AND purpose='cli' AND secret=$2`, agentCLICredential, cliSecret); n != 1 {
		t.Error("the Agent's CLI credential should stay")
	}

	// The snapshot loses the three keys and keeps everything else, and its frozen identity.
	raw, sha := snapshot(withKeys)
	if sha != legacySHA {
		t.Error("snapshot_sha must not change")
	}
	var got map[string]any
	if err := json.Unmarshal(raw, &got); err != nil {
		t.Fatal(err)
	}
	if !reflect.DeepEqual(got, want) {
		t.Errorf("the snapshot should be the capture without the retired keys:\n got %s\nwant %s", raw, current)
	}
	for _, marker := range []string{"synthetic-snapshot-model-key", "modelAuth", "modelsJson"} {
		if bytes.Contains(raw, []byte(marker)) {
			t.Errorf("the snapshot still holds %q", marker)
		}
	}
	snap, err := taskruntime.Decode(raw)
	if err != nil {
		t.Fatal("the migrated snapshot should decode", err)
	}
	if c, err := snap.Credentials(); err != nil || c.CLI["gh"].Env["GH_TOKEN"] != "synthetic-gh" {
		t.Errorf("the migrated snapshot keeps its CLI credentials: %v", err)
	}
	if raw, _ := snapshot(untouched); !bytes.Equal(raw, current) {
		t.Error("a snapshot without the retired keys is unchanged")
	}
	if raw, _ := snapshot(notJSON); string(raw) != "not json" {
		t.Error("a snapshot that is not JSON is left alone")
	}

	// The counts: one live project account, one Agent key, one Agent login, and models.json text.
	var retired [4]int
	if err := d.QueryRow(ctx, `SELECT project_accounts,agent_keys,agent_logins,models_json FROM model_accounts_retired WHERE singleton=1`).Scan(&retired[0], &retired[1], &retired[2], &retired[3]); err != nil || retired != [4]int{1, 1, 1, 1} {
		t.Fatalf("model_accounts_retired = %v %v, want [1 1 1 1]", retired, err)
	}
	report, ok, err := st.TakeRetiredModelAccounts(ctx)
	if err != nil || !ok || report != (store.RetiredModelAccounts{ProjectAccounts: 1, AgentKeys: 1, AgentLogins: 1, ModelsJSON: 1}) {
		t.Fatalf("first report = %+v %v %v", report, ok, err)
	}
	if report, ok, err = st.TakeRetiredModelAccounts(ctx); err != nil || ok || report != (store.RetiredModelAccounts{}) {
		t.Fatalf("the counts are reported once: %+v %v %v", report, ok, err)
	}
}

// A database that kept no model account, key or models.json text (a new install) gets no row from migration 26, so
// nothing is reported at startup.
func TestRetireModelAccountsMigrationOnEmptyDatabase(t *testing.T) {
	ctx := context.Background()
	log := slog.New(slog.DiscardHandler)
	d, err := db.Open(ctx, db.Options{Dir: t.TempDir(), Logger: log})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { d.Close() })
	if err := schema.Migrate(ctx, d, log); err != nil {
		t.Fatal(err)
	}
	if report, ok, err := store.New(d).TakeRetiredModelAccounts(ctx); err != nil || ok || report != (store.RetiredModelAccounts{}) {
		t.Fatalf("a new database reports nothing: %+v %v %v", report, ok, err)
	}
}
