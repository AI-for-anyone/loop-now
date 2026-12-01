package pgimport_test

import (
	"bytes"
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"
	"github.com/jackc/pgx/v5/pgxpool"

	"loop-now/internal/server/db"
	"loop-now/internal/server/pgimport"
	"loop-now/internal/server/pgimport/pgimporttest"
	"loop-now/internal/server/pgimport/pgschema"
	"loop-now/internal/server/store"
)

func exec(t *testing.T, pool *pgxpool.Pool, q string, args ...any) {
	t.Helper()
	if _, err := pool.Exec(context.Background(), q, args...); err != nil {
		t.Fatalf("%s: %v", q, err)
	}
}

type fixture struct {
	org, project, agent, credential, event uuid.UUID
	at                                     time.Time
	secret                                 []byte
	other                                  uuid.UUID           // a second project
	taskNumbers                            map[uuid.UUID]int64 // the number each task should get after the import
}

// seed writes a set of rows into the source database covering all column types: uuid, timestamp, boolean, bytea,
// text array, jsonb, plus the events table.
func seed(t *testing.T, pool *pgxpool.Pool) fixture {
	t.Helper()
	f := fixture{org: uuid.New(), project: uuid.New(), agent: uuid.New(), credential: uuid.New(), event: uuid.New(),
		at: time.Date(2026, 1, 2, 3, 4, 5, 123456000, time.UTC), secret: []byte{0, 0xff, 0x10, 'x'}}
	exec(t, pool, `INSERT INTO organizations(id,name,is_default,created_at,updated_at) VALUES($1,'Org',true,$2,$2)`, f.org, f.at)
	exec(t, pool, `INSERT INTO projects(id,organization_id,name,is_default) VALUES($1,$2,'Project',true)`, f.project, f.org)
	// A plugin subscribed to Agent events: the source's triggers wrote plugin events for the Agent below, and the
	// import must not add a second copy.
	exec(t, pool, `INSERT INTO plugins(id,display_name,source,version,manifest,install_dir,status) VALUES('watcher','Watcher','{}','1.0.0','{"events": ["agent.created"]}','/nonexistent','installed')`)
	exec(t, pool, `INSERT INTO project_plugins(project_id,plugin_id,enabled) VALUES($1,'watcher',true)`, f.project)
	exec(t, pool, `INSERT INTO agents(id,project_id,name,model_provider,model_id,created_at) VALUES($1,$2,'Alpha','anthropic','m',$3)`, f.agent, f.project, f.at)
	// A CLI credential: model keys are retired by a later migration (00026) once the import is done.
	exec(t, pool, `INSERT INTO agent_clis(agent_id,cli_name) VALUES($1,'gh')`, f.agent)
	exec(t, pool, `INSERT INTO agent_credentials(id,agent_id,purpose,cli_name,template_source,secret,field_names) VALUES($1,$2,'cli','gh','builtin',$3,ARRAY['KEY','引号"与,逗号'])`, f.credential, f.agent, f.secret) // check-english: zh (non-ASCII text survives the PostgreSQL to SQLite conversion)
	exec(t, pool, `INSERT INTO lifecycle_events(id,at,agent_id,type,data) VALUES($1,$2,$3,'pi.started','{"b": [1, true], "a": "text"}')`, f.event, f.at, f.agent)
	exec(t, pool, `SELECT setval(pg_get_serial_sequence('runs','queue_seq'), 41)`)
	// Tasks in the source have no numbers: after the import they are filled in per project by creation time (by id on
	// a tie). The insertion order deliberately differs from the numbering order.
	f.other = uuid.New()
	exec(t, pool, `INSERT INTO projects(id,organization_id,name,is_default) VALUES($1,$2,'Another project',false)`, f.other, f.org)
	early, tieA, tieB, elsewhere := uuid.MustParse("00000000-0000-7000-8000-00000000000c"), uuid.MustParse("00000000-0000-7000-8000-00000000000a"), uuid.MustParse("00000000-0000-7000-8000-00000000000b"), uuid.New()
	for _, task := range []struct {
		id, project uuid.UUID
		at          time.Time
	}{{tieB, f.project, f.at.Add(time.Hour)}, {early, f.project, f.at}, {tieA, f.project, f.at.Add(time.Hour)}, {elsewhere, f.other, f.at.Add(2 * time.Hour)}} {
		exec(t, pool, `INSERT INTO task_records(id,project_id,status,document,version,created_at,updated_at) VALUES($1,$2,'running','{"view":{"task":{"status":"running","version":1}}}',1,$3,$3)`, task.id, task.project, task.at)
	}
	f.taskNumbers = map[uuid.UUID]int64{early: 1, tieA: 2, tieB: 3, elsewhere: 1}
	return f
}

func openTarget(t *testing.T, dir string) *store.Store {
	t.Helper()
	st, err := store.Open(context.Background(), db.Options{Dir: dir})
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(st.Close)
	return st
}

