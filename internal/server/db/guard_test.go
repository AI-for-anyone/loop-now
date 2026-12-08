package db

import (
	"context"
	"errors"
	"sync"
	"testing"
	"time"
)

// A write guard runs once, at the start of the first write transaction started with its context, while that
// transaction holds the write connection: no other write commits between the check and the transaction's own writes.
func TestWriteGuard(t *testing.T) {
	d := openTest(t)
	ctx := context.Background()
	mustExec(t, d, `CREATE TABLE t (id INTEGER PRIMARY KEY, v TEXT NOT NULL) STRICT`)
	count := func() int {
		var n int
		if err := d.QueryRow(ctx, `SELECT count(*) FROM t`).Scan(&n); err != nil {
			t.Fatal(err)
		}
		return n
	}

	// A failing check rolls the transaction back and is its error.
	refused := errors.New("the card no longer fits")
	gctx := WithWriteGuard(ctx, func(context.Context) error { return refused })
	if _, err := d.Exec(gctx, `INSERT INTO t (v) VALUES ('a')`); !errors.Is(err, refused) || count() != 0 {
		t.Fatalf("refused guard: %v, rows %d", err, count())
	}

	// A passing check runs once: later transactions with the same context are not checked again.
	runs := 0
	gctx = WithWriteGuard(ctx, func(context.Context) error { runs++; return nil })
	for range 2 {
		if _, err := d.Exec(gctx, `INSERT INTO t (v) VALUES ('b')`); err != nil {
			t.Fatal(err)
		}
	}
	if runs != 1 || count() != 2 {
		t.Fatalf("runs %d, rows %d", runs, count())
	}

	// The check sees the latest committed state, and a writer waiting meanwhile commits only after the transaction.
	var wg sync.WaitGroup
	order := make(chan string, 2)
	gctx = WithWriteGuard(ctx, func(gc context.Context) error {
		var n int
		if err := d.QueryRow(gc, `SELECT count(*) FROM t`).Scan(&n); err != nil || n != 2 {
			t.Errorf("the check read %d rows (%v)", n, err)
		}
		wg.Add(1)
		go func() {
			defer wg.Done()
			if _, err := d.Exec(ctx, `INSERT INTO t (v) VALUES ('other')`); err != nil {
				t.Error(err)
			}
			order <- "other"
		}()
		time.Sleep(50 * time.Millisecond)
		return nil
	})
	if err := d.InTx(gctx, func(tx *Tx) error { _, err := tx.Exec(ctx, `INSERT INTO t (v) VALUES ('guarded')`); return err }); err != nil {
		t.Fatal(err)
	}
	order <- "guarded"
	wg.Wait()
	if first := <-order; first != "guarded" {
		t.Fatalf("a write committed between the check and the guarded write: %s", first)
	}

	// The check may only read: a write from inside it fails at once instead of waiting for the connection it holds.
	gctx = WithWriteGuard(ctx, func(ctx context.Context) error {
		_, err := d.Exec(ctx, `INSERT INTO t (v) VALUES ('inside')`)
		return err
	})
	if _, err := d.Exec(gctx, `INSERT INTO t (v) VALUES ('c')`); !errors.Is(err, ErrWriteInGuard) {
		t.Fatalf("write inside the check: %v", err)
	}
}
