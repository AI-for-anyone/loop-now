package schema_test

import (
	"context"
	"database/sql"
	"database/sql/driver"
	"encoding/json"
	"fmt"
	"log/slog"
	"math/rand/v2"
	"path/filepath"
	"regexp"
	"slices"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"time"

	"github.com/google/uuid"

	"loop-now/internal/server/db"
	"loop-now/internal/server/store"
	"loop-now/internal/server/store/schema"
	"loop-now/internal/testutil/sqlitetest"

	"modernc.org/sqlite"
)

// events.db holds only these four prunable log tables, plus the plugin event capture table for lifecycle_events.
var eventsTables = []string{"audit_log", "lifecycle_events", "plugin_host_log", "plugin_lifecycle_changes", "run_tool_events"}

// Tables that are not part of the business schema.
func ignoredTable(name string) bool {
	return name == "goose_db_version" || name == "sqlite_sequence" || strings.HasPrefix(name, "sqlite_")
}

type tableInfo struct {
	schema string
	strict bool
	sql    string
}

func tables(t *testing.T, d *db.DB) map[string]tableInfo {
	t.Helper()
	ctx := context.Background()
	out := map[string]tableInfo{}
	for _, s := range []string{"main", db.EventsSchema} {
		rows, err := d.Query(ctx, fmt.Sprintf(`SELECT l.name, l.strict, m.sql FROM pragma_table_list l JOIN %s.sqlite_schema m ON m.name = l.name AND m.type = 'table' WHERE l.schema = ? AND l.type = 'table'`, s), s)
		if err != nil {
			t.Fatal(err)
		}
		var name, ddl string
		var strict bool
		if _, err := db.ForEachRow(rows, []any{&name, &strict, &ddl}, func() error {
			if !ignoredTable(name) {
				out[name] = tableInfo{schema: s, strict: strict, sql: ddl}
			}
			return nil
		}); err != nil {
			t.Fatal(err)
		}
	}
	return out
}

func TestBaselineShape(t *testing.T) {
	d := sqlitetest.NewDB(t)
	ctx := context.Background()
	ts := tables(t, d)
	var inEvents []string
	for name, ti := range ts {
		if !ti.strict {
			t.Errorf("%s is not a STRICT table", name)
		}
		if ti.schema == db.EventsSchema {
			inEvents = append(inEvents, name)
		}
	}
	slices.Sort(inEvents)
	if !slices.Equal(inEvents, eventsTables) {
		t.Errorf("events.db tables = %v, want %v", inEvents, eventsTables)
	}
	// The baseline has 90 tables (the 87 tables from PG plus sequences and the two plugin event capture tables),
	// migration 2 adds the 3 tables for local mode, migration 13 the local ACP commands, and migration 15 who writes
	// with AI, migration 16 background tasks, migration 18 permission settings and requests, migration 19 the remote
	// door setting and device sessions; migration 20 drops the plugin grants and the extension dialogs; migration 26
	// drops the six model account tables and adds model_accounts_retired; migration 27 adds browser_site_grants and
	// migration 28 tool_images; migration 29 terminal_settings and terminal_usage; migration 31 model_calls; migration 34
	// agent_activity; migration 36 drawings, drawing_elements and drawing_versions;
	// migration 37 drawing_agents; migration 38 project_progress; migration 39 agent_avatars.
	if len(ts) != 105 {
		t.Errorf("%d tables in total, want 105", len(ts))
	}
	for _, name := range eventsTables {
		var n int
		if err := d.QueryRow(ctx, `SELECT count(*) FROM pragma_foreign_key_list(?, ?)`, name, db.EventsSchema).Scan(&n); err != nil || n != 0 {
			t.Errorf("%s in events.db should have no foreign keys: %d %v", name, n, err)
		}
	}
	for _, s := range []string{"main", db.EventsSchema} {
		var res string
		if err := d.QueryRow(ctx, "PRAGMA "+s+".integrity_check").Scan(&res); err != nil || res != "ok" {
			t.Errorf("%s integrity_check: %q %v", s, res, err)
		}
		rows, err := d.Query(ctx, "PRAGMA "+s+".foreign_key_check")
		if err != nil {
			t.Fatalf("%s foreign_key_check: %v", s, err)
		}
		if rows.Next() {
			t.Errorf("%s foreign_key_check should be empty", s)
		}
		rows.Close()
	}
	var dirs, git, cli, logins bool
	if err := d.QueryRow(ctx, `SELECT directories, git, cli, logins FROM local_mode_settings`).Scan(&dirs, &git, &cli, &logins); err != nil || !dirs || !git || !cli || logins {
		t.Errorf("local mode switches: directories, git and CLI should default to on, logins to off: %v %v %v %v %v", dirs, git, cli, logins, err)
	}
	var seqs string
	if err := d.QueryRow(ctx, `SELECT group_concat(name || '=' || value, ',') FROM (SELECT * FROM sequences ORDER BY name)`).Scan(&seqs); err != nil ||
		seqs != "conversation_messages.seq=0,runs.queue_seq=0,task_records.number=0,task_turns.queue_seq=0" {
		t.Errorf("sequences: %q %v", seqs, err)
	}
	// Migrating again does nothing.
	before, err := schema.Version(ctx, d)
	if err != nil || before < schema.Baseline {
		t.Fatalf("version = %d %v, want at least %d", before, err, schema.Baseline)
	}
	if err := schema.Migrate(ctx, d, slog.New(slog.DiscardHandler)); err != nil {
		t.Fatal(err)
	}
	if v, err := schema.Version(ctx, d); err != nil || v != latestVersion {
		t.Fatalf("version = %d %v, want %d", v, err, latestVersion)
	}
}

// latestVersion is the version of the last migration; update it when adding a migration.
const latestVersion = 40

// TestMigrateToBaseline: when importing an old database, first migrate only to the baseline (without the tables added
// after the baseline), then to the latest.
func TestMigrateToBaseline(t *testing.T) {
	ctx := context.Background()
	d, err := db.Open(ctx, db.Options{Dir: t.TempDir(), Logger: slog.New(slog.DiscardHandler)})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { d.Close() })
	log := slog.New(slog.DiscardHandler)
	if err := schema.MigrateTo(ctx, d, log, schema.Baseline); err != nil {
		t.Fatal(err)
	}
	if v, err := schema.Version(ctx, d); err != nil || v != schema.Baseline {
		t.Fatalf("version = %d %v, want %d", v, err, schema.Baseline)
	}
	if ts := tables(t, d); len(ts) != 90 {
		t.Fatalf("the baseline has %d tables, want 90", len(ts))
	}
	// Migration 2 rebuilds agent_folder_git_pulls (two new failure codes): existing records are kept as they are.
	st := store.New(d)
	dc, err := st.EnsureDefaults(ctx, "o", "p")
	if err != nil {
		t.Fatal(err)
	}
	a, err := oldAgent(ctx, d, dc.Project.ID)
	if err != nil {
		t.Fatal(err)
	}
	pull := func(path string) uuid.UUID {
		t.Helper()
		// Written directly: CreateFolderGitPull reads the Agent with today's columns.
		id := uuid.Must(uuid.NewV7())
		if _, err := d.Exec(ctx, `INSERT INTO agent_folder_git_pulls (id, agent_id, action_id, url, branch, path, status) VALUES ($1, $2, $3, 'https://example.com/r.git', 'main', $4, 'queued')`,
			id, a.ID, uuid.New(), path); err != nil {
			t.Fatal(err)
		}
		if ok, err := st.StartFolderGitPull(ctx, id); err != nil || !ok {
			t.Fatal(err)
		}
		return id
	}
	old, queued := pull("old"), pull("queued")
	if err := st.FinishFolderGitPull(ctx, old, "clone_failed", "original failure"); err != nil {
		t.Fatal(err)
	}
	if err := st.FinishFolderGitPull(ctx, queued, "auth_failed", "x"); err == nil {
		t.Fatal("the baseline should not accept auth_failed")
	}
	if err := schema.Migrate(ctx, d, log); err != nil {
		t.Fatal(err)
	}
	if v, err := schema.Version(ctx, d); err != nil || v != latestVersion {
		t.Fatalf("version = %d %v, want %d", v, err, latestVersion)
	}
	if got, err := st.GetFolderGitPull(ctx, a.ID, old); err != nil || got.Status != "failed" || *got.ErrorCode != "clone_failed" || *got.ErrorMessage != "original failure" {
		t.Fatalf("old record after the rebuild: %+v %v", got, err)
	}
	if got, err := st.GetFolderGitPull(ctx, a.ID, queued); err != nil || got.Status != "running" {
		t.Fatalf("in-progress record after the rebuild: %+v %v", got, err)
	}
	for _, code := range []string{"auth_failed", "host_key_unverified"} {
		if err := st.FinishFolderGitPull(ctx, pull(code), code, "x"); err != nil {
			t.Fatalf("%s should be accepted after the migration: %v", code, err)
		}
	}
	// The unique index for in-progress pulls is still there: the same path cannot have two pulls in progress.
	if _, _, err := st.CreateFolderGitPull(ctx, store.FolderGitPull{ID: uuid.Must(uuid.NewV7()), AgentID: a.ID, ActionID: uuid.New(), URL: "https://example.com/r.git", Branch: "main", Path: "queued"}); err == nil {
		t.Fatal("the unique index should reject a second in-progress pull of the same path")
	}
	var fk string
	if err := d.QueryRow(ctx, `SELECT count(*) FROM pragma_foreign_key_list('agent_folder_git_pulls')`).Scan(&fk); err != nil || fk != "1" {
		t.Fatalf("the foreign key should be kept: %q %v", fk, err)
	}
}

// The 13 regex CHECKs were replaced by GLOB; here the part of each constraint converted from a regex is extracted and
// compared one by one with the same regex (Go and PG give these patterns the same semantics). Some constraints have
// other conditions as well (e.g. the name must not be console); only the regex part is compared.
var regexChecks = map[string]struct{ column, pattern string }{
	"agent_clis_cli_name_check":                               {"cli_name", `^[a-z0-9][a-z0-9._-]{0,63}$`},
	"blobs_sha256_check":                                      {"sha256", `^[0-9a-f]{64}$`},
	"cli_credential_verifications_request_hash_check":         {"request_hash", `^[a-f0-9]{64}$`},
	"cli_credential_verifications_template_fingerprint_check": {"template_fingerprint", `^[a-f0-9]{64}$`},
	"external_identities_name_check":                          {"name", `^[a-z0-9][a-z0-9._-]{0,63}$`},
	"external_tokens_display_prefix_check":                    {"display_prefix", `^lne_[0-9a-f]{8}$`},
	"github_cli_identities_user_id_check":                     {"user_id", `^[1-9][0-9]*$`},
	"lifecycle_events_type_check":                             {"type", `^[a-z_]+(\.[a-z_]+)+$`},
	"plugin_events_id_check":                                  {"id", `^[0-9A-HJKMNP-TV-Z]{26}$`},
	"plugins_id_check":                                        {"id", `^[a-z0-9]([a-z0-9-]{0,62}[a-z0-9])?$`},
	"task_instances_snapshot_sha":                             {"snapshot_sha", `^[0-9a-f]{64}$`},
	"task_lark_binding_members_base_snapshot_sha_check":       {"base_snapshot_sha", `^[0-9a-f]{64}$`},
	"project_cli_auth_github_view":                            {"user_code", `^[A-Z0-9]{4}-[A-Z0-9]{4}$`},
}

