package maintenance

import (
	"context"
	"log/slog"
	"os"
	"path/filepath"
	"slices"
	"testing"
	"time"

	"github.com/google/uuid"

	"loop-now/internal/server/db"
	"loop-now/internal/server/store"
	"loop-now/internal/server/store/schema"
	"loop-now/internal/testutil/sqlitetest"
)

// Daily maintenance deletes logs outside the retention period, writes a complete backup that can be opened, and keeps
// only the most recent few; it does not touch anything else in the backup directory.
func TestDailyPrunesBacksUpAndKeepsNewest(t *testing.T) {
	ctx := context.Background()
	st := sqlitetest.NewStore(t)
	dc, err := st.EnsureDefaults(ctx, "o", "p")
	if err != nil {
		t.Fatal(err)
	}
	a, err := st.CreateAgent(ctx, store.ProjectScope(dc.Project.ID), "a", "anthropic", "m", "")
	if err != nil {
		t.Fatal(err)
	}
	now := time.Date(2026, 11, 2, 3, 0, 0, 0, time.UTC)
	old, recent := now.Add(-91*24*time.Hour), now.Add(-89*24*time.Hour)
	for _, at := range []time.Time{old, old, recent} {
		if _, err := st.Pool.Exec(ctx, `INSERT INTO lifecycle_events(id,at,agent_id,type,data) VALUES($1,$2,$3,'pi.started','{}')`, uuid.New(), at, a.ID); err != nil {
			t.Fatal(err)
		}
	}
	if _, err := st.Pool.Exec(ctx, `INSERT INTO audit_log(id,at,actor_kind,method,operation,status) VALUES($1,$2,'console','GET','x',200)`, uuid.New(), old); err != nil {
		t.Fatal(err)
	}
	// The terminal usage record keeps 30 days, also when the terminal is never used again.
	for _, at := range []time.Time{now.Add(-31 * 24 * time.Hour), now.Add(-29 * 24 * time.Hour)} {
		if _, err := st.Pool.Exec(ctx, `INSERT INTO terminal_usage(id,at,kind,by_kind) VALUES($1,$2,'enabled','computer')`, uuid.New(), at); err != nil {
			t.Fatal(err)
		}
	}
	dir := t.TempDir()
	var existing []string
	for day := range 8 {
		name := now.Add(-time.Duration(8-day) * 24 * time.Hour).Format(backupLayout)
		existing = append(existing, name)
		if err := os.Mkdir(filepath.Join(dir, name), 0o700); err != nil {
			t.Fatal(err)
		}
	}
	if err := os.WriteFile(filepath.Join(dir, "README"), []byte("not a backup"), 0o600); err != nil {
		t.Fatal(err)
	}
	s := &Service{st: st, o: Options{BackupDir: dir, BackupKeep: 7, PruneBatch: 1, Now: func() time.Time { return now }}, log: slog.New(slog.DiscardHandler)}
	s.o.defaults()
	if err := s.Daily(ctx); err != nil {
		t.Fatal(err)
	}
	var events, audits int
	if err := st.Pool.QueryRow(ctx, `SELECT (SELECT count(*) FROM lifecycle_events WHERE type='pi.started'),(SELECT count(*) FROM audit_log)`).Scan(&events, &audits); err != nil {
		t.Fatal(err)
	}
	if events != 1 || audits != 0 {
		t.Fatalf("logs older than the retention period should be removed and newer ones kept: %d %d", events, audits)
	}
	var usage int
	if err := st.Pool.QueryRow(ctx, `SELECT count(*) FROM terminal_usage`).Scan(&usage); err != nil || usage != 1 {
		t.Fatalf("terminal usage older than 30 days should be removed: %d %v", usage, err)
	}
	names, err := backups(dir)
	if err != nil {
		t.Fatal(err)
	}
	newest := now.Format(backupLayout)
	if want := append(slices.Clone(existing[2:]), newest); !slices.Equal(names, want) {
		t.Fatalf("only the latest 7 should be kept: %v, want %v", names, want)
	}
	if _, err := os.Stat(filepath.Join(dir, "README")); err != nil {
		t.Fatal("cleaning up backups should not touch other files", err)
	}
	// The backup is a complete database that can be opened.
	restored, err := db.Open(ctx, db.Options{Dir: filepath.Join(dir, newest)})
	if err != nil {
		t.Fatal(err)
	}
	defer restored.Close()
	var agents, kept int
	if err := restored.QueryRow(ctx, `SELECT (SELECT count(*) FROM agents),(SELECT count(*) FROM lifecycle_events WHERE type='pi.started')`).Scan(&agents, &kept); err != nil || agents != 1 || kept != 1 {
		t.Fatalf("unexpected backup contents: %d %d %v", agents, kept, err)
	}
}

