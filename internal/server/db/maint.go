package db

import (
	"context"
	"database/sql/driver"
	"errors"
	"fmt"
	"os"
	"path/filepath"
)

// checkpointBusyMS is how long (in milliseconds) the write connection waits for readers during a checkpoint.
const checkpointBusyMS = 200

// CheckpointMode is a wal_checkpoint mode.
type CheckpointMode string

const (
	// CheckpointPassive does not wait for readers and writes back as much of the WAL into the main file as it can;
	// it runs periodically in normal operation.
	CheckpointPassive CheckpointMode = "PASSIVE"
	// CheckpointTruncate writes back all frames and truncates the WAL to 0; it cannot finish (Busy) while a reader
	// holds an old snapshot.
	CheckpointTruncate CheckpointMode = "TRUNCATE"
)

// CheckpointResult is the checkpoint result for one database.
type CheckpointResult struct {
	Schema string
	// Busy means a reader or writer was in the way and the checkpoint did not finish.
	Busy bool
	// LogFrames is the number of frames in the WAL; Checkpointed is the number of frames written back.
	LogFrames, Checkpointed int64
}

// Checkpoint runs one checkpoint each on data.db and events.db. It runs on the write connection, so it excludes
// write transactions.
func (d *DB) Checkpoint(ctx context.Context, mode CheckpointMode) ([]CheckpointResult, error) {
	c, release, err := d.acquireWriter(ctx)
	if err != nil {
		return nil, err
	}
	defer release()
	// TRUNCATE waits up to busy_timeout (10s) for a reader holding an old snapshot, all the while holding the single
	// write connection; shorten the wait during the checkpoint, and if it cannot finish report Busy and try next time.
	bg := context.WithoutCancel(ctx)
	if _, err := c.ExecContext(bg, fmt.Sprintf("PRAGMA busy_timeout=%d", checkpointBusyMS)); err != nil {
		return nil, err
	}
	defer func() {
		if _, err := c.ExecContext(bg, fmt.Sprintf("PRAGMA busy_timeout=%d", busyTimeoutMS)); err != nil {
			_ = c.Raw(func(any) error { return driver.ErrBadConn })
		}
	}()
	var out []CheckpointResult
	for _, schema := range []string{"main", EventsSchema} {
		r := CheckpointResult{Schema: schema}
		var busy int
		if err := c.QueryRowContext(bg, fmt.Sprintf("PRAGMA %s.wal_checkpoint(%s)", schema, mode)).Scan(&busy, &r.LogFrames, &r.Checkpointed); err != nil {
			return out, fmt.Errorf("db: checkpoint %s: %w", schema, err)
		}
		r.Busy = busy != 0
		out = append(out, r)
	}
	return out, nil
}

// Optimize runs PRAGMA optimize so SQLite updates statistics as needed. It runs once a day together with the
// TRUNCATE checkpoint.
func (d *DB) Optimize(ctx context.Context) error {
	_, err := d.Exec(ctx, "PRAGMA optimize")
	return err
}

// WALWarnBytes is the size above which a single WAL is considered too large: exceeding it usually means a read
// transaction that never ends is blocking the checkpoint.
// Background maintenance logs a warning based on it, and the health endpoint reports walWarning based on it.
const WALWarnBytes int64 = 256 << 20

// WALSize returns the byte size of the two databases' -wal files (0 when missing), for warnings and the status page.
func (d *DB) WALSize() (data, events int64) {
	size := func(name string) int64 {
		st, err := os.Stat(filepath.Join(d.dir, name+"-wal"))
		if err != nil {
			return 0
		}
		return st.Size()
	}
	return size(DataFile), size(EventsFile)
}

// BackupTo uses VACUUM INTO to write each of the two databases as a complete, consistent new file in dir (data.db,
// events.db).
// It runs on a read-only connection and does not block writes; it refuses, rather than overwrites, when a target
// file already exists.
func (d *DB) BackupTo(ctx context.Context, dir string) error {
	targets := map[string]string{"main": filepath.Join(dir, DataFile), EventsSchema: filepath.Join(dir, EventsFile)}
	for _, p := range targets {
		if _, err := os.Stat(p); err == nil {
			return fmt.Errorf("db: backup target %s already exists", p)
		} else if !errors.Is(err, os.ErrNotExist) {
			return err
		}
	}
	c, err := d.r.Conn(ctx)
	if err != nil {
		return err
	}
	defer c.Close()
	// VACUUM INTO does not change the source database, but query_only blocks it anyway; lift it only for this
	// borrow, and if restoring it fails, make the pool discard this connection.
	if _, err := c.ExecContext(ctx, "PRAGMA query_only=0"); err != nil {
		return err
	}
	defer func() {
		if _, err := c.ExecContext(context.WithoutCancel(ctx), "PRAGMA query_only=1"); err != nil {
			_ = c.Raw(func(any) error { return driver.ErrBadConn })
		}
	}()
	for _, schema := range []string{"main", EventsSchema} {
		if _, err := c.ExecContext(ctx, "VACUUM "+schema+" INTO ?", targets[schema]); err != nil {
			return fmt.Errorf("db: back up %s: %w", schema, err)
		}
	}
	return nil
}