// regexFragment extracts, from the constraint named name in a CREATE TABLE statement, the part converted from a regex:
// the parenthesized group starting with "(length(column)" or "(column GLOB".
func regexFragment(ddl, name, column string) (string, bool) {
	i := strings.Index(ddl, "CONSTRAINT "+name+" CHECK ")
	if i < 0 {
		return "", false
	}
	s := ddl[i:]
	if end := strings.Index(s, "\n"); end >= 0 {
		s = s[:end]
	}
	j := strings.Index(s, "(length("+column+")")
	if j < 0 {
		j = strings.Index(s, "("+column+" GLOB")
	}
	if j < 0 {
		return "", false
	}
	return balanced(s[j:])
}

// balanced returns the prefix that starts with an opening parenthesis and ends at its matching closing parenthesis.
func balanced(s string) (string, bool) {
	depth := 0
	for j, r := range s {
		switch r {
		case '(':
			depth++
		case ')':
			depth--
			if depth == 0 {
				return s[:j+1], true
			}
		}
	}
	return "", false
}

func TestRegexChecksMatchPostgres(t *testing.T) {
	d := sqlitetest.NewDB(t)
	ctx := context.Background()
	ts := tables(t, d)
	var all []string
	for _, ti := range ts {
		all = append(all, ti.sql)
	}
	ddl := strings.Join(all, "\n")
	if n := strings.Count(ddl, " GLOB "); n == 0 {
		t.Fatal("the baseline has no GLOB checks")
	}
	r := rand.New(rand.NewPCG(1, 2))
	alphabet := []rune("abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789._- é\n")
	for name, c := range regexChecks {
		expr, ok := regexFragment(ddl, name, c.column)
		if !ok {
			// A name mismatch means the constraint was changed on the PG side: fix this table first.
			t.Errorf("cannot find the part of constraint %s converted from a regex in the baseline", name)
			continue
		}
		re := regexp.MustCompile(c.pattern)
		cases := []string{"", "a", "-", ".", "a.b", "a..b", ".a", "a.", "lne_0123abcd", "lne_0123ABCD", "ABCD-1234", "abcd-1234",
			"1", "0", "10", "01", strings.Repeat("0", 64), strings.Repeat("F", 64), strings.Repeat("a", 64), strings.Repeat("a", 65),
			"a-b", "-ab", "ab-", "run.ended", "0123456789ABCDEFGHJKMNPQRS", "0123456789ABCDEFGHJKMNPQRI"}
		for range 2000 {
			n := r.IntN(70)
			b := make([]rune, n)
			for i := range b {
				b[i] = alphabet[r.IntN(len(alphabet))]
			}
			cases = append(cases, string(b))
		}
		q := fmt.Sprintf("SELECT %s FROM (SELECT ?1 AS %s)", expr, c.column)
		for _, s := range cases {
			var got bool
			if err := d.QueryRow(ctx, q, s).Scan(&got); err != nil {
				t.Fatalf("%s: %v", name, err)
			}
			if want := re.MatchString(s); got != want {
				t.Errorf("%s(%q) = %v, PG regex %s gives %v", name, s, got, c.pattern, want)
			}
		}
	}
}

// rawConn opens a separate connection to the migrated data.db with foreign keys off and CHECKs ignored, so data can be
// made by filling only the NOT NULL columns.
// rawDriver is the driver used only by rawConn: the tables' time defaults call now(), which it provides here as the
// time of the call, and the capture triggers call change_order(), a counter here.
var rawDriver = sync.OnceValue(func() string {
	drv := &sqlite.Driver{}
	if err := drv.RegisterFunction("now", &sqlite.FunctionImpl{NArgs: 0, Scalar: func(*sqlite.FunctionContext, []driver.Value) (driver.Value, error) {
		return time.Now().UnixMicro(), nil
	}}); err != nil {
		panic(err)
	}
	var order atomic.Int64
	if err := drv.RegisterFunction("change_order", &sqlite.FunctionImpl{NArgs: 0, Scalar: func(*sqlite.FunctionContext, []driver.Value) (driver.Value, error) {
		return order.Add(1), nil
	}}); err != nil {
		panic(err)
	}
	sql.Register("sqlite-schema-raw", drv)
	return "sqlite-schema-raw"
})

func rawConn(t *testing.T, d *db.DB) *sql.DB {
	t.Helper()
	raw, err := sql.Open(rawDriver(), "file:"+filepath.Join(d.Dir(), db.DataFile)+"?_pragma=busy_timeout(10000)&_pragma=foreign_keys(0)&_pragma=ignore_check_constraints(1)")
	if err != nil {
		t.Fatal(err)
	}
	raw.SetMaxOpenConns(1)
	t.Cleanup(func() { raw.Close() })
	return raw
}

// insertDummy inserts one row into a table: NOT NULL columns without defaults, other than those in overrides, are
// filled with placeholder values by type.
func insertDummy(t *testing.T, raw *sql.DB, table string, overrides map[string]any) {
	t.Helper()
	rows, err := raw.Query(`SELECT name, type, "notnull", dflt_value IS NOT NULL, hidden FROM pragma_table_xinfo(?)`, table)
	if err != nil {
		t.Fatal(err)
	}
	var cols []string
	var args []any
	for rows.Next() {
		var name, typ string
		var notnull, hasDefault bool
		var hidden int
		if err := rows.Scan(&name, &typ, &notnull, &hasDefault, &hidden); err != nil {
			t.Fatal(err)
		}
		v, ok := overrides[name]
		if !ok {
			if hidden != 0 || !notnull || hasDefault {
				continue
			}
			v = map[string]any{"TEXT": "x", "INTEGER": 1, "BLOB": []byte{0}}[typ]
		}
		cols = append(cols, `"`+name+`"`)
		args = append(args, v)
	}
	rows.Close()
	q := fmt.Sprintf("INSERT INTO %s (%s) VALUES (%s)", table, strings.Join(cols, ", "), strings.TrimSuffix(strings.Repeat("?, ", len(cols)), ", "))
	if _, err := raw.Exec(q, args...); err != nil {
		t.Fatalf("%s: %v", q, err)
	}
}

func TestGuardTriggersAndEmulations(t *testing.T) {
	d := sqlitetest.NewDB(t)
	raw := rawConn(t, d)

	// Feishu (Lark) credential bindings are append-only.
	insertDummy(t, raw, "task_lark_credential_bindings", map[string]any{"task_id": "t1", "revision": 1})
	insertDummy(t, raw, "task_lark_binding_members", map[string]any{"task_id": "t1", "revision": 1})
	for _, q := range []string{
		`UPDATE task_lark_credential_bindings SET revision = 2`,
		`DELETE FROM task_lark_credential_bindings`,
		`UPDATE task_lark_binding_members SET revision = 2`,
		`DELETE FROM task_lark_binding_members`,
	} {
		if _, err := raw.Exec(q); !db.IsRaise(err, "task_lark_binding_is_append_only") {
			t.Errorf("%s should be rejected, got %v", q, err)
		}
	}

	// Column-level SET NULL: deleting a version only sets live_version_id to NULL, so it can be deleted with foreign
	// keys on.
	insertDummy(t, raw, "project_cli_versions", map[string]any{"id": "v1", "account_id": "a1", "cli_name": "gh", "auth_method": "oauth"})
	insertDummy(t, raw, "cli_credential_verifications", map[string]any{"id": "c1", "account_id": "a1", "version_id": "v0", "live_version_id": "v1", "cli_name": "gh", "auth_method": "oauth"})
	insertDummy(t, raw, "cli_credential_import_receipts", map[string]any{"project_id": "p1", "provenance_key_id": "k", "origin_mac": []byte{1}, "account_id": "a1", "version_id": "v0", "live_version_id": "v1"})
	if _, err := raw.Exec(`PRAGMA foreign_keys = 1`); err != nil {
		t.Fatal(err)
	}
	if _, err := raw.Exec(`DELETE FROM project_cli_versions WHERE id = 'v1'`); err != nil {
		t.Fatalf("deleting a referenced version should have the trigger clear the references first: %v", err)
	}
	var live1, live2 sql.NullString
	var account string
	if err := raw.QueryRow(`SELECT v.live_version_id, v.account_id, r.live_version_id FROM cli_credential_verifications v, cli_credential_import_receipts r`).Scan(&live1, &account, &live2); err != nil {
		t.Fatal(err)
	}
	if live1.Valid || live2.Valid || account != "a1" {
		t.Errorf("only live_version_id should be cleared: %v %q %v", live1, account, live2)
	}
	if _, err := raw.Exec(`PRAGMA foreign_keys = 0`); err != nil {
		t.Fatal(err)
	}

	// UNIQUE NULLS NOT DISTINCT: two rows with a NULL project_id count as duplicates.
	insertDummy(t, raw, "plugin_state", map[string]any{"plugin_id": "p", "project_id": nil, "key": "k"})
	_, err := raw.Exec(`INSERT INTO plugin_state (plugin_id, project_id, key, value) VALUES ('p', NULL, 'k', 'x')`)
	if !db.IsUniqueIndexViolation(err, "plugin_state_plugin_id_project_id_key_key") {
		t.Errorf("duplicate keys with a NULL project should conflict: %v", err)
	}
	if _, err := raw.Exec(`INSERT INTO plugin_state (plugin_id, project_id, key, value) VALUES ('p', 'proj', 'k', 'x')
		ON CONFLICT (plugin_id, coalesce(project_id, ''), key) DO UPDATE SET value = excluded.value`); err != nil {
		t.Errorf("the expression conflict target should work: %v", err)
	}

	// stop_requested defaults to 0.
	for _, table := range []string{"runs", "task_turns"} {
		var dflt string
		if err := raw.QueryRow(`SELECT dflt_value FROM pragma_table_info(?) WHERE name = 'stop_requested'`, table).Scan(&dflt); err != nil || dflt != "0" {
			t.Errorf("%s.stop_requested default: %q %v", table, dflt, err)
		}
	}
}

// When v9 rebuilds runs it must keep main's Pi command columns and the conversation messages that reference them.
func TestConsoleCompactMigrationPreservesPiCommands(t *testing.T) {
	ctx := context.Background()
	log := slog.New(slog.DiscardHandler)
	d, err := db.Open(ctx, db.Options{Dir: t.TempDir(), Logger: log})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { d.Close() })
	if err := schema.MigrateTo(ctx, d, log, 8); err != nil {
		t.Fatal(err)
	}
	st := store.New(d)
	defaults, err := st.EnsureDefaults(ctx, "o", "p")
	if err != nil {
		t.Fatal(err)
	}
	agent, err := oldAgent(ctx, d, defaults.Project.ID)
	if err != nil {
		t.Fatal(err)
	}
	// Version 8 data is written directly in SQL: the current store reads and writes the latest columns (e.g.
	// runs.compaction), so it cannot be used on an old database.
	runID, userID, replyID := uuid.New(), uuid.New(), uuid.New()
	notices := []byte(`{"notices":[{"message":"kept","level":"info"}],"truncated":false}`)
	for _, q := range []struct {
		sql  string
		args []any
	}{
		{`INSERT INTO runs (id, agent_id, user_message_id, config_version, priority, queue_seq, status, origin, queued_at, started_at, ended_at, pi_command, pi_command_handled, pi_command_notices)
			VALUES ($1, $2, $3, 1, 1, 1, 'completed', 'console', now(), now(), now(), 'review', 1, $4)`, []any{runID, agent.ID, userID, string(notices)}},
		{`INSERT INTO conversation_messages (id, agent_id, seq, role, text, run_id, session_epoch) VALUES ($1, $2, 1, 'user', '/pi:review', $3, 1)`, []any{userID, agent.ID, runID}},
		{`INSERT INTO conversation_messages (id, agent_id, seq, role, text, run_id, session_epoch) VALUES ($1, $2, 2, 'assistant', 'reply', $3, 1)`, []any{replyID, agent.ID, runID}},
	} {
		if _, err := d.Exec(ctx, q.sql, q.args...); err != nil {
			t.Fatal(err)
		}
	}
	user, reply, run := store.Message{ID: userID}, store.Message{ID: replyID}, store.Run{ID: runID}
	if err := schema.Migrate(ctx, d, log); err != nil {
		t.Fatal(err)
	}
	got, err := st.GetRun(ctx, run.ID)
	if err != nil || got.PiCommand == nil || *got.PiCommand != "review" || !got.PiCommandHandled || string(got.PiCommandNotices) != string(notices) || got.UserMessageID != user.ID {
		t.Fatalf("the Pi command details should be kept: %+v %v", got, err)
	}
	for _, id := range []uuid.UUID{user.ID, reply.ID} {
		msg, err := st.GetMessage(ctx, id)
		if err != nil || msg.RunID != run.ID {
			t.Fatalf("conversation messages should be kept: %+v %v", msg, err)
		}
	}
	if err := st.RecordSessionFile(ctx, agent.ID, "/tmp/session.jsonl"); err != nil {
		t.Fatal(err)
	}
	compact, err := st.InsertConsoleCompactRun(ctx, agent.ID, uuid.New(), uuid.New(), "keep the decisions")
	if err != nil || compact.UserMessageID != uuid.Nil || compact.Origin != "console_compact" || store.ParseCompaction(compact.Compaction).Instructions != "keep the decisions" {
		t.Fatalf("compaction run: %+v %v", compact, err)
	}
	if _, err := d.Exec(ctx, `UPDATE runs SET compaction = '{}' WHERE id = $1`, runID); err == nil {
		t.Fatal("a run that is not a manual compaction must not have compaction")
	}
	rows, err := d.Query(ctx, "PRAGMA foreign_key_check")
	if err != nil {
		t.Fatal(err)
	}
	defer rows.Close()
	if rows.Next() {
		t.Fatal("there should be no foreign key errors after the migration")
	}
	if err := rows.Err(); err != nil {
		t.Fatal(err)
	}
}