func TestImportConvertsValuesAndKeepsInvariants(t *testing.T) {
	ctx := context.Background()
	pool, src := pgimporttest.Source(t)
	f := seed(t, pool)
	dir := filepath.Join(t.TempDir(), "db")
	report, err := pgimport.Import(ctx, pgimport.Options{SourceURL: src, DBDir: dir})
	if err != nil {
		t.Fatal(err)
	}
	if report.Version != pgschema.Latest || len(report.Tables) == 0 {
		t.Fatalf("unexpected report: %+v", report)
	}
	st := openTarget(t, dir)

	var orgID string
	var isDefault, createdAt int64
	if err := st.Pool.QueryRow(ctx, `SELECT id, is_default, created_at FROM organizations`).Scan(&orgID, &isDefault, &createdAt); err != nil {
		t.Fatal(err)
	}
	if orgID != f.org.String() || isDefault != 1 || createdAt != f.at.UnixMicro() {
		t.Fatalf("wrong uuid/boolean/timestamp conversion: %s %d %d", orgID, isDefault, createdAt)
	}
	a, err := st.GetAgent(ctx, f.agent)
	if err != nil || a.Name != "Alpha" || !a.CreatedAt.Equal(f.at) {
		t.Fatalf("unexpected Agent read through store after the import: %+v %v", a, err)
	}
	var secret []byte
	var fields string
	if err := st.Pool.QueryRow(ctx, `SELECT secret, field_names FROM agent_credentials WHERE id=$1`, f.credential).Scan(&secret, &fields); err != nil {
		t.Fatal(err)
	}
	var names []string
	if !bytes.Equal(secret, f.secret) || json.Unmarshal([]byte(fields), &names) != nil || !reflect.DeepEqual(names, []string{"KEY", `引号"与,逗号`}) { // check-english: zh (non-ASCII text survives the PostgreSQL to SQLite conversion)
		t.Fatalf("wrong bytea/text array conversion: %q", fields)
	}
	var data string
	if err := st.Pool.QueryRow(ctx, `SELECT data FROM ev.lifecycle_events WHERE id=$1`, f.event).Scan(&data); err != nil {
		t.Fatal(err)
	}
	var decoded map[string]any
	if err := json.Unmarshal([]byte(data), &decoded); err != nil || !reflect.DeepEqual(decoded, map[string]any{"a": "text", "b": []any{1.0, true}}) {
		t.Fatalf("wrong jsonb conversion: %s", data)
	}
	// Sequences continue from where the source left off, and the task number counter (added after the baseline) from
	// the largest number the projects gave; the singleton settings hold only the source's row; the import itself
	// produces no plugin changes.
	seqs := map[string]int64{}
	rows, err := st.Pool.Query(ctx, `SELECT name, value FROM sequences`)
	if err != nil {
		t.Fatal(err)
	}
	var name string
	var value int64
	if _, err := db.ForEachRow(rows, []any{&name, &value}, func() error { seqs[name] = value; return nil }); err != nil {
		t.Fatal(err)
	}
	if want := map[string]int64{"runs.queue_seq": 41, "task_turns.queue_seq": 0, "conversation_messages.seq": 0, "task_records.number": 3}; !reflect.DeepEqual(seqs, want) {
		t.Fatalf("sequences: %v", seqs)
	}
	var settings, models, changes, lifecycleChanges, pgEvents, events int64
	if err := st.Pool.QueryRow(ctx, `SELECT (SELECT count(*) FROM plugin_settings),(SELECT count(*) FROM sqlite_schema WHERE name='model_settings'),(SELECT count(*) FROM plugin_changes),(SELECT count(*) FROM ev.plugin_lifecycle_changes),(SELECT count(*) FROM plugin_events)`).Scan(&settings, &models, &changes, &lifecycleChanges, &events); err != nil {
		t.Fatal(err)
	}
	if err := pool.QueryRow(ctx, `SELECT count(*) FROM plugin_events`).Scan(&pgEvents); err != nil {
		t.Fatal(err)
	}
	// The models.json setting was imported and then retired with its table by migration 00026.
	if settings != 1 || models != 0 || changes != 0 || lifecycleChanges != 0 || pgEvents == 0 || events != pgEvents {
		t.Fatalf("unexpected singletons/plugin changes: %d %d %d %d %d/%d", settings, models, changes, lifecycleChanges, events, pgEvents)
	}
	// After the import the post-baseline migrations run: tasks got their numbers per project, as they did before the
	// instance counter, which continues from the largest number (checked with the sequences above).
	for id, want := range f.taskNumbers {
		var number int64
		if err := st.Pool.QueryRow(ctx, `SELECT number FROM task_records WHERE id=$1`, id).Scan(&number); err != nil || number != want {
			t.Errorf("task %s number = %d, want %d: %v", id, number, want, err)
		}
	}
	page, err := st.ListTasks(ctx, f.project, "", 10)
	if err != nil || len(page.Tasks) != 3 || page.Tasks[0].Number != 3 || page.Tasks[2].Number != 1 {
		t.Fatalf("imported tasks read through store should have numbers: %+v %v", page.Tasks, err)
	}
	// Every table is in the report, with row counts matching the source.
	for _, tb := range report.Tables {
		var n int64
		if err := pool.QueryRow(ctx, `SELECT count(*) FROM `+tb.Name).Scan(&n); err != nil {
			t.Fatal(err)
		}
		if n != tb.Rows {
			t.Fatalf("%s: %d rows in the source, %d in the report", tb.Name, n, tb.Rows)
		}
	}
}

