package db

import (
	"context"
	"errors"
	"sync/atomic"
)

// ErrWriteInGuard is the error of a write started from inside a write guard's check (see WithWriteGuard).
var ErrWriteInGuard = errors.New("db: a write guard's check must only read")

type writeGuardKey struct{}

type inGuardKey struct{}

type writeGuard struct {
	check func(context.Context) error
	used  atomic.Bool
}

// WithWriteGuard returns ctx with a check that the first write transaction started with it runs right after BEGIN
// IMMEDIATE, while the transaction holds the single write connection: no other write can commit between the check and
// the transaction's own writes, so a decision the check confirms (an approval that still fits what it was given for)
// holds for the write. An error from the check rolls the transaction back and is returned as its error; later write
// transactions with the same context are not checked again. The check must only read (its reads go to the read-only
// pool and see the latest commit); a write started from inside it fails with ErrWriteInGuard instead of waiting for the
// connection its own transaction holds.
func WithWriteGuard(ctx context.Context, check func(context.Context) error) context.Context {
	return context.WithValue(ctx, writeGuardKey{}, &writeGuard{check: check})
}

// pendingGuard is ctx's write guard when it has not run yet; it is marked as run.
func pendingGuard(ctx context.Context) *writeGuard {
	g, _ := ctx.Value(writeGuardKey{}).(*writeGuard)
	if g == nil || !g.used.CompareAndSwap(false, true) {
		return nil
	}
	return g
}

// insideGuard reports whether ctx is that of a write guard's check.
func insideGuard(ctx context.Context) bool { return ctx.Value(inGuardKey{}) != nil }

// run runs the check with a context that marks it as inside the guard.
func (g *writeGuard) run(ctx context.Context) error {
	return g.check(context.WithValue(ctx, inGuardKey{}, true))
}