// v11 backfills numbers for existing tasks per project (by id when creation times are equal), and adds the numbers to
// the stored task objects (task.updated events, responses of idempotent actions); afterwards a number is always
// present, positive, unique within the project, and cannot be changed.
func TestTaskNumberMigration(t *testing.T) {
	ctx := context.Background()
	log := slog.New(slog.DiscardHandler)
	d, err := db.Open(ctx, db.Options{Dir: t.TempDir(), Logger: log})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { d.Close() })
	if err := schema.MigrateTo(ctx, d, log, 10); err != nil {
		t.Fatal(err)
	}
	st := store.New(d)
	defaults, err := st.EnsureDefaults(ctx, "o", "p")
	if err != nil {
		t.Fatal(err)
	}
	other, err := oldProject(ctx, d, defaults.Organization.ID, "Another")
	if err != nil {
		t.Fatal(err)
	}
	empty, err := oldProject(ctx, d, defaults.Organization.ID, "No tasks")
	if err != nil {
		t.Fatal(err)
	}
	// Version 10 data is written directly in SQL. Two tasks in the default project have the same creation time and are
	// ordered by id; the insert order deliberately differs from the number order.
	a, b, c := uuid.MustParse("00000000-0000-7000-8000-00000000000a"), uuid.MustParse("00000000-0000-7000-8000-00000000000b"), uuid.MustParse("00000000-0000-7000-8000-00000000000c")
	x := uuid.New()
	tasks := []struct {
		id      uuid.UUID
		project uuid.UUID
		created int64
	}{{c, defaults.Project.ID, 3000}, {b, defaults.Project.ID, 2000}, {a, defaults.Project.ID, 2000}, {x, other.ID, 1000}}
	for _, task := range tasks {
		doc := fmt.Sprintf(`{"view":{"task":{"id":%q,"status":"running","version":1}}}`, task.id)
		if _, err := d.Exec(ctx, `INSERT INTO task_records(id,project_id,status,document,version,created_at,updated_at) VALUES($1,$2,'running',$3,1,$4,$4)`, task.id, task.project, doc, task.created); err != nil {
			t.Fatal(err)
		}
	}
	hash := make([]byte, 32)
	for _, q := range []struct {
		sql  string
		args []any
	}{
		{`INSERT INTO task_events(task_id,project_id,type,data) VALUES($1,$2,'task.updated',$3)`, []any{c, defaults.Project.ID, fmt.Sprintf(`{"task":{"id":%q,"title":"t"}}`, c)}},
		{`INSERT INTO task_events(task_id,project_id,type,data) VALUES($1,$2,'node.updated','{"node":{"id":"n"}}')`, []any{c, defaults.Project.ID}},
		{`INSERT INTO task_actions(actor_key,action_id,operation,task_id,body_hash,response) VALUES('m','create','createTask',$1,$2,$3)`, []any{b, hash, fmt.Sprintf(`{"task":{"id":%q},"nodes":[]}`, b)}},
		{`INSERT INTO task_actions(actor_key,action_id,operation,task_id,body_hash,response) VALUES('m','message','message',$1,$2,'{"messageId":"m1"}')`, []any{b, hash}},
	} {
		if _, err := d.Exec(ctx, q.sql, q.args...); err != nil {
			t.Fatal(err)
		}
	}
	if err := schema.MigrateTo(ctx, d, log, 11); err != nil {
		t.Fatal(err)
	}

	want := map[uuid.UUID]int64{a: 1, b: 2, c: 3, x: 1}
	for id, n := range want {
		var column, inDoc int64
		if err := d.QueryRow(ctx, `SELECT number, document->'$.view.task'->>'number' FROM task_records WHERE id=$1`, id).Scan(&column, &inDoc); err != nil || column != n || inDoc != n {
			t.Errorf("task %s number = %d (document %d), want %d: %v", id, column, inDoc, n, err)
		}
	}
	for project, n := range map[uuid.UUID]int64{defaults.Project.ID: 3, other.ID: 1, empty.ID: 0} {
		var last int64
		if err := d.QueryRow(ctx, `SELECT last_task_number FROM projects WHERE id=$1`, project).Scan(&last); err != nil || last != n {
			t.Errorf("project %s last_task_number = %d, want %d: %v", project, last, n, err)
		}
	}
	var event, node, created, message string
	if err := d.QueryRow(ctx, `SELECT data FROM task_events WHERE type='task.updated'`).Scan(&event); err != nil || event != fmt.Sprintf(`{"task":{"id":%q,"title":"t","number":3}}`, c) {
		t.Errorf("task.updated events should get the number: %s %v", event, err)
	}
	if err := d.QueryRow(ctx, `SELECT data FROM task_events WHERE type='node.updated'`).Scan(&node); err != nil || node != `{"node":{"id":"n"}}` {
		t.Errorf("other events should not change: %s %v", node, err)
	}
	if err := d.QueryRow(ctx, `SELECT response FROM task_actions WHERE action_id='create'`).Scan(&created); err != nil || created != fmt.Sprintf(`{"task":{"id":%q,"number":2},"nodes":[]}`, b) {
		t.Errorf("recorded task details should get the number: %s %v", created, err)
	}
	if err := d.QueryRow(ctx, `SELECT response FROM task_actions WHERE action_id='message'`).Scan(&message); err != nil || message != `{"messageId":"m1"}` {
		t.Errorf("responses without a task should not change: %s %v", message, err)
	}

	insert := func(number string) error {
		id := uuid.New()
		_, err := d.Exec(ctx, `INSERT INTO task_records(id,project_id,status,document,version) VALUES($1,$2,'running',$3,1)`, id, defaults.Project.ID,
			fmt.Sprintf(`{"view":{"task":{"id":%q,"status":"running","version":1%s}}}`, id, number))
		return err
	}
	if err := insert(""); err == nil || !strings.Contains(err.Error(), "NOT NULL constraint failed: task_records.number") {
		t.Errorf("a task without a number should be rejected: %v", err)
	}
	if err := insert(`,"number":0`); err == nil || !strings.Contains(err.Error(), "CHECK constraint failed: number > 0") {
		t.Errorf("number 0 should be rejected: %v", err)
	}
	if err := insert(`,"number":2`); !db.IsUniqueViolation(err, "task_records", "project_id", "number") {
		t.Errorf("a duplicate number in the same project should be rejected: %v", err)
	}
	if err := insert(`,"number":4`); err != nil {
		t.Errorf("a new number should be writable: %v", err)
	}
	if _, err := d.Exec(ctx, `UPDATE task_records SET document=json_set(document,'$.view.task.number',9) WHERE id=$1`, a); !db.IsRaise(err, "task_number_is_immutable") {
		t.Errorf("the number must not change: %v", err)
	}
	if _, err := d.Exec(ctx, `UPDATE task_records SET document=json_set(document,'$.view.task.title','renamed') WHERE id=$1`, a); err != nil {
		t.Errorf("changing other parts of the document should still work: %v", err)
	}
}

// v12 adds the pending handoff of a change of runtime (agent_sessions.handoff) and the run's selection and carried
// handoff (runs.selection, runs.context_handoff): existing sessions and runs read them as empty, and only JSON objects
// are accepted.
func TestContextHandoffMigration(t *testing.T) {
	ctx := context.Background()
	log := slog.New(slog.DiscardHandler)
	d, err := db.Open(ctx, db.Options{Dir: t.TempDir(), Logger: log})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { d.Close() })
	if err := schema.MigrateTo(ctx, d, log, 11); err != nil {
		t.Fatal(err)
	}
	st := store.New(d)
	defaults, err := st.EnsureDefaults(ctx, "o", "p")
	if err != nil {
		t.Fatal(err)
	}
	agent, err := oldAgent(ctx, d, defaults.Project.ID)
	if err != nil {
		t.Fatal(err)
	}
	// Version 11 data is written directly in SQL: the current store reads the new columns.
	runID := uuid.New()
	if _, err := d.Exec(ctx, `UPDATE agent_sessions SET session_file = '/s.jsonl', state = 'active' WHERE agent_id = $1`, agent.ID); err != nil {
		t.Fatal(err)
	}
	if _, err := d.Exec(ctx, `INSERT INTO runs (id, agent_id, user_message_id, config_version, priority, queue_seq, status, origin, queued_at, started_at, ended_at)
		VALUES ($1, $2, $3, 1, 1, 1, 'completed', 'console', now(), now(), now())`, runID, agent.ID, uuid.New()); err != nil {
		t.Fatal(err)
	}
	if err := schema.Migrate(ctx, d, log); err != nil {
		t.Fatal(err)
	}
	sess, err := st.GetAgentSession(ctx, agent.ID)
	if err != nil || sess.State != "active" || sess.SessionFile != "/s.jsonl" || sess.Handoff != nil {
		t.Fatalf("an existing session has no pending handoff: %+v %v", sess, err)
	}
	run, err := st.GetRun(ctx, runID)
	if err != nil || run.SelectionInfo() != nil || run.HandoffInfo() != nil {
		t.Fatalf("an existing run has no selection or handoff: %+v %v", run, err)
	}
	for _, q := range []string{
		`UPDATE agent_sessions SET handoff = '[1]' WHERE agent_id = $1`,
		`UPDATE runs SET selection = '"pi"' WHERE agent_id = $1`,
		`UPDATE runs SET context_handoff = '1' WHERE agent_id = $1`,
	} {
		if _, err := d.Exec(ctx, q, agent.ID); err == nil {
			t.Fatalf("a value that is not a JSON object must be rejected: %s", q)
		}
	}
}