func dbFiles(t *testing.T, dir string) []string {
	t.Helper()
	entries, err := os.ReadDir(dir)
	if err != nil && !os.IsNotExist(err) {
		t.Fatal(err)
	}
	var out []string
	for _, e := range entries {
		if strings.HasPrefix(e.Name(), db.DataFile) || strings.HasPrefix(e.Name(), db.EventsFile) {
			out = append(out, e.Name())
		}
	}
	return out
}

// TestImportRefusals checks that the import refuses when a precondition is not met and leaves no database files
// behind; an existing database is not touched.
func TestImportRefusals(t *testing.T) {
	ctx := context.Background()
	t.Run("version", func(t *testing.T) {
		pool, src := pgimporttest.Source(t)
		exec(t, pool, `INSERT INTO goose_db_version(version_id,is_applied) VALUES($1,true)`, pgschema.Latest+1)
		dir := filepath.Join(t.TempDir(), "db")
		if _, err := pgimport.Import(ctx, pgimport.Options{SourceURL: src, DBDir: dir}); err == nil || !strings.Contains(err.Error(), "migration version") {
			t.Fatalf("a version mismatch should be refused: %v", err)
		}
		if files := dbFiles(t, dir); len(files) != 0 {
			t.Fatalf("a refusal left %v behind", files)
		}
	})
	t.Run("existing", func(t *testing.T) {
		_, src := pgimporttest.Source(t)
		dir := t.TempDir()
		if err := os.WriteFile(filepath.Join(dir, db.DataFile), []byte("keep"), 0o600); err != nil {
			t.Fatal(err)
		}
		if _, err := pgimport.Import(ctx, pgimport.Options{SourceURL: src, DBDir: dir}); err == nil || !strings.Contains(err.Error(), "does not overwrite") {
			t.Fatalf("an existing database should be refused: %v", err)
		}
		if b, err := os.ReadFile(filepath.Join(dir, db.DataFile)); err != nil || string(b) != "keep" {
			t.Fatal("the existing database was changed", err)
		}
	})
	t.Run("running", func(t *testing.T) {
		_, src := pgimporttest.Source(t)
		dir := t.TempDir()
		lock, err := db.LockDir(dir)
		if err != nil {
			t.Fatal(err)
		}
		defer lock.Release()
		if _, err := pgimport.Import(ctx, pgimport.Options{SourceURL: src, DBDir: dir}); err == nil || !strings.Contains(err.Error(), "stop the server") {
			t.Fatalf("should refuse while the server holds the directory: %v", err)
		}
	})
	t.Run("structure", func(t *testing.T) {
		pool, src := pgimporttest.Source(t)
		exec(t, pool, `ALTER TABLE agents ADD COLUMN extra text`)
		dir := filepath.Join(t.TempDir(), "db")
		if _, err := pgimport.Import(ctx, pgimport.Options{SourceURL: src, DBDir: dir}); err == nil || !strings.Contains(err.Error(), "table agents in the new database has no column extra") {
			t.Fatalf("a structure mismatch should be refused: %v", err)
		}
		if files := dbFiles(t, dir); len(files) != 0 {
			t.Fatalf("a refusal left %v behind", files)
		}
	})
	// A foreign key that does not hold in the source is rejected at commit; the whole import rolls back and the newly
	// created database files are deleted.
	t.Run("foreign key", func(t *testing.T) {
		pool, src := pgimporttest.Source(t)
		seed(t, pool)
		exec(t, pool, `ALTER TABLE agents DROP CONSTRAINT agents_project_id_fkey`)
		exec(t, pool, `INSERT INTO agents(id,project_id,name,model_provider,model_id) VALUES($1,$2,'Orphan','anthropic','m')`, uuid.New(), uuid.New())
		dir := filepath.Join(t.TempDir(), "db")
		if _, err := pgimport.Import(ctx, pgimport.Options{SourceURL: src, DBDir: dir}); db.Code(err) != db.CodeConstraintFK {
			t.Fatalf("a broken foreign key should fail: %v", err)
		}
		if files := dbFiles(t, dir); len(files) != 0 {
			t.Fatalf("a failure left %v behind", files)
		}
	})
}

// TestConnectErrorHidesCredentials checks that a connection failure error does not contain the user name and
// password from the connection string.
func TestConnectErrorHidesCredentials(t *testing.T) {
	_, err := pgimport.Import(context.Background(), pgimport.Options{SourceURL: "postgres://fixture-user:fixture-secret@127.0.0.1:1/fixture-db?connect_timeout=2", DBDir: filepath.Join(t.TempDir(), "db")})
	if err == nil {
		t.Fatal("the connection should fail")
	}
	for _, s := range []string{"fixture-user", "fixture-secret", "fixture-db"} {
		if strings.Contains(err.Error(), s) {
			t.Fatalf("the error contains connection parameters: %v", err)
		}
	}
}
