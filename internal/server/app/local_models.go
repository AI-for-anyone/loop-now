package app

import (
	"context"
	"sync"
	"time"

	"loop-now/internal/server/agentruntime"
	"loop-now/internal/server/modelcatalog"
	"loop-now/internal/server/store"
)

// Defaults for reading a local CLI's model list again when the lists are read (see localModelReader).
const (
	localModelsMaxAge   = time.Minute
	localModelsStaleAge = 10 * time.Second
)

// runtimeListsProvider reports whether provider is one whose models the runtime's local CLI lists (for Pi, every provider
// no other runtime lists).
func runtimeListsProvider(runtime, provider string) bool {
	return agentruntime.ForProvider(provider).ID == runtime
}

// firstReadTimeout bounds the wait for a local CLI's first model list since the start: at startup, before anything is
// dispatched, for Pi's and Claude Code's; for the others' by whoever needs a model that is not listed yet.
const firstReadTimeout = 15 * time.Second

// localModelRefresher reads a local CLI's model list once at startup (unless it was read already), then every interval
// until ctx ends (an interval of 0 reads it only once).
func (a *App) localModelRefresher(ctx context.Context, r *localModelReader, every time.Duration) {
	if !r.wasRead() {
		r.refresh(ctx)
	}
	if every <= 0 {
		return
	}
	t := time.NewTicker(every)
	defer t.Stop()
	for {
		select {
		case <-ctx.Done():
			return
		case <-t.C:
			r.refresh(ctx)
		}
	}
}

// readCodexModels reads the models the local Codex lists once and puts them in the catalog; on failure (Codex not
// installed, cannot list) the catalog keeps the list it had. It reports whether the list may be out of date: Codex
// could not refresh it online (a rejected login, no network) and answered without it, from its cache or the list built
// into its binary.
func (a *App) readCodexModels(ctx context.Context, models *modelcatalog.Registry) bool {
	c, cancel := context.WithTimeout(ctx, 2*time.Minute)
	defer cancel()
	list, err := a.Executor.CodexModels(c)
	if err != nil {
		a.Log.Debug("could not read the models of the local Codex", "err", err)
		return false
	}
	a.logListChange(agentruntime.Codex, models.SetLocalProviders(agentruntime.Codex, []modelcatalog.Provider{modelcatalog.CodexProvider(list.Models)}))
	if list.Cached {
		a.Log.Info("Codex could not refresh its model list online and answered without the online list (from its cache or the list built into it); it is read again at the next chance",
			"loginRejected", list.LoginRejected)
	}
	return list.Cached
}

// readClaudeModels reads the models the local Claude Code offers its login once and puts them in the catalog, first
// without the sizes that are not known yet, then with them; listed is called once the list is there, or cannot be read.
// On failure (Claude Code not installed, signed out, too old) the catalog keeps the list it had: at startup the names
// that follow the newest version.
func (a *App) readClaudeModels(ctx context.Context, models *modelcatalog.Registry, listed func()) bool {
	defer listed()
	c, cancel := context.WithTimeout(ctx, 2*time.Minute)
	defer cancel()
	err := a.Executor.ClaudeModels(c, func(p modelcatalog.Provider) {
		a.logListChange(agentruntime.ClaudeCode, models.SetLocalProviders(agentruntime.ClaudeCode, []modelcatalog.Provider{p}))
		listed()
	})
	if err != nil {
		a.Log.Debug("could not read the models of the local Claude Code", "err", err)
	}
	return false
}

// readPiModels reads the models the local Pi lists for its own login once and puts them in the catalog, one provider per
// Pi provider; on failure (Pi not installed, too old, cannot list) the catalog keeps the list it had. Pi does not say
// whether its list may be out of date.
func (a *App) readPiModels(ctx context.Context, models *modelcatalog.Registry) bool {
	c, cancel := context.WithTimeout(ctx, 2*time.Minute)
	defer cancel()
	list, err := a.Executor.PiModels(c)
	if err != nil {
		a.Log.Debug("could not read the models of the local Pi", "err", err)
		return false
	}
	a.logListChange(agentruntime.Pi, models.SetLocalProviders(agentruntime.Pi, modelcatalog.PiProviders(list)))
	return false
}

// logListChange logs once what a local CLI's new model list changed: the models it left out (kept, and Agents set to
// them still run), the ones it lists again, and the ones dropped after being left out for long.
func (a *App) logListChange(runtime string, change modelcatalog.ListChange) {
	if len(change.Gone) > 0 {
		a.Log.Info("a local CLI's model list left out models it listed before; they are kept, and Agents set to them still run",
			"runtime", runtime, "models", change.Gone)
	}
	if len(change.Back) > 0 {
		a.Log.Info("a local CLI lists again models its list had left out", "runtime", runtime, "models", change.Back)
	}
	if len(change.Forgotten) > 0 {
		a.Log.Info("dropped models a local CLI's list has left out for a day and no Agent is set to",
			"runtime", runtime, "models", change.Forgotten, "after", modelcatalog.KeepUnlisted)
	}
}