// v14 rebuilds run_tool_events in events.db so a tool can be closed as no_result: every row written before stays as it
// was, in order, and states outside the four are still refused.
func TestToolNoResultMigration(t *testing.T) {
	ctx := context.Background()
	log := slog.New(slog.DiscardHandler)
	d, err := db.Open(ctx, db.Options{Dir: t.TempDir(), Logger: log})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { d.Close() })
	if err := schema.MigrateTo(ctx, d, log, 13); err != nil {
		t.Fatal(err)
	}
	insert := func(run uuid.UUID, seq int, state string) error {
		_, err := d.Exec(ctx, `INSERT INTO ev.run_tool_events (run_id, seq, tool_call_id, tool_name, state, at) VALUES ($1, $2, $3, 'execute', $4, $5)`,
			run, seq, fmt.Sprintf("call-%d", seq), state, int64(1700000000000+seq))
		return err
	}
	runs := []uuid.UUID{uuid.New(), uuid.New()}
	for i, state := range []string{"started", "succeeded", "started", "failed", "started"} {
		if err := insert(runs[i%2], i+1, state); err != nil {
			t.Fatal(err)
		}
	}
	if err := insert(runs[0], 99, "no_result"); err == nil {
		t.Fatal("version 13 refuses no_result")
	}
	dump := func() string {
		rows, err := d.Query(ctx, `SELECT run_id || ':' || seq || ':' || tool_call_id || ':' || tool_name || ':' || state || ':' || at FROM ev.run_tool_events ORDER BY run_id, seq`)
		if err != nil {
			t.Fatal(err)
		}
		var out []string
		var row string
		if _, err := db.ForEachRow(rows, []any{&row}, func() error { out = append(out, row); return nil }); err != nil {
			t.Fatal(err)
		}
		return strings.Join(out, "\n")
	}
	before := dump()
	if err := schema.Migrate(ctx, d, log); err != nil {
		t.Fatal(err)
	}
	if after := dump(); after != before || strings.Count(after, "\n") != 4 {
		t.Fatalf("rows changed:\n%s\nwant:\n%s", after, before)
	}
	if err := insert(runs[0], 6, "no_result"); err != nil {
		t.Fatalf("no_result is accepted: %v", err)
	}
	if err := insert(runs[0], 7, "lost"); err == nil {
		t.Fatal("an unknown state is refused")
	}
	if ti, ok := tables(t, d)["run_tool_events"]; !ok || ti.schema != db.EventsSchema || !ti.strict {
		t.Fatalf("run_tool_events stays a STRICT table in events.db: %+v", ti)
	}
}

// v16 lets a run come from the runtime's own follow-up after background work ended (origin background, end reason
// merged_into_reply) and keeps background tasks in a table of their own, removed with the run or task turn that started
// them; existing runs and their messages are kept.
func TestBackgroundTasksMigration(t *testing.T) {
	ctx := context.Background()
	log := slog.New(slog.DiscardHandler)
	d, err := db.Open(ctx, db.Options{Dir: t.TempDir(), Logger: log})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { d.Close() })
	if err := schema.MigrateTo(ctx, d, log, 15); err != nil {
		t.Fatal(err)
	}
	st := store.New(d)
	defaults, err := st.EnsureDefaults(ctx, "o", "p")
	if err != nil {
		t.Fatal(err)
	}
	agent, err := oldAgent(ctx, d, defaults.Project.ID)
	if err != nil {
		t.Fatal(err)
	}
	runID, userID := uuid.New(), uuid.New()
	selection := `{"runtime":"claude-code","provider":"claude-code","modelId":"m","thinkingLevel":null}`
	if _, err := d.Exec(ctx, `INSERT INTO runs (id, agent_id, user_message_id, config_version, priority, queue_seq, status, origin, queued_at, started_at, ended_at, end_reason, selection)
		VALUES ($1, $2, $3, 1, 1, 1, 'interrupted', 'console', now(), now(), now(), 'user_stopped', $4)`, runID, agent.ID, userID, selection); err != nil {
		t.Fatal(err)
	}
	if _, err := d.Exec(ctx, `INSERT INTO conversation_messages (id, agent_id, seq, role, text, run_id, session_epoch) VALUES ($1, $2, 1, 'user', 'hi', $3, 1)`, userID, agent.ID, runID); err != nil {
		t.Fatal(err)
	}
	if _, err := d.Exec(ctx, `INSERT INTO runs (id, agent_id, user_message_id, config_version, priority, queue_seq, status, origin) VALUES ($1, $2, $3, 1, 0, 2, 'queued', 'background')`, uuid.New(), agent.ID, uuid.New()); err == nil {
		t.Fatal("version 15 refuses origin background")
	}
	if err := schema.Migrate(ctx, d, log); err != nil {
		t.Fatal(err)
	}
	got, err := st.GetRun(ctx, runID)
	if err != nil || got.Status != "interrupted" || got.EndReason != "user_stopped" || got.UserMessageID != userID || got.Selection == nil {
		t.Fatalf("the run should be kept: %+v %v", got, err)
	}
	follow := uuid.New()
	if _, err := d.Exec(ctx, `INSERT INTO runs (id, agent_id, user_message_id, config_version, priority, queue_seq, status, origin, end_reason, ended_at) VALUES ($1, $2, $3, 1, 0, 2, 'interrupted', 'background', 'merged_into_reply', now())`, follow, agent.ID, uuid.New()); err != nil {
		t.Fatalf("origin background and end reason merged_into_reply are accepted: %v", err)
	}
	insertTask := func(id uuid.UUID, run any, status string, ended any) error {
		_, err := d.Exec(ctx, `INSERT INTO background_tasks (id, agent_id, run_id, native_id, runtime, kind, label, started_at, status, ended_at, follow_up_run_id)
			VALUES ($1, $2, $3, 'b1', 'claude-code', 'command', 'sleep 20', now(), $4, $5, $6)`, id, agent.ID, run, status, ended, follow)
		return err
	}
	task := uuid.New()
	if err := insertTask(task, runID, "completed", int64(1700000000000)); err != nil {
		t.Fatal(err)
	}
	if err := insertTask(uuid.New(), nil, "running", nil); err == nil {
		t.Fatal("a background task belongs to a run or a task turn")
	}
	if err := insertTask(uuid.New(), runID, "running", int64(1700000000000)); err == nil {
		t.Fatal("a running task has no end")
	}
	if err := insertTask(uuid.New(), runID, "lost", int64(1700000000000)); err == nil {
		t.Fatal("an unknown status is refused")
	}
	if _, err := d.Exec(ctx, `DELETE FROM runs WHERE id = $1`, follow); err != nil {
		t.Fatal(err)
	}
	var followed *string
	if err := d.QueryRow(ctx, `SELECT follow_up_run_id FROM background_tasks WHERE id = $1`, task).Scan(&followed); err != nil || followed != nil {
		t.Fatalf("deleting the follow-up run clears the link: %v %v", followed, err)
	}
	if _, err := d.Exec(ctx, `DELETE FROM conversation_messages WHERE run_id = $1`, runID); err != nil {
		t.Fatal(err)
	}
	if _, err := d.Exec(ctx, `DELETE FROM runs WHERE id = $1`, runID); err != nil {
		t.Fatal(err)
	}
	var n int
	if err := d.QueryRow(ctx, `SELECT count(*) FROM background_tasks`).Scan(&n); err != nil || n != 0 {
		t.Fatalf("a run's background tasks go with it: %d %v", n, err)
	}
	rows, err := d.Query(ctx, "PRAGMA foreign_key_check")
	if err != nil {
		t.Fatal(err)
	}
	defer rows.Close()
	if rows.Next() {
		t.Fatal("there should be no foreign key errors after the migration")
	}
}

// oldAgent creates an Agent and its session row the way any schema version takes them (today's store reads columns an
// older schema lacks).
// oldProject writes a project the way older schemas hold one (the store writes columns they do not have yet).
func oldProject(ctx context.Context, d *db.DB, orgID uuid.UUID, name string) (struct{ ID uuid.UUID }, error) {
	p := struct{ ID uuid.UUID }{ID: uuid.Must(uuid.NewV7())}
	_, err := d.Exec(ctx, `INSERT INTO projects (id, organization_id, name) VALUES ($1, $2, $3)`, p.ID, orgID, name)
	return p, err
}

func oldAgent(ctx context.Context, d *db.DB, projectID uuid.UUID) (struct{ ID uuid.UUID }, error) {
	a := struct{ ID uuid.UUID }{ID: uuid.Must(uuid.NewV7())}
	if _, err := d.Exec(ctx, `INSERT INTO agents (id, project_id, name, model_provider, model_id, prompt) VALUES ($1, $2, 'a', 'anthropic', 'm', '')`, a.ID, projectID); err != nil {
		return a, err
	}
	_, err := d.Exec(ctx, `INSERT INTO agent_sessions (agent_id) VALUES ($1)`, a.ID)
	return a, err
}

// TestDeviceSessionsMigration: migration 19 adds the remote door setting (one row, off, no port) and device sessions
// that keep only a 32-byte hash and a 1–64 character name.
func TestDeviceSessionsMigration(t *testing.T) {
	ctx := context.Background()
	log := slog.New(slog.DiscardHandler)
	d, err := db.Open(ctx, db.Options{Dir: t.TempDir(), Logger: log})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { d.Close() })
	if err := schema.MigrateTo(ctx, d, log, 18); err != nil {
		t.Fatal(err)
	}
	if _, err := d.Exec(ctx, `SELECT 1 FROM device_sessions`); err == nil {
		t.Fatal("version 18 has no device sessions")
	}
	if err := schema.Migrate(ctx, d, log); err != nil {
		t.Fatal(err)
	}
	var enabled bool
	var port, picked *int64
	if err := d.QueryRow(ctx, `SELECT enabled, port, picked_port FROM remote_access_settings WHERE singleton`).Scan(&enabled, &port, &picked); err != nil || enabled || port != nil || picked != nil {
		t.Fatalf("the remote door starts off with no port: %v %v %v %v", enabled, port, picked, err)
	}
	if _, err := d.Exec(ctx, `UPDATE remote_access_settings SET port = 70000`); err == nil {
		t.Fatal("a port above 65535 is refused")
	}
	insert := func(name string, hash []byte) error {
		_, err := d.Exec(ctx, `INSERT INTO device_sessions (id, name, secret_hash, created_at, last_seen_at) VALUES ($1, $2, $3, now(), now())`,
			uuid.New(), name, hash)
		return err
	}
	if err := insert("iPhone · Safari", make([]byte, 32)); err != nil {
		t.Fatal(err)
	}
	if err := insert("", make([]byte, 32)); err == nil {
		t.Fatal("an empty name is refused")
	}
	if err := insert(strings.Repeat("x", 65), make([]byte, 32)); err == nil {
		t.Fatal("a name over 64 characters is refused")
	}
	if err := insert("phone", make([]byte, 16)); err == nil {
		t.Fatal("only a 32-byte hash is kept")
	}
}

// TestTerminalMigration: migration 29 adds the terminal switch (off), the usage record, and how each device paired:
// devices paired before it read as paired with a code and not allowed to use the terminal.
func TestTerminalMigration(t *testing.T) {
	ctx := context.Background()
	log := slog.New(slog.DiscardHandler)
	d, err := db.Open(ctx, db.Options{Dir: t.TempDir(), Logger: log})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { d.Close() })
	if err := schema.MigrateTo(ctx, d, log, 28); err != nil {
		t.Fatal(err)
	}
	old := uuid.New()
	if _, err := d.Exec(ctx, `INSERT INTO device_sessions (id, name, secret_hash, created_at, last_seen_at) VALUES ($1, 'phone', $2, now(), now())`,
		old, make([]byte, 32)); err != nil {
		t.Fatal(err)
	}
	if err := schema.Migrate(ctx, d, log); err != nil {
		t.Fatal(err)
	}
	var enabled bool
	if err := d.QueryRow(ctx, `SELECT enabled FROM terminal_settings WHERE singleton`).Scan(&enabled); err != nil || enabled {
		t.Fatalf("the terminal starts off: %v %v", enabled, err)
	}
	var via string
	var account *string
	var allowed bool
	if err := d.QueryRow(ctx, `SELECT paired_via, paired_account_id, terminal_allowed FROM device_sessions WHERE id = $1`, old).Scan(&via, &account, &allowed); err != nil ||
		via != "code" || account != nil || allowed {
		t.Fatalf("an earlier device reads as paired with a code, not allowed: %q %v %v %v", via, account, allowed, err)
	}
	if _, err := d.Exec(ctx, `UPDATE device_sessions SET paired_via = 'other'`); err == nil {
		t.Fatal("only account or code")
	}
	if _, err := d.Exec(ctx, `INSERT INTO terminal_usage (id, at, kind) VALUES ($1, now(), 'typed')`, uuid.New()); err == nil {
		t.Fatal("only the known kinds")
	}
	if _, err := d.Exec(ctx, `INSERT INTO terminal_usage (id, at, kind, by_kind, terminal_id, terminal_number) VALUES ($1, now(), 'opened', 'computer', $2, 1)`,
		uuid.New(), uuid.New()); err != nil {
		t.Fatal(err)
	}
}