// Daily maintenance is scheduled from the last backup: with no backup it runs shortly after start, and right after a
// backup it waits a full interval.
func TestDailyScheduleFollowsLastBackup(t *testing.T) {
	now := time.Date(2026, 11, 2, 12, 0, 0, 0, time.UTC)
	dir := t.TempDir()
	s := &Service{o: Options{BackupDir: dir, Now: func() time.Time { return now }}}
	s.o.defaults()
	if got := s.untilDaily(); got != time.Minute {
		t.Fatalf("with no backup: %v", got)
	}
	if err := os.Mkdir(filepath.Join(dir, now.Add(-2*time.Hour).Format(backupLayout)), 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.Mkdir(filepath.Join(dir, partialPrefix+now.Format(backupLayout)), 0o700); err != nil {
		t.Fatal(err)
	}
	if got := s.untilDaily(); got != 22*time.Hour {
		t.Fatalf("backed up two hours ago (unfinished ones do not count): %v", got)
	}
	if err := os.Mkdir(filepath.Join(dir, now.Add(-30*time.Hour).Format(backupLayout)), 0o700); err != nil {
		t.Fatal(err)
	}
	if got := s.untilDaily(); got != 22*time.Hour {
		t.Fatalf("scheduled from the newest backup: %v", got)
	}
}

// A failed backup leaves nothing that looks like a complete backup.
func TestBackupFailureLeavesNothing(t *testing.T) {
	ctx := context.Background()
	st := sqlitetest.NewStore(t)
	dir := t.TempDir()
	now := time.Date(2026, 11, 2, 3, 0, 0, 0, time.UTC)
	cancelled, cancel := context.WithCancel(ctx)
	cancel()
	if _, err := Backup(cancelled, st.Pool, dir, now); err == nil {
		t.Fatal("a cancelled backup should fail")
	}
	entries, err := os.ReadDir(dir)
	if err != nil || len(entries) != 0 {
		t.Fatalf("a failed backup left %d entries: %v", len(entries), err)
	}
	path, err := Backup(ctx, st.Pool, dir, now)
	if err != nil || filepath.Base(path) != now.Format(backupLayout) {
		t.Fatal(path, err)
	}
	if _, err := Backup(ctx, st.Pool, dir, now); err == nil {
		t.Fatal("should refuse when a backup for the same moment exists")
	}
}

// A new version's first start backs the databases up before its migrations change them, so the version before can be
// opened again on the copy; a new database and one already migrated are left alone.
func TestBackupBeforeMigrating(t *testing.T) {
	ctx := context.Background()
	log := slog.New(slog.DiscardHandler)
	now := time.Date(2026, 12, 1, 9, 30, 0, 0, time.UTC)

	dataDir, dir := t.TempDir(), t.TempDir()
	st, err := store.Open(ctx, db.Options{Dir: dataDir})
	if err != nil {
		t.Fatal(err)
	}
	defer st.Close()
	if path, err := BackupBeforeMigrating(ctx, st, dir, now); err != nil || path != "" {
		t.Fatalf("a new database has nothing to go back to: %q %v", path, err)
	}
	if err := st.MigrateTo(ctx, log, schema.Baseline); err != nil {
		t.Fatal(err)
	}
	if _, err := st.EnsureDefaults(ctx, "o", "kept project"); err != nil {
		t.Fatal(err)
	}
	path, err := BackupBeforeMigrating(ctx, st, dir, now)
	if err != nil || path != filepath.Join(dir, now.Format(backupLayout)) {
		t.Fatalf("pending migrations on a database in use need a backup first: %q %v", path, err)
	}
	backup, err := db.Open(ctx, db.Options{Dir: path})
	if err != nil {
		t.Fatal(err)
	}
	defer backup.Close()
	if v, err := schema.Version(ctx, backup); err != nil || v != schema.Baseline {
		t.Fatalf("the backup holds the version before migrating: %d %v", v, err)
	}
	var name string
	if err := backup.QueryRow(ctx, `SELECT name FROM projects`).Scan(&name); err != nil || name != "kept project" {
		t.Fatalf("the backup holds the data: %q %v", name, err)
	}

	if err := st.Migrate(ctx, log); err != nil {
		t.Fatal(err)
	}
	if path, err := BackupBeforeMigrating(ctx, st, dir, now.Add(time.Hour)); err != nil || path != "" {
		t.Fatalf("nothing pending, no backup: %q %v", path, err)
	}
}
