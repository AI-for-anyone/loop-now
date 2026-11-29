package modelcatalog

import (
	"slices"
	"sync"
	"sync/atomic"
)

// Registry atomically publishes complete catalog snapshots; saving the config never exposes a half-merged catalog.
// Published catalog = Pi catalog (built-in plus models.json, given by Replace) + the providers of local CLIs (Claude
// Code's fixed, Codex's as the local Codex lists them, given by SetLocalProviders).
type Registry struct {
	current atomic.Pointer[Catalog]
	mu      sync.Mutex
	base    *Catalog
	local   map[string][]Provider
}

func NewRegistry(initial *Catalog) *Registry {
	r := &Registry{base: initial, local: map[string][]Provider{}}
	r.current.Store(withLocal(initial, nil))
	return r
}

// SetLocalProviders replaces the providers a runtime brings itself with the ones its CLI listed (such as the models the
// local Codex lists for its login).
func (r *Registry) SetLocalProviders(runtime string, providers []Provider) {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.local[runtime] = slices.Clone(providers)
	r.current.Store(withLocal(r.base, r.local))
}

func (r *Registry) Snapshot() *Catalog { return r.current.Load() }

// RuntimesChanged rebuilds the catalog after the runtimes changed (a local ACP command was added, changed or removed),
// so their providers come and go.
func (r *Registry) RuntimesChanged() {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.current.Store(withLocal(r.base, r.local))
}

// Replace replaces the Pi catalog part; the providers of local CLIs are kept.
func (r *Registry) Replace(c *Catalog) {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.base = c
	r.current.Store(withLocal(c, r.local))
}

func (r *Registry) Provider(id string) (*Provider, bool) {
	return r.Snapshot().Provider(id)
}
func (r *Registry) HasModel(provider, model string) bool {
	return r.Snapshot().HasModel(provider, model)
}
func (r *Registry) ResolveThinking(provider, model string, selected *string) (string, error) {
	return r.Snapshot().ResolveThinking(provider, model, selected)
}
func (r *Registry) SupportsImages(provider, model string) bool {
	return r.Snapshot().SupportsImages(provider, model)
}
func (r *Registry) ModelsJSONFor(provider string) ([]byte, string) {
	return r.Snapshot().ModelsJSONFor(provider)
}