// TestPluginsPlatformOnlyMigration: migration 20, on rows shaped as version 19 wrote them, drops the plugin grants
// (the plugin and its project enablement stay), the plugin versions' model providers (the version stays), and the
// extension dialogs: a dialog still open expires without a notice, one already answered keeps its answer, and an
// ordinary open question is untouched. Login errors only plugin providers had read as auth_unavailable.
func TestPluginsPlatformOnlyMigration(t *testing.T) {
	ctx := context.Background()
	log := slog.New(slog.DiscardHandler)
	d, err := db.Open(ctx, db.Options{Dir: t.TempDir(), Logger: log})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { d.Close() })
	if err := schema.MigrateTo(ctx, d, log, 19); err != nil {
		t.Fatal(err)
	}
	raw := rawConn(t, d)
	manifest := `{"id":"grokish","name":"pi-grokish","version":"0.1.0","components":{"agentExtensions":1,"skills":[],"mcpServers":[],"bin":[],"platform":true},"extensions":["./index.ts"],"platform":"./p.ts"}`
	insertDummy(t, raw, "plugins", map[string]any{"id": "grokish", "manifest": manifest, "source": `{"kind":"local","location":"/x"}`})
	insertDummy(t, raw, "plugin_versions", map[string]any{"plugin_id": "grokish", "version": "0.1.0", "manifest": manifest,
		"providers": `{"providers":[{"id":"grok-cli","oauth":true}],"errors":[]}`, "provider_state": `{"grok-cli":{"paths":[".pi/grok-cli"]}}`})
	agent, project := uuid.NewString(), uuid.NewString()
	insertDummy(t, raw, "project_plugins", map[string]any{"project_id": project, "plugin_id": "grokish", "enabled": 1})
	insertDummy(t, raw, "agent_plugin_grants", map[string]any{"agent_id": agent, "plugin_id": "grokish", "account_ids": "[]"})
	questions := map[string]string{"open dialog": uuid.NewString(), "answered dialog": uuid.NewString(), "ordinary": uuid.NewString()}
	for name, id := range questions {
		state := "open"
		if name == "answered dialog" {
			state = "answered"
		}
		insertDummy(t, raw, "inbox_questions", map[string]any{"message_id": id, "options": `["a","b"]`, "state": state, "expires_at": time.Now().Add(time.Hour).UnixMicro()})
		if name != "ordinary" {
			insertDummy(t, raw, "extension_dialogs", map[string]any{"question_message_id": id, "run_id": uuid.NewString(), "request_id": "r", "method": "select"})
		}
	}
	insertDummy(t, raw, "model_auth_operations", map[string]any{"id": uuid.NewString(), "agent_id": agent, "provider": "grok-cli", "status": "failed", "error_code": "plugin_unavailable", "completed_at": 1})
	insertDummy(t, raw, "project_model_auth_operations", map[string]any{"id": uuid.NewString(), "project_id": project, "provider": "grok-cli", "status": "failed", "error_code": "extension_load_failed", "completed_at": 1})
	insertDummy(t, raw, "model_auth_operations", map[string]any{"id": uuid.NewString(), "agent_id": agent, "provider": "openai-codex", "status": "failed", "error_code": "auth_timeout", "completed_at": 1})

	// Only up to 20: migration 26 drops the login operation tables.
	if err := schema.MigrateTo(ctx, d, log, 20); err != nil {
		t.Fatal(err)
	}
	for _, table := range []string{"agent_plugin_grants", "extension_dialogs"} {
		if _, err := d.Exec(ctx, `SELECT 1 FROM `+table); err == nil {
			t.Fatalf("%s should be dropped", table)
		}
	}
	var cols []string
	rows, err := d.Query(ctx, `SELECT name FROM pragma_table_info('plugin_versions') ORDER BY cid`)
	if err != nil {
		t.Fatal(err)
	}
	for rows.Next() {
		var c string
		_ = rows.Scan(&c)
		cols = append(cols, c)
	}
	rows.Close()
	if slices.Contains(cols, "providers") || slices.Contains(cols, "providers_error") || slices.Contains(cols, "provider_state") || !slices.Contains(cols, "manifest") {
		t.Fatalf("plugin_versions columns: %v", cols)
	}
	var plugins, versions, enabled int
	if err := d.QueryRow(ctx, `SELECT (SELECT count(*) FROM plugins), (SELECT count(*) FROM plugin_versions), (SELECT count(*) FROM project_plugins WHERE enabled)`).Scan(&plugins, &versions, &enabled); err != nil || plugins != 1 || versions != 1 || enabled != 1 {
		t.Fatalf("the plugin, its version and its enablement stay: %d %d %d %v", plugins, versions, enabled, err)
	}
	for name, want := range map[string]string{"open dialog": "expired/run_ended/skipped", "answered dialog": "answered//none", "ordinary": "open//none"} {
		var got string
		if err := d.QueryRow(ctx, `SELECT state || '/' || coalesce(expired_reason, '') || '/' || notice_state FROM inbox_questions WHERE message_id = $1`, questions[name]).Scan(&got); err != nil || got != want {
			t.Fatalf("%s: %q %v, want %q", name, got, err, want)
		}
	}
	var codes []string
	rows, err = d.Query(ctx, `SELECT error_code FROM model_auth_operations UNION ALL SELECT error_code FROM project_model_auth_operations ORDER BY 1`)
	if err != nil {
		t.Fatal(err)
	}
	for rows.Next() {
		var c string
		_ = rows.Scan(&c)
		codes = append(codes, c)
	}
	rows.Close()
	if !slices.Equal(codes, []string{"auth_timeout", "auth_unavailable", "auth_unavailable"}) {
		t.Fatalf("login error codes: %v", codes)
	}
}

// TestUsageCallsMigration: migration 21 adds to usage records how many model calls each covers and the sum of their
// context. Rows written before have neither (their token counts stay as they were); a new row has both or neither, and
// neither may be negative.
func TestUsageCallsMigration(t *testing.T) {
	ctx := context.Background()
	log := slog.New(slog.DiscardHandler)
	d, err := db.Open(ctx, db.Options{Dir: t.TempDir(), Logger: log})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { d.Close() })
	if err := schema.MigrateTo(ctx, d, log, 20); err != nil {
		t.Fatal(err)
	}
	st := store.New(d)
	defaults, err := st.EnsureDefaults(ctx, "o", "p")
	if err != nil {
		t.Fatal(err)
	}
	agent, err := oldAgent(ctx, d, defaults.Project.ID)
	if err != nil {
		t.Fatal(err)
	}
	old := uuid.Must(uuid.NewV7())
	if _, err := d.Exec(ctx, `INSERT INTO usage_records (id, agent_id, kind, provider, model, input, output, cache_read, cache_write)
		VALUES ($1, $2, 'assistant', 'claude-code', 'claude-x', 8, 433, 88142, 15196)`, old, agent.ID); err != nil {
		t.Fatal(err)
	}
	if err := schema.Migrate(ctx, d, log); err != nil {
		t.Fatal(err)
	}
	var calls, callContext *int64
	var total int64
	if err := d.QueryRow(ctx, `SELECT calls, call_context, total FROM usage_records WHERE id = $1`, old).Scan(&calls, &callContext, &total); err != nil ||
		calls != nil || callContext != nil || total != 8+433+88142+15196 {
		t.Fatalf("a row from before has no call count and keeps its tokens: %v %v %d %v", calls, callContext, total, err)
	}
	insert := func(calls, callContext any) error {
		_, err := d.Exec(ctx, `INSERT INTO usage_records (id, agent_id, kind, input, calls, call_context) VALUES ($1, $2, 'assistant', 1, $3, $4)`,
			uuid.Must(uuid.NewV7()), agent.ID, calls, callContext)
		return err
	}
	if err := insert(4, 103346); err != nil {
		t.Fatal(err)
	}
	if err := insert(0, 0); err != nil {
		t.Fatalf("a record that covers none of the session's calls: %v", err)
	}
	for _, c := range [][2]any{{4, nil}, {nil, 10}, {-1, 0}, {1, -1}} {
		if err := insert(c[0], c[1]); err == nil {
			t.Fatalf("calls %v with context %v should be refused", c[0], c[1])
		}
	}
}

// TestChromeAccessMigration: migration 22 adds the Agent's Chrome access, off for every Agent from before; it is 0 or 1.
func TestChromeAccessMigration(t *testing.T) {
	ctx := context.Background()
	log := slog.New(slog.DiscardHandler)
	d, err := db.Open(ctx, db.Options{Dir: t.TempDir(), Logger: log})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { d.Close() })
	if err := schema.MigrateTo(ctx, d, log, 21); err != nil {
		t.Fatal(err)
	}
	st := store.New(d)
	defaults, err := st.EnsureDefaults(ctx, "o", "p")
	if err != nil {
		t.Fatal(err)
	}
	agent, err := oldAgent(ctx, d, defaults.Project.ID)
	if err != nil {
		t.Fatal(err)
	}
	if err := schema.Migrate(ctx, d, log); err != nil {
		t.Fatal(err)
	}
	var chrome int
	if err := d.QueryRow(ctx, `SELECT chrome_access FROM agents WHERE id = $1`, agent.ID).Scan(&chrome); err != nil || chrome != 0 {
		t.Fatalf("an Agent from before has no Chrome access: %d %v", chrome, err)
	}
	if _, err := d.Exec(ctx, `UPDATE agents SET chrome_access = 2 WHERE id = $1`, agent.ID); err == nil {
		t.Fatal("chrome_access is 0 or 1")
	}
}

