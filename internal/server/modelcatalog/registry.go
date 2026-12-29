package modelcatalog

import (
	"slices"
	"sync"
	"sync/atomic"
	"time"
)

// KeepUnlisted is how long a model a local CLI listed before and leaves out now stays in the catalog when no Agent is
// set to it (see Registry.SetLocalProviders).
const KeepUnlisted = 24 * time.Hour

// Registry atomically publishes complete catalog snapshots. Published catalog = the providers the runtimes bring (as
// their CLIs on this computer list them, given by SetLocalProviders) + the fixed providers it was made with (tests).
type Registry struct {
	current atomic.Pointer[Catalog]
	mu      sync.Mutex
	base    *Catalog
	// local are the providers each runtime's CLI listed, by runtime id, with the models they left out but are kept.
	local map[string][]Provider
	// unlisted are the kept models, by provider id and model id: when the CLI first left each out.
	unlisted map[string]map[string]time.Time
	// first are the first lists since the start, by runtime id (see ExpectFirstList).
	first map[string]*firstList
	now   func() time.Time
	inUse func(provider, modelID string) bool
}

// NewRegistry makes a registry with the runtimes' providers and the fixed providers of initial (nil: none).
func NewRegistry(initial *Catalog) *Registry {
	if initial == nil {
		initial = New(nil)
	}
	r := &Registry{base: initial, local: map[string][]Provider{}, unlisted: map[string]map[string]time.Time{}, now: time.Now}
	r.current.Store(withLocal(initial, nil))
	return r
}

// ListChange is what a CLI's new model list changed, by model id (sorted): Gone are the models it left out for the
// first time (kept for now), Back the kept ones it lists again, Forgotten the ones left out longer than KeepUnlisted
// that no Agent is set to (dropped).
type ListChange struct {
	Gone, Back, Forgotten []string
}

// KeepModelsInUse sets how the registry asks whether an Agent is set to a model: a model an Agent is set to is kept
// however long its CLI leaves it out. Without it no Agent is.
func (r *Registry) KeepModelsInUse(inUse func(provider, modelID string) bool) {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.inUse = inUse
}

// SetLocalProviders replaces the providers a runtime brings itself with the ones its CLI listed (such as the models the
// local Codex lists for its login). A CLI's list can leave out for a while a model it listed a minute ago (Codex
// answering without its online list, Google not offering a model to Antigravity for a minute), so a model it listed
// before and leaves out now is kept, in its place and as it was listed, until the CLI lists it again, or until it was
// left out for KeepUnlisted and no Agent is set to it. Runs of an Agent set to a kept model go ahead with its saved id
// and level, and the CLI decides. A provider the CLI listed before and leaves out whole (Pi, logged out of one of its
// providers) keeps its models the same way, after the listed ones.
func (r *Registry) SetLocalProviders(runtime string, providers []Provider) ListChange {
	r.mu.Lock()
	defer r.mu.Unlock()
	providers = slices.Clone(providers)
	for _, b := range r.local[runtime] {
		if !slices.ContainsFunc(providers, func(p Provider) bool { return p.ID == b.ID }) {
			providers = append(providers, Provider{ID: b.ID, Name: b.Name})
		}
	}
	var change ListChange
	for i := range providers {
		providers[i] = r.keepUnlisted(r.local[runtime], providers[i], &change)
	}
	providers = slices.DeleteFunc(providers, func(p Provider) bool { return len(p.Models) == 0 && !slices.Contains(localIDs(runtime), p.ID) })
	slices.Sort(change.Gone)
	slices.Sort(change.Back)
	slices.Sort(change.Forgotten)
	r.local[runtime] = providers
	r.current.Store(withLocal(r.base, r.local))
	return change
}

// keepUnlisted returns p, as its CLI listed it now, with the models of the same provider in before (as published
// until now) that p leaves out and are still kept, each right after the model it followed in before. r.mu is held.
func (r *Registry) keepUnlisted(before []Provider, p Provider, change *ListChange) Provider {
	listed := map[string]bool{}
	for _, m := range p.Models {
		listed[m.ID] = true
	}
	unlisted := r.unlisted[p.ID]
	for id := range unlisted {
		if listed[id] {
			change.Back = append(change.Back, id)
			delete(unlisted, id)
		}
	}
	i := slices.IndexFunc(before, func(b Provider) bool { return b.ID == p.ID })
	if i < 0 {
		return p
	}
	now := r.now()
	models := slices.Clone(p.Models)
	at := 0 // where the next kept model goes: after the last model of before placed so far
	for _, m := range before[i].Models {
		if listed[m.ID] {
			at = slices.IndexFunc(models, func(n Model) bool { return n.ID == m.ID }) + 1
			continue
		}
		since, kept := unlisted[m.ID]
		if !kept {
			since = now
			change.Gone = append(change.Gone, m.ID)
		}
		if now.Sub(since) >= KeepUnlisted && (r.inUse == nil || !r.inUse(p.ID, m.ID)) {
			change.Forgotten = append(change.Forgotten, m.ID)
			delete(unlisted, m.ID)
			continue
		}
		if unlisted == nil {
			unlisted = map[string]time.Time{}
			r.unlisted[p.ID] = unlisted
		}
		unlisted[m.ID] = since
		models = slices.Insert(models, at, m)
		at++
	}
	p.Models = models
	return p
}

func (r *Registry) Snapshot() *Catalog { return r.current.Load() }

// RuntimesChanged rebuilds the catalog after the runtimes changed (a local ACP command was added, changed or removed),
// so their providers come and go.
func (r *Registry) RuntimesChanged() {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.current.Store(withLocal(r.base, r.local))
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
