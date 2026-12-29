package modelcatalog

import (
	"context"
	"sync"
	"time"

	"loop-now/internal/server/agentruntime"
)

// firstList is a runtime's first list since the start, while it is still to come: read is closed once its CLI answered,
// or could not.
type firstList struct {
	read  chan struct{}
	until time.Time // whoever needs it waits no longer than this
}

// ExpectFirstList tells the registry that the CLI of a runtime is about to list its models for the first time since the
// start: whoever needs a model of it that is not listed waits for that (AwaitModel), at most for the time within. Call
// read once the list is in the catalog, or could not be read; calls after the first do nothing.
func (r *Registry) ExpectFirstList(runtime string, within time.Duration) (read func()) {
	l := &firstList{read: make(chan struct{}), until: time.Now().Add(within)}
	r.mu.Lock()
	defer r.mu.Unlock()
	if r.first == nil {
		r.first = map[string]*firstList{}
	}
	r.first[runtime] = l
	return sync.OnceFunc(func() { close(l.read) })
}

// AwaitModel is for whoever needs a model now. When the catalog does not have it and the first list of its runtime's CLI
// since the start is still to come, it waits for that list; it holds nothing meanwhile and ends when ctx does. It
// reports whether it waited: then the catalog is to be asked again, and so are the Agent's settings, which may have
// changed (also by the list itself). Otherwise it returns at once.
func (r *Registry) AwaitModel(ctx context.Context, provider, modelID string) (waited bool) {
	if r.HasModel(provider, modelID) {
		return false
	}
	r.mu.Lock()
	l := r.first[agentruntime.ForProvider(provider).ID]
	r.mu.Unlock()
	if l == nil {
		return false
	}
	select {
	case <-l.read:
		return false
	default:
	}
	left := time.Until(l.until)
	if left <= 0 {
		return false
	}
	timer := time.NewTimer(left)
	defer timer.Stop()
	select {
	case <-l.read:
	case <-timer.C:
	case <-ctx.Done():
	}
	return true
}

// AwaitModel returns at once: a catalog does not change.
func (c *Catalog) AwaitModel(context.Context, string, string) bool { return false }