// TestTaskNumberCounterMigration: migration 23 replaces the per-project counters with one counter for the instance
// (sequences 'task_records.number'), set to the highest number any project ever gave: the counters remember deleted
// tasks, and deleted projects count too. Existing numbers do not change. Rolling back gives every project a counter at
// the instance's, so no project gives a number again.
func TestTaskNumberCounterMigration(t *testing.T) {
	cases := []struct {
		name    string
		live    int64 // the counter of the project whose tasks 3..live were deleted
		deleted int64 // the counter of a deleted project
		want    int64
	}{
		{"a project with deleted tasks is highest", 9, 6, 9},
		{"a deleted project is highest", 4, 12, 12},
	}
	for _, c := range cases {
		t.Run(c.name, func(t *testing.T) {
			ctx := context.Background()
			log := slog.New(slog.DiscardHandler)
			d, err := db.Open(ctx, db.Options{Dir: t.TempDir(), Logger: log})
			if err != nil {
				t.Fatal(err)
			}
			t.Cleanup(func() { d.Close() })
			if err := schema.MigrateTo(ctx, d, log, 22); err != nil {
				t.Fatal(err)
			}
			st := store.New(d)
			defaults, err := st.EnsureDefaults(ctx, "o", "p")
			if err != nil {
				t.Fatal(err)
			}
			project := func(name string) uuid.UUID {
				t.Helper()
				p, err := oldProject(ctx, d, defaults.Organization.ID, name)
				if err != nil {
					t.Fatal(err)
				}
				return p.ID
			}
			trimmed, gone, empty := project("Trimmed"), project("Gone"), project("No tasks")
			// Version 22 data is written directly in SQL: the default project has tasks 1..3, the trimmed project keeps
			// tasks 1 and 2 of the c.live it gave, and the deleted project keeps task 1 of the c.deleted it gave.
			numbers := map[uuid.UUID]int64{}
			for _, task := range []struct {
				project uuid.UUID
				number  int64
			}{{defaults.Project.ID, 1}, {defaults.Project.ID, 2}, {defaults.Project.ID, 3}, {trimmed, 1}, {trimmed, 2}, {gone, 1}} {
				id := uuid.New()
				doc := fmt.Sprintf(`{"view":{"task":{"id":%q,"number":%d,"status":"running","version":1}}}`, id, task.number)
				if _, err := d.Exec(ctx, `INSERT INTO task_records(id,project_id,status,document,version) VALUES($1,$2,'running',$3,1)`, id, task.project, doc); err != nil {
					t.Fatal(err)
				}
				numbers[id] = task.number
			}
			for _, q := range []struct {
				sql  string
				args []any
			}{
				{`UPDATE projects SET last_task_number=3 WHERE id=$1`, []any{defaults.Project.ID}},
				{`UPDATE projects SET last_task_number=$2 WHERE id=$1`, []any{trimmed, c.live}},
				{`UPDATE projects SET last_task_number=$2, deleted_at=now() WHERE id=$1`, []any{gone, c.deleted}},
			} {
				if _, err := d.Exec(ctx, q.sql, q.args...); err != nil {
					t.Fatal(err)
				}
			}

			if err := schema.Migrate(ctx, d, log); err != nil {
				t.Fatal(err)
			}
			var counter int64
			if err := d.QueryRow(ctx, `SELECT value FROM sequences WHERE name='task_records.number'`).Scan(&counter); err != nil || counter != c.want {
				t.Fatalf("instance counter = %d, want %d: %v", counter, c.want, err)
			}
			if _, err := d.Exec(ctx, `SELECT last_task_number FROM projects`); err == nil {
				t.Error("the per-project counters should be gone")
			}
			for id, n := range numbers {
				var number int64
				if err := d.QueryRow(ctx, `SELECT number FROM task_records WHERE id=$1`, id).Scan(&number); err != nil || number != n {
					t.Errorf("task %s number = %d, want it unchanged at %d: %v", id, number, n, err)
				}
			}

			if err := schema.MigrateDownTo(ctx, d, log, 22); err != nil {
				t.Fatal(err)
			}
			for _, p := range []uuid.UUID{defaults.Project.ID, trimmed, gone, empty} {
				var last int64
				if err := d.QueryRow(ctx, `SELECT last_task_number FROM projects WHERE id=$1`, p).Scan(&last); err != nil || last != c.want {
					t.Errorf("project %s last_task_number = %d after rolling back, want %d: %v", p, last, c.want, err)
				}
			}
			var left int
			if err := d.QueryRow(ctx, `SELECT count(*) FROM sequences WHERE name='task_records.number'`).Scan(&left); err != nil || left != 0 {
				t.Errorf("the instance counter should be gone after rolling back: %d %v", left, err)
			}
		})
	}
}

// v24 gives the reasons the platform wrote before reason codes the code their text tells (in English, or in the
// Chinese the server wrote before), on the task and on each of its nodes; an Agent's own words, and texts that cannot be
// told apart, stay without one, and nothing else in the document changes. Rolling back removes the codes.
func TestTaskReasonCodeMigration(t *testing.T) {
	ctx := context.Background()
	log := slog.New(slog.DiscardHandler)
	d, err := db.Open(ctx, db.Options{Dir: t.TempDir(), Logger: log})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { d.Close() })
	if err := schema.MigrateTo(ctx, d, log, 23); err != nil {
		t.Fatal(err)
	}
	st := store.New(d)
	defaults, err := st.EnsureDefaults(ctx, "o", "p")
	if err != nil {
		t.Fatal(err)
	}
	// check-english: zh (the Chinese reasons the server wrote before 2026-11-16 are matched as stored)
	reasons := []struct{ text, code string }{
		{"The node's turn ended without submitting a result or leaving an open question.", "turn_ended_without_result"},
		{"节点轮次结束但未提交结果，也没有等待中的问题", "turn_ended_without_result"}, // check-english: zh (old stored text)
		{"The resumed turn has no valid submission of its own. The existing output is kept, but the node does not advance.", "resumed_turn_without_submission"},
		{"The task reached its limit of node visits.", "visit_limit_reached"},
		{"任务节点访问次数达到上限", "visit_limit_reached"}, // check-english: zh (old stored text)
		{"The node was running when the server restarted. Retry the current node or cancel the task.", "server_restarted"},
		{"Stopped by a person.", "stopped_by_person"},
		{"已被人停止", "stopped_by_person"}, // check-english: zh (old stored text)
		{"This step's CLI session was lost: its session file, or the CLI's own record of the session, no longer exists. Retry starts the step in a new session.", "session_lost"},
		{"The node run ended abnormally. Any submitted result is kept, but the task does not advance.", "run_failed"},
		{"edgeId: This edge has reached its maxTraversals limit.", "exit_not_allowed"},
		{"Could not prepare the task fork or its directories.", "preparation_failed"},
		{"Could not create the task's worktree: fatal: a branch named 'task/x' already exists", "workspace_failed"},
		{"Could not copy the task's folder for the branch: disk full", "workspace_failed"},
		{"Plugin gate blocked the node from starting: needs human approval", "plugin_blocked"},
		{"插件 gate 阻止节点开始：没有说明原因", "plugin_blocked"}, // check-english: zh (old stored text)
		{"The deploy key is missing; a person has to add it.", ""},
		{"Stopped by a person. Then I gave up.", ""},
	}
	ids := make([]uuid.UUID, len(reasons))
	for i, r := range reasons {
		ids[i] = uuid.New()
		reason, _ := json.Marshal(r.text)
		doc := fmt.Sprintf(`{"view":{"task":{"id":%q,"number":%d,"status":"blocked","version":1,"reason":%s},"nodes":[`+
			`{"id":"a","status":"completed","reason":null},{"id":"b","status":"blocked","reason":%s,"output":{"x":1}},{"id":"c","status":"queued"}]}}`,
			ids[i], i+1, reason, reason)
		if _, err := d.Exec(ctx, `INSERT INTO task_records(id,project_id,status,document,version) VALUES($1,$2,'blocked',$3,1)`, ids[i], defaults.Project.ID, doc); err != nil {
			t.Fatal(err)
		}
	}
	plain := uuid.New()
	plainDoc := fmt.Sprintf(`{"view":{"task":{"id":%q,"number":99,"status":"running","version":1,"reason":null},"nodes":[{"id":"a","status":"running"}]}}`, plain)
	if _, err := d.Exec(ctx, `INSERT INTO task_records(id,project_id,status,document,version) VALUES($1,$2,'running',$3,1)`, plain, defaults.Project.ID, plainDoc); err != nil {
		t.Fatal(err)
	}
	if err := schema.Migrate(ctx, d, log); err != nil {
		t.Fatal(err)
	}
	for i, r := range reasons {
		var raw string
		if err := d.QueryRow(ctx, `SELECT document FROM task_records WHERE id=$1`, ids[i]).Scan(&raw); err != nil {
			t.Fatal(err)
		}
		var doc struct {
			View struct {
				Task  map[string]any   `json:"task"`
				Nodes []map[string]any `json:"nodes"`
			} `json:"view"`
		}
		if err := json.Unmarshal([]byte(raw), &doc); err != nil {
			t.Fatal(err)
		}
		want := any(r.code)
		if r.code == "" {
			want = nil
		}
		if got := doc.View.Task["reasonCode"]; got != want || doc.View.Task["reason"] != r.text {
			t.Errorf("%q: task code %v, want %v (reason %v)", r.text, got, want, doc.View.Task["reason"])
		}
		if len(doc.View.Nodes) != 3 || doc.View.Nodes[0]["id"] != "a" || doc.View.Nodes[1]["id"] != "b" || doc.View.Nodes[2]["id"] != "c" {
			t.Fatalf("%q: the nodes keep their order: %s", r.text, raw)
		}
		if got := doc.View.Nodes[1]["reasonCode"]; got != want || doc.View.Nodes[1]["reason"] != r.text || doc.View.Nodes[1]["output"].(map[string]any)["x"] != float64(1) {
			t.Errorf("%q: node code %v, want %v: %s", r.text, got, want, raw)
		}
		for _, n := range []map[string]any{doc.View.Nodes[0], doc.View.Nodes[2]} {
			if _, ok := n["reasonCode"]; ok {
				t.Errorf("%q: a node without a platform reason gets no code: %s", r.text, raw)
			}
		}
	}
	var after string
	if err := d.QueryRow(ctx, `SELECT document FROM task_records WHERE id=$1`, plain).Scan(&after); err != nil || after != plainDoc {
		t.Errorf("a task without a reason is unchanged: %s %v", after, err)
	}

	if err := schema.MigrateDownTo(ctx, d, log, 23); err != nil {
		t.Fatal(err)
	}
	var coded int
	if err := d.QueryRow(ctx, `SELECT count(*) FROM task_records t WHERE json_type(t.document,'$.view.task.reasonCode') IS NOT NULL
		OR EXISTS(SELECT 1 FROM json_each(t.document,'$.view.nodes') n WHERE json_type(n.value,'$.reasonCode') IS NOT NULL)`).Scan(&coded); err != nil || coded != 0 {
		t.Errorf("rolling back leaves %d documents with codes: %v", coded, err)
	}
	var reason string
	if err := d.QueryRow(ctx, `SELECT document->'$.view.nodes[1]'->>'reason' FROM task_records WHERE id=$1`, ids[0]).Scan(&reason); err != nil || reason != reasons[0].text {
		t.Errorf("rolling back keeps the reasons: %q %v", reason, err)
	}
}

// TestRestartVersionMigration: migration 25 adds the Agent's restart version, equal to its config version for every
// Agent from before (each of their changes needed a restart then).
func TestRestartVersionMigration(t *testing.T) {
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
	agent, err := oldAgent(ctx, d, defaults.Project.ID)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := d.Exec(ctx, `UPDATE agents SET config_version = 7 WHERE id = $1`, agent.ID); err != nil {
		t.Fatal(err)
	}
	if err := schema.Migrate(ctx, d, log); err != nil {
		t.Fatal(err)
	}
	var restart int64
	if err := d.QueryRow(ctx, `SELECT restart_version FROM agents WHERE id = $1`, agent.ID).Scan(&restart); err != nil || restart != 7 {
		t.Fatalf("an Agent from before restarts at its config version: %d %v", restart, err)
	}
	if err := schema.MigrateDownTo(ctx, d, log, 24); err != nil {
		t.Fatal(err)
	}
	if _, err := d.Exec(ctx, `SELECT restart_version FROM agents`); err == nil {
		t.Fatal("rolling back removes restart_version")
	}
}

