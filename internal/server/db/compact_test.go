package db

import (
	"context"
	"strings"
	"testing"
)

// A data.db that is mostly free pages after a large delete is rewritten to the size of what it holds, keeping every
// row; a file with too little free space, not mostly free, or holding more than MaxLive, is left as it is, and the
// result names the limit that stopped it.
func TestCompactIfMostlyFree(t *testing.T) {
	d := openTest(t)
	ctx := context.Background()
	mustExec(t, d, `CREATE TABLE t (id INTEGER PRIMARY KEY, v TEXT NOT NULL) STRICT`)
	row := strings.Repeat("x", 64<<10)
	for i := range 160 {
		mustExec(t, d, `INSERT INTO t (id, v) VALUES (?, ?)`, i, row)
	}
	limits := CompactLimits{MinFree: 1 << 20, MaxLive: 1 << 30}
	if r, err := d.CompactIfMostlyFree(ctx, limits); err != nil || r.Ran || r.Skipped != CompactSkipMinFree {
		t.Fatalf("a full file was rewritten, or not for MinFree: %+v %v", r, err)
	}
	// A quarter of the file free: more than MinFree, less than half.
	mustExec(t, d, `DELETE FROM t WHERE id >= 120`)
	if r, err := d.CompactIfMostlyFree(ctx, limits); err != nil || r.Ran || r.Skipped != CompactSkipHalfFree || r.Free < limits.MinFree {
		t.Fatalf("a file less than half free was rewritten, or not for half free: %+v %v", r, err)
	}
	mustExec(t, d, `DELETE FROM t WHERE id >= 20`)
	if r, err := d.CompactIfMostlyFree(ctx, CompactLimits{MinFree: 1 << 20, MaxLive: 512 << 10}); err != nil || r.Ran ||
		r.Skipped != CompactSkipMaxLive || r.Live <= 512<<10 || r.After != r.Before {
		t.Fatalf("a file holding more than MaxLive was rewritten, or not for MaxLive: %+v %v", r, err)
	}
	r, err := d.CompactIfMostlyFree(ctx, limits)
	if err != nil || !r.Ran || r.Skipped != "" || r.After >= r.Before/2 || r.Free < 8<<20 {
		t.Fatalf("compact: %+v %v", r, err)
	}
	var n int
	var total int64
	if err := d.QueryRow(ctx, `SELECT count(*), sum(length(v)) FROM t`).Scan(&n, &total); err != nil || n != 20 || total != int64(20*len(row)) {
		t.Fatalf("rows after the rewrite: %d %d %v", n, total, err)
	}
	if again, err := d.CompactIfMostlyFree(ctx, limits); err != nil || again.Ran || again.Free != 0 || again.Skipped != CompactSkipMinFree {
		t.Fatalf("a second call rewrote again: %+v %v", again, err)
	}
	// The write connection still works after the rewrite.
	mustExec(t, d, `INSERT INTO t (id, v) VALUES (1000, 'after')`)
}

// Every connection bounds how much ANALYZE (run by the daily PRAGMA optimize) reads.
func TestConnectionsLimitAnalysis(t *testing.T) {
	d := openTest(t)
	ctx := context.Background()
	var limit int
	if err := d.QueryRow(ctx, `PRAGMA analysis_limit`).Scan(&limit); err != nil || limit != 1000 {
		t.Fatalf("read connection analysis_limit = %d %v", limit, err)
	}
	if err := d.InTx(ctx, func(tx *Tx) error { return tx.QueryRow(ctx, `PRAGMA analysis_limit`).Scan(&limit) }); err != nil || limit != 1000 {
		t.Fatalf("write connection analysis_limit = %d %v", limit, err)
	}
}