// agentSetToModel reports whether an Agent is set to the model (the catalog keeps such a model however long its CLI
// leaves it out); when the database cannot say, it answers yes, so the model is kept until the next read.
func (a *App) agentSetToModel(provider, modelID string) bool {
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	set, err := a.Store.AgentSetToModel(ctx, provider, modelID)
	if err != nil {
		a.Log.Warn("could not read whether an Agent is set to a model a local CLI left out; it is kept for now", "provider", provider, "model", modelID, "err", err)
		return true
	}
	return set
}

// acpProviders build the catalog of each ACP runtime from the models its CLI lists.
var acpProviders = map[string]func([]modelcatalog.LocalModel) modelcatalog.Provider{
	agentruntime.Grok:        modelcatalog.GrokProvider,
	agentruntime.Antigravity: modelcatalog.AntigravityProvider,
}

// readACPModels reads the models the local CLI of an ACP runtime lists once and puts them in the catalog; on failure
// (not installed, not logged in) the catalog keeps the list it had. These CLIs do not say whether the list is out of
// date.
func (a *App) readACPModels(ctx context.Context, models *modelcatalog.Registry, runtime string) bool {
	c, cancel := context.WithTimeout(ctx, 2*time.Minute)
	defer cancel()
	list, err := a.Executor.ACPModels(c, runtime)
	if err != nil {
		a.Log.Debug("could not read the models of a local CLI", "runtime", runtime, "err", err)
		return false
	}
	provider := acpProviders[runtime](list)
	a.logListChange(runtime, models.SetLocalProviders(runtime, []modelcatalog.Provider{provider}))
	a.adoptLevelModels(ctx, provider.ID, list)
	return false
}

// adoptLevelModels moves the Agents saved before a CLI's per-level model ids were merged into one model (Antigravity's
// gemini-4-neon-xhigh, with no level) to the model and that level, so they show and run as the catalog now has them.
func (a *App) adoptLevelModels(ctx context.Context, provider string, list []modelcatalog.LocalModel) {
	ids := map[string]store.LevelModel{}
	for _, m := range list {
		if !m.LevelIDs {
			continue
		}
		for _, level := range m.Efforts {
			ids[modelcatalog.LevelModelID(m.ID, level)] = store.LevelModel{ModelID: m.ID, Level: level}
		}
	}
	if len(ids) == 0 {
		return
	}
	moved, err := a.Store.AdoptLevelModels(ctx, provider, ids)
	switch {
	case err != nil:
		a.Log.Warn("could not move Agents to models with thinking levels; they are moved at the next read", "provider", provider, "err", err)
	case moved > 0:
		a.Log.Info("moved Agents saved with a model id that carries its thinking level to the model and that level", "provider", provider, "agents", moved)
	}
}

// localModelReader decides when a local CLI's model list is read again. Besides the reads at startup and on the timer, a read
// of the model lists (the console opening a model picker) starts one in the background when the list is older than
// maxAge, or than staleAge when the last read said it may be out of date; that read of the lists gets the list as it
// is, the next one the new list. Only one read of a CLI's list runs at a time.
type localModelReader struct {
	maxAge, staleAge time.Duration
	now              func() time.Time
	// read reads the list into the catalog and reports whether it may be out of date.
	read func(ctx context.Context) (stale bool)

	readMu  sync.Mutex // one read at a time
	mu      sync.Mutex
	readAt  time.Time
	stale   bool
	running int
	wg      sync.WaitGroup
}

// refresh reads the list now and waits for it (startup, the timer, GET /runtimes?refresh=true); a read already running
// finishes first.
func (r *localModelReader) refresh(ctx context.Context) {
	r.mu.Lock()
	r.running++
	r.mu.Unlock()
	r.readMu.Lock()
	stale := r.read(ctx)
	r.readMu.Unlock()
	r.mu.Lock()
	r.running--
	r.readAt, r.stale = r.now(), stale
	r.mu.Unlock()
}

// wasRead reports whether the list was read at least once.
func (r *localModelReader) wasRead() bool {
	r.mu.Lock()
	defer r.mu.Unlock()
	return !r.readAt.IsZero()
}

// touch is called when the model lists are read: it starts a background read (under ctx) when one is due and none is
// running, and returns at once.
func (r *localModelReader) touch(ctx context.Context) {
	r.mu.Lock()
	limit := r.maxAge
	if r.stale {
		limit = r.staleAge
	}
	if r.running > 0 || r.now().Sub(r.readAt) < limit || ctx.Err() != nil {
		r.mu.Unlock()
		return
	}
	r.running++ // counted now, so a touch right after does not start another
	r.wg.Add(1)
	r.mu.Unlock()
	go func() {
		defer r.wg.Done()
		r.refresh(ctx)
		r.mu.Lock()
		r.running--
		r.mu.Unlock()
	}()
}

// wait waits for the background reads (tests).
func (r *localModelReader) wait() { r.wg.Wait() }