// TestSidebarOrderMigration: migration 33 gives the projects and Agents that exist the order their lists had until
// then (projects: the default project first, then by name ignoring case; Agents by creation time, per project and on
// the platform), so nothing moves on upgrade; a project or Agent created afterwards comes last. Rolling back removes
// the places.
func TestSidebarOrderMigration(t *testing.T) {
	ctx := context.Background()
	log := slog.New(slog.DiscardHandler)
	d, err := db.Open(ctx, db.Options{Dir: t.TempDir(), Logger: log})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { d.Close() })
	if err := schema.MigrateTo(ctx, d, log, 32); err != nil {
		t.Fatal(err)
	}
	st := store.New(d)
	defaults, err := st.EnsureDefaults(ctx, "o", "Default")
	if err != nil {
		t.Fatal(err)
	}
	org := defaults.Organization.ID
	project := func(name string, deleted bool) uuid.UUID {
		id := uuid.Must(uuid.NewV7())
		if _, err := d.Exec(ctx, `INSERT INTO projects (id, organization_id, name, deleted_at) VALUES ($1, $2, $3, CASE WHEN $4 THEN now() END)`, id, org, name, deleted); err != nil {
			t.Fatal(err)
		}
		return id
	}
	zeta := project("Zeta", false)
	project("beta", false)
	project("Gone", true)
	project("Alpha", false)
	var now int64
	if err := d.QueryRow(ctx, `SELECT now()`).Scan(&now); err != nil {
		t.Fatal(err)
	}
	// Agents written out of creation order, so the order can only come from created_at.
	agent := func(projectID *uuid.UUID, name string, age int64) uuid.UUID {
		id := uuid.Must(uuid.NewV7())
		if _, err := d.Exec(ctx, `INSERT INTO agents (id, project_id, name, model_provider, model_id, created_at) VALUES ($1, $2, $3, 'anthropic', 'm', $4)`,
			id, projectID, name, now-age); err != nil {
			t.Fatal(err)
		}
		if _, err := d.Exec(ctx, `INSERT INTO agent_sessions (agent_id) VALUES ($1)`, id); err != nil {
			t.Fatal(err)
		}
		return id
	}
	newer := agent(&zeta, "Newer", 1000)
	older := agent(&zeta, "Older", 3000)
	middle := agent(&zeta, "Middle", 2000)
	platNewer := agent(nil, "Plat newer", 1000)
	platOlder := agent(nil, "Plat older", 5000)
	if err := schema.Migrate(ctx, d, log); err != nil {
		t.Fatal(err)
	}

	ps, err := st.ListProjects(ctx, org)
	if err != nil {
		t.Fatal(err)
	}
	var names []string
	for _, p := range ps {
		names = append(names, p.Name)
	}
	if want := []string{"Default", "Alpha", "beta", "Zeta"}; !slices.Equal(names, want) {
		t.Fatalf("projects after the migration: %v, want %v", names, want)
	}
	agentIDs := func(scope store.Scope) []uuid.UUID {
		items, err := st.ListAgents(ctx, scope)
		if err != nil {
			t.Fatal(err)
		}
		var ids []uuid.UUID
		for _, it := range items {
			ids = append(ids, it.ID)
		}
		return ids
	}
	if got, want := agentIDs(store.ProjectScope(zeta)), []uuid.UUID{older, middle, newer}; !slices.Equal(got, want) {
		t.Fatalf("project Agents after the migration: %v, want %v", got, want)
	}
	if got, want := agentIDs(store.PlatformScope()), []uuid.UUID{platOlder, platNewer}; !slices.Equal(got, want) {
		t.Fatalf("platform Agents after the migration: %v, want %v", got, want)
	}

	// Created afterwards: last, whatever the name.
	aaa, err := st.CreateProject(ctx, org, "Aaa")
	if err != nil {
		t.Fatal(err)
	}
	if ps, err = st.ListProjects(ctx, org); err != nil || ps[len(ps)-1].ID != aaa.ID {
		t.Fatalf("a new project comes last: %v %v", ps, err)
	}
	first, err := st.CreateAgent(ctx, store.ProjectScope(zeta), "Aaa", "anthropic", "m", "")
	if err != nil {
		t.Fatal(err)
	}
	if got, want := agentIDs(store.ProjectScope(zeta)), []uuid.UUID{older, middle, newer, first.ID}; !slices.Equal(got, want) {
		t.Fatalf("a new Agent comes last: %v, want %v", got, want)
	}

	if err := schema.MigrateDownTo(ctx, d, log, 32); err != nil {
		t.Fatal(err)
	}
	if _, err := d.Exec(ctx, `SELECT sort_order FROM projects`); err == nil {
		t.Fatal("rolling back removes projects.sort_order")
	}
	if _, err := d.Exec(ctx, `SELECT sort_order FROM agents`); err == nil {
		t.Fatal("rolling back removes agents.sort_order")
	}
}

// Migration 34 gives every Agent that has replied its last reply, already seen, so an upgrade marks nothing as new; and
// the questions still open say which run asked them.
func TestAgentActivityMigration(t *testing.T) {
	ctx := context.Background()
	log := slog.New(slog.DiscardHandler)
	d, err := db.Open(ctx, db.Options{Dir: t.TempDir(), Logger: log})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { d.Close() })
	if err := schema.MigrateTo(ctx, d, log, 33); err != nil {
		t.Fatal(err)
	}
	st := store.New(d)
	defaults, err := st.EnsureDefaults(ctx, "o", "Default")
	if err != nil {
		t.Fatal(err)
	}
	exec := func(sql string, args ...any) {
		t.Helper()
		if _, err := d.Exec(ctx, sql, args...); err != nil {
			t.Fatal(sql, err)
		}
	}
	agent := func(name string) uuid.UUID {
		t.Helper()
		a, err := st.CreateAgent(ctx, store.ProjectScope(defaults.Project.ID), name, "anthropic", "m", "")
		if err != nil {
			t.Fatal(err)
		}
		return a.ID
	}
	var seq, clock int64 = 0, 1_700_000_000_000_000
	// run writes a run with its message and, unless reply is nil, its reply, as releases before 34 left them.
	run := func(agent uuid.UUID, origin, status string, endReason, errorMessage, reply *string) uuid.UUID {
		t.Helper()
		id := uuid.Must(uuid.NewV7())
		var msg any = uuid.Must(uuid.NewV7())
		if origin == "console_compact" {
			msg = nil
		}
		seq++
		clock += 10_000_000
		var ended any
		if status != "running" {
			ended = clock + 5_000_000
		}
		exec(`INSERT INTO runs (id, agent_id, user_message_id, config_version, priority, status, end_reason, error_message, queued_at, started_at, ended_at, origin, queue_seq)
			VALUES ($1, $2, $3, 1, 1, $4, $5, $6, $7, $7, $8, $9, $10)`, id, agent, msg, status, endReason, errorMessage, clock, ended, origin, seq)
		if origin == "console_compact" {
			return id
		}
		seq++
		exec(`INSERT INTO conversation_messages (id, agent_id, role, text, run_id, session_epoch, seq) VALUES ($1, $2, 'user', 'go', $3, 1, $4)`, msg, agent, id, seq)
		if reply != nil {
			seq++
			exec(`INSERT INTO conversation_messages (id, agent_id, role, text, run_id, session_epoch, seq) VALUES ($1, $2, 'assistant', $3, $4, 1, $5)`, uuid.Must(uuid.NewV7()), agent, *reply, id, seq)
		}
		return id
	}
	s := func(v string) *string { return &v }

	// Its last reply is the second one: neither the messages that never ran nor /compact are replies.
	replied := agent("replied")
	run(replied, "console", "completed", nil, nil, s("An older reply"))
	last := run(replied, "console", "completed", nil, nil, s("**All** three pages are done.\n\nMore below."))
	run(replied, "console", "interrupted", s("no_pending_messages"), nil, s(""))
	run(replied, "console", "interrupted", s("user_cancelled"), nil, nil)
	run(replied, "console_compact", "completed", nil, nil, nil)
	failed := agent("failed")
	failedRun := run(failed, "console", "failed", nil, s("Usage limit reached.\nTry later."), s("Half a"))
	restarted := agent("restarted")
	restartedRun := run(restarted, "console", "interrupted", s("server_restart"), nil, s("Half a"))
	stopped := agent("stopped")
	stoppedRun := run(stopped, "console", "interrupted", s("user_stopped"), nil, s(""))
	imported := agent("imported")
	importedRun := run(imported, "imported", "completed", nil, nil, s("From the terminal"))
	fresh := agent("fresh")

	// One question asked by a run still open, one asked between runs, one asked by a run of a task's step.
	question := func(from uuid.UUID, runtime any, at int64) uuid.UUID {
		t.Helper()
		id := uuid.Must(uuid.NewV7())
		exec(`INSERT INTO inbox_messages (id, thread_id, from_kind, from_agent_id, from_runtime_id, to_kind, text, created_at) VALUES ($1, $1, 'agent', $2, $3, 'console', 'Merge now?', $4)`, id, from, runtime, at)
		exec(`INSERT INTO inbox_questions (message_id, options, expires_at) VALUES ($1, '[]', now() + 3600000000)`, id)
		return id
	}
	asking := agent("asking")
	asked := run(asking, "console", "completed", nil, nil, s("I asked you"))
	during, between := question(asking, nil, clock+1_000_000), question(asking, nil, clock+9_000_000)
	task, runtime, turn := uuid.New(), uuid.New(), uuid.New()
	exec(`INSERT INTO task_records (id, project_id, status, document, version) VALUES ($1, $2, 'waiting', json_object('view', json_object('task', json_object('number', 1, 'status', 'waiting', 'version', 1))), 1)`, task, defaults.Project.ID)
	exec(`INSERT INTO task_instances (id, task_id, agent_id, agent_name, snapshot, snapshot_sha, sources) VALUES ($1, $2, $3, 'asking', x'00', $4, '[]')`, runtime, task, asking, strings.Repeat("0", 64))
	exec(`INSERT INTO task_turns (id, task_id, runtime_id, node_run_id, user_message_id, assistant_message_id, origin, text, status, queued_at, started_at, ended_at, queue_seq)
		VALUES ($1, $2, $3, $4, $5, $6, 'task_node', 'go', 'completed', $7, $7, $8, 1)`, turn, task, runtime, uuid.New(), uuid.New(), uuid.New(), clock, clock+5_000_000)
	inStep := question(asking, runtime, clock+2_000_000)

	if err := schema.Migrate(ctx, d, log); err != nil {
		t.Fatal(err)
	}
	type row struct {
		run          uuid.UUID
		state, text  string
		reply, seen  int64
		endedAtMatch bool
	}
	read := func(agent uuid.UUID) row {
		t.Helper()
		var r row
		if err := d.QueryRow(ctx, `SELECT a.run_id, a.state, coalesce(a.text, ''), a.reply_seq, a.seen_seq, a.ended_at = r.ended_at FROM agent_activity a JOIN runs r ON r.id = a.run_id WHERE a.agent_id = $1`, agent).
			Scan(&r.run, &r.state, &r.text, &r.reply, &r.seen, &r.endedAtMatch); err != nil {
			t.Fatal(err)
		}
		return r
	}
	for name, c := range map[string]struct {
		agent, run  uuid.UUID
		state, text string
	}{
		"replied":   {replied, last, "done", "**All** three pages are done.\n\nMore below."},
		"failed":    {failed, failedRun, "failed", "Usage limit reached.\nTry later."},
		"restarted": {restarted, restartedRun, "failed", "The server restarted before the reply ended."},
		"stopped":   {stopped, stoppedRun, "done", ""},
		"imported":  {imported, importedRun, "done", "From the terminal"},
	} {
		got := read(c.agent)
		if got.run != c.run || got.state != c.state || got.text != c.text || !got.endedAtMatch || got.reply == 0 || got.reply != got.seen {
			t.Errorf("%s: %+v, want run %s, %s %q, seen", name, got, c.run, c.state, c.text)
		}
	}
	var n int
	if err := d.QueryRow(ctx, `SELECT count(*) FROM agent_activity WHERE agent_id = $1`, fresh).Scan(&n); err != nil || n != 0 {
		t.Fatalf("an Agent that never replied has a row: %d %v", n, err)
	}
	for name, c := range map[string]struct {
		question uuid.UUID
		run      *uuid.UUID
	}{"during a run": {during, &asked}, "between runs": {between, nil}, "in a task's step": {inStep, &turn}} {
		var got *uuid.UUID
		if err := d.QueryRow(ctx, `SELECT asked_run_id FROM inbox_questions WHERE message_id = $1`, c.question).Scan(&got); err != nil {
			t.Fatal(err)
		}
		if (got == nil) != (c.run == nil) || got != nil && *got != *c.run {
			t.Errorf("the question asked %s: run %v, want %v", name, got, c.run)
		}
	}

	if err := schema.MigrateDownTo(ctx, d, log, 33); err != nil {
		t.Fatal(err)
	}
	if _, err := d.Exec(ctx, `SELECT 1 FROM agent_activity`); err == nil {
		t.Fatal("rolling back removes agent_activity")
	}
	if _, err := d.Exec(ctx, `SELECT asked_run_id FROM inbox_questions`); err == nil {
		t.Fatal("rolling back removes inbox_questions.asked_run_id")
	}
}