// CompactLimits decide when CompactIfMostlyFree rewrites data.db.
type CompactLimits struct {
	// MinFree is how many bytes of free pages there must at least be, and they must be at least half the file.
	MinFree int64
	// MaxLive is how many bytes the pages in use may at most take: the rewrite runs while the server starts, which the
	// desktop app waits 90 s for before it stops the server (and a stopped rewrite is rolled back, to run again at the
	// next start).
	MaxLive int64
}

// DefaultCompactLimits rewrite data.db when at least 1 GiB and half of it are free and at most 3 GiB are in use.
//
// The rewrite takes about as long as the pages in use take to copy three times (a temporary file, the WAL, the file).
// Measured on an M5 Pro Mac with about 8 GiB free: 2.4 GiB in use took 17.8 s, 3 GiB 23.2 s, 4 GiB 37.5 s and
// 4.7 GiB 48 s; files with rows deleted all over were slower (4 GiB in 49.6 s, 3.2 GiB in 36.6 s); a real 2.4 GiB one
// took 20 s with the sqlite3 shell. A new version's first start also copies the databases before migrating them
// (VACUUM INTO, 11 s to 21 s for 3 GiB). At 3 GiB the start therefore stays under about 55 s on that Mac, which leaves
// room for a slower disk; at 4 GiB it could reach about 73 s, too close to the 90 s.
var DefaultCompactLimits = CompactLimits{MinFree: 1 << 30, MaxLive: 3 << 30}

// CompactSkip names the limit that kept CompactIfMostlyFree from rewriting data.db.
type CompactSkip string

const (
	// CompactSkipMinFree: fewer than MinFree bytes are free.
	CompactSkipMinFree CompactSkip = "minFree"
	// CompactSkipHalfFree: less than half the file is free.
	CompactSkipHalfFree CompactSkip = "halfFree"
	// CompactSkipMaxLive: more than MaxLive bytes are in use.
	CompactSkipMaxLive CompactSkip = "maxLive"
)

// CompactResult says whether data.db was rewritten and its size before and after, in bytes.
type CompactResult struct {
	Ran bool
	// Skipped is the limit that stopped the rewrite; empty when it ran.
	Skipped       CompactSkip
	Before, After int64
	Free, Live    int64
}

// CompactIfMostlyFree rewrites data.db without its free pages (VACUUM) when the limits say so; otherwise it only reads
// the page counts. Deleting rows leaves their pages free inside the file: SQLite reuses them for new rows but never
// gives them back to the disk, so after a large clean-up the file keeps its old size until it is rewritten. The
// rewrite holds the write connection for its whole duration, so it is meant for start-up, before anything else uses
// the database. Its temporary copy goes to a file, not to memory. It changes nothing when it fails.
func (d *DB) CompactIfMostlyFree(ctx context.Context, limits CompactLimits) (CompactResult, error) {
	var r CompactResult
	c, release, err := d.acquireWriter(ctx)
	if err != nil {
		return r, err
	}
	defer release()
	counts := func() (size, free int64, err error) {
		var pageSize, pages, freePages int64
		for p, v := range map[string]*int64{"page_size": &pageSize, "page_count": &pages, "freelist_count": &freePages} {
			if err := c.QueryRowContext(ctx, "PRAGMA main."+p).Scan(v); err != nil {
				return 0, 0, fmt.Errorf("db: read %s: %w", p, err)
			}
		}
		return pages * pageSize, freePages * pageSize, nil
	}
	if r.Before, r.Free, err = counts(); err != nil {
		return r, err
	}
	r.Live, r.After = r.Before-r.Free, r.Before
	switch {
	case r.Free < limits.MinFree:
		r.Skipped = CompactSkipMinFree
	case r.Free*2 < r.Before:
		r.Skipped = CompactSkipHalfFree
	case r.Live > limits.MaxLive:
		r.Skipped = CompactSkipMaxLive
	}
	if r.Skipped != "" {
		return r, nil
	}
	bg := context.WithoutCancel(ctx)
	if _, err := c.ExecContext(bg, "PRAGMA temp_store=FILE"); err != nil {
		return r, err
	}
	defer func() {
		if _, err := c.ExecContext(bg, "PRAGMA temp_store=MEMORY"); err != nil {
			_ = c.Raw(func(any) error { return driver.ErrBadConn })
		}
	}()
	if _, err := c.ExecContext(ctx, "VACUUM main"); err != nil {
		return r, fmt.Errorf("db: rewrite %s: %w", DataFile, err)
	}
	r.Ran = true
	if _, err := c.ExecContext(bg, "PRAGMA main.wal_checkpoint(TRUNCATE)"); err != nil {
		return r, fmt.Errorf("db: checkpoint after the rewrite: %w", err)
	}
	if r.After, _, err = counts(); err != nil {
		return r, err
	}
	return r, nil
}