// TestCodexServiceTierMigration: migration 35 lets an Agent on the Codex CLI have a service tier too; Pi's Codex keeps
// its own, any other provider still has none, and the Agents (with what refers to them) stay as they were. Rolling back
// clears the Codex CLI's.
func TestCodexServiceTierMigration(t *testing.T) {
	ctx := context.Background()
	log := slog.New(slog.DiscardHandler)
	d, err := db.Open(ctx, db.Options{Dir: t.TempDir(), Logger: log})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { d.Close() })
	if err := schema.MigrateTo(ctx, d, log, 34); err != nil {
		t.Fatal(err)
	}
	st := store.New(d)
	defaults, err := st.EnsureDefaults(ctx, "o", "p")
	if err != nil {
		t.Fatal(err)
	}
	agent, err := st.CreateAgent(ctx, store.ProjectScope(defaults.Project.ID), "a", "openai-codex", "gpt-x", "", nil, new("priority"))
	if err != nil {
		t.Fatal(err)
	}
	set := func(provider string, tier any) error {
		_, err := d.Exec(ctx, `UPDATE agents SET model_provider = $1, service_tier = $2 WHERE id = $3`, provider, tier, agent.ID)
		return err
	}
	if err := set("codex-cli", "priority"); err == nil {
		t.Fatal("version 34 ties the service tier to openai-codex")
	}
	if err := schema.Migrate(ctx, d, log); err != nil {
		t.Fatal(err)
	}
	if a, err := st.GetAgent(ctx, agent.ID); err != nil || a.ModelProvider != "openai-codex" || a.ServiceTier == nil || *a.ServiceTier != "priority" {
		t.Fatalf("the Agent from before: %+v %v", a, err)
	}
	for _, c := range []struct {
		provider string
		tier     any
		ok       bool
	}{
		{"openai-codex", "default", true}, {"claude-code", "priority", false}, {"claude-code", nil, true},
		{"codex-cli", nil, true}, {"codex-cli", "fast", false}, {"codex-cli", "ultrafast", true},
	} {
		if err := set(c.provider, c.tier); (err == nil) != c.ok {
			t.Errorf("%s with %v: %v", c.provider, c.tier, err)
		}
	}
	if err := schema.MigrateDownTo(ctx, d, log, 34); err != nil {
		t.Fatal(err)
	}
	if a, err := st.GetAgent(ctx, agent.ID); err != nil || a.ModelProvider != "codex-cli" || a.ServiceTier != nil {
		t.Fatalf("rolled back: %+v %v", a, err)
	}
	if err := set("codex-cli", "priority"); err == nil {
		t.Fatal("rolling back ties the service tier to openai-codex again")
	}
}

// TestProgressDrawingMigration: migration 38 rebuilds the tables of the drawings for the platform as an author. What is
// there stays, with what refers to it; who changed a drawing last counts as the one who works on it. Rolling back makes
// the platform's changes those of the file.
func TestProgressDrawingMigration(t *testing.T) {
	ctx := context.Background()
	log := slog.New(slog.DiscardHandler)
	d, err := db.Open(ctx, db.Options{Dir: t.TempDir(), Logger: log})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { d.Close() })
	if err := schema.MigrateTo(ctx, d, log, 37); err != nil {
		t.Fatal(err)
	}
	st := store.New(d)
	defaults, err := st.EnsureDefaults(ctx, "o", "p")
	if err != nil {
		t.Fatal(err)
	}
	exec := func(sql string, args ...any) {
		t.Helper()
		if _, err := d.Exec(ctx, sql, args...); err != nil {
			t.Fatal(sql, err)
		}
	}
	project, agent := defaults.Project.ID, uuid.Must(uuid.NewV7())
	person, painted, deleted := uuid.Must(uuid.NewV7()), uuid.Must(uuid.NewV7()), uuid.Must(uuid.NewV7())
	insert := `INSERT INTO drawings (id, project_id, file, created_at, updated_at, by_kind, by_agent_id, by_agent_name, revision, element_count, file_size, file_time, deleted_at)
		VALUES ($1, $2, $3, 1, 2, $4, $5, $6, 7, 3, 10, 11, $7)`
	exec(insert, person, project, "Plan.excalidraw", "person", nil, nil, nil)
	exec(insert, painted, project, "Flow.excalidraw", "agent", agent, "web", nil)
	exec(insert, deleted, project, "Plan.excalidraw", "file", nil, nil, 5)
	exec(`INSERT INTO drawing_elements (drawing_id, element_id, by_kind, changed_at, revision) VALUES ($1, 'a', 'person', 2, 7)`, person)
	exec(`INSERT INTO drawing_versions (id, drawing_id, kept_at, updated_at, by_kind, revision, element_count) VALUES ($1, $2, 1, 1, 'person', 3, 1)`, uuid.Must(uuid.NewV7()), person)
	exec(`INSERT INTO drawing_agents (drawing_id, agent_id, revision) VALUES ($1, $2, 6)`, painted, agent)

	kept := func(what string) {
		t.Helper()
		var counts string
		if err := d.QueryRow(ctx, `SELECT (SELECT count(*) FROM drawings) || ' ' || (SELECT count(*) FROM drawing_elements) || ' ' || (SELECT count(*) FROM drawing_versions)
			|| ' ' || (SELECT count(*) FROM drawing_agents)`).Scan(&counts); err != nil || counts != "3 1 1 1" {
			t.Errorf("%s: drawings, elements, versions and Agents: %q %v, want 3 1 1 1", what, counts, err)
		}
		rows, err := d.Query(ctx, "PRAGMA foreign_key_check")
		if err != nil {
			t.Fatal(err)
		}
		if rows.Next() {
			t.Errorf("%s: a foreign key is broken", what)
		}
		rows.Close()
	}
	if err := schema.Migrate(ctx, d, log); err != nil {
		t.Fatal(err)
	}
	kept("migrated")
	for id, want := range map[uuid.UUID]string{person: "person", painted: "agent " + agent.String(), deleted: "file"} {
		got, err := st.GetDrawing(ctx, id)
		if err != nil || got.Worker != want || got.Revision != 7 || got.FileTime != 11 || got.Progress || got.Restored != 0 {
			t.Errorf("%+v %v, want it as it was, with %q as the one who works on it", got, err, want)
		}
	}
	exec(`UPDATE drawings SET by_kind = 'platform', progress = 1 WHERE id = $1`, person)
	if _, err := d.Exec(ctx, `UPDATE drawings SET progress = 1 WHERE id = $1`, painted); err == nil {
		t.Error("a project can have two progress drawings")
	}
	if _, err := d.Exec(ctx, `UPDATE drawings SET file = 'Flow.excalidraw' WHERE id = $1`, person); err == nil {
		t.Error("two drawings can have the same file")
	}
	exec(`INSERT INTO project_progress (project_id, state) VALUES ($1, '{}')`, project)

	if err := schema.MigrateDownTo(ctx, d, log, 37); err != nil {
		t.Fatal(err)
	}
	kept("rolled back")
	var by string
	if err := d.QueryRow(ctx, `SELECT by_kind FROM drawings WHERE id = $1`, person).Scan(&by); err != nil || by != "file" {
		t.Errorf("rolled back, the platform's change is by %q %v, want file", by, err)
	}
}

// Migration 40 must keep the existing action history and the link to the original Inbox question.
func TestRuntimeQuestionMigration(t *testing.T) {
	ctx := t.Context()
	log := slog.New(slog.DiscardHandler)
	d, err := db.Open(ctx, db.Options{Dir: t.TempDir(), Logger: log})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { d.Close() })
	if err := schema.MigrateTo(ctx, d, log, 39); err != nil {
		t.Fatal(err)
	}
	st := store.New(d)
	defaults, err := st.EnsureDefaults(ctx, "o", "p")
	if err != nil {
		t.Fatal(err)
	}
	a, err := st.CreateAgent(ctx, store.ProjectScope(defaults.Project.ID), "asker", "anthropic", "m", "")
	if err != nil {
		t.Fatal(err)
	}
	_, run, err := st.InsertMessageAndRun(ctx, store.NewRun{AgentID: a.ID, RunID: uuid.Must(uuid.NewV7()), Text: "Check", Start: true, InstanceID: uuid.Must(uuid.NewV7())})
	if err != nil {
		t.Fatal(err)
	}
	message, manage, browser := uuid.New(), uuid.New(), uuid.New()
	if _, err = d.Exec(ctx, `INSERT INTO inbox_messages(id,thread_id,from_kind,from_agent_id,to_kind,text,created_at)
		VALUES ($1,$1,'agent',$2,'console','Open page?',now())`, message, a.ID); err != nil {
		t.Fatal(err)
	}
	if _, err = d.Exec(ctx, `INSERT INTO permission_requests(id,agent_id,run_id,runtime,kind,title,manage,state,answered_at,answered_via)
		VALUES ($1,$2,$3,'codex','manage','Create','{"action":"create"}','approved',now(),'full_mode')`, manage, a.ID, run.ID); err != nil {
		t.Fatal(err)
	}
	if _, err = d.Exec(ctx, `INSERT INTO permission_requests(id,agent_id,run_id,runtime,kind,title,browser,question_message_id)
		VALUES ($1,$2,$3,'codex','tool','Open','{"site":"example.org"}',$4)`, browser, a.ID, run.ID, message); err != nil {
		t.Fatal(err)
	}
	if err := schema.MigrateTo(ctx, d, log, 40); err != nil {
		t.Fatal(err)
	}
	m, err := st.GetPermissionRequest(ctx, manage)
	if err != nil || m.Manage == nil || m.Manage.Action != "create" || m.AnsweredVia == nil || *m.AnsweredVia != "full_mode" || m.Question != nil {
		t.Fatalf("manage: %+v %v", m, err)
	}
	b, err := st.GetPermissionRequest(ctx, browser)
	if err != nil || b.Browser == nil || b.Browser.Site != "example.org" || b.QuestionID == nil || *b.QuestionID != message || b.Question != nil {
		t.Fatalf("browser: %+v %v", b, err)
	}
	for _, set := range []string{"kind='question'", "question='{}'", "question_answer='{}'", "kind='question',question='invalid'"} {
		if _, err := d.Exec(ctx, "UPDATE permission_requests SET "+set+" WHERE id=$1", browser); err == nil {
			t.Fatalf("allowed %s", set)
		}
	}
	if err := schema.MigrateDownTo(ctx, d, log, 39); err != nil {
		t.Fatal(err)
	}
	var count int
	if err := d.QueryRow(ctx, `SELECT count(*) FROM permission_requests WHERE run_id=$1`, run.ID).Scan(&count); err != nil || count != 2 {
		t.Fatalf("after rollback: %d %v", count, err)
	}
}
