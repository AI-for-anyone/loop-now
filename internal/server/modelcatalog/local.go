package modelcatalog

import (
	"slices"

	"loop-now/internal/server/agentruntime"
)

// localSources are the model providers a runtime brings itself, by runtime id, as they are before the CLI was asked:
// Claude Code's are the names every version of it takes; Codex's, Grok's and Antigravity's are empty, and Pi has none,
// until Registry.SetLocalProviders gives the models the local CLI lists.
var localSources = map[string]func() []Provider{
	agentruntime.ClaudeCode:  func() []Provider { return []Provider{ClaudeCodeProvider(nil)} },
	agentruntime.Codex:       func() []Provider { return []Provider{CodexProvider(nil)} },
	agentruntime.Grok:        func() []Provider { return []Provider{GrokProvider(nil)} },
	agentruntime.Antigravity: func() []Provider { return []Provider{AntigravityProvider(nil)} },
}

// localIDs are the ids of the providers the runtime always has (its registry entry's); none for Pi, whose providers are
// the ones its CLI lists.
func localIDs(runtime string) []string {
	rt, ok := agentruntime.ByID(runtime)
	if !ok {
		return nil
	}
	return rt.Providers
}

// LocalCommandDefaultModel is the one model of a local ACP command's provider: whatever model the program uses by
// default (its own model list is known only once a session is open).
const LocalCommandDefaultModel = "default"

// LocalCommandProvider is the catalog of a local ACP command's runtime: one provider of the runtime's id and name, with
// the program's default model.
func LocalCommandProvider(rt agentruntime.Runtime) Provider {
	return LocalCLIProvider(rt.ID, rt.Name, []LocalModel{{ID: LocalCommandDefaultModel, Name: "Default model"}})
}

// withLocal returns base plus the providers the runtimes bring themselves (in registry order): the ones a runtime's
// CLI listed (listed, by runtime id) or else its local source. The ids of the providers a runtime other than the
// default one (Pi) runs are reserved: a provider Pi lists under such an id (a custom one from its models.json), and one
// in base with the id of any provider a runtime brings, are not published.
func withLocal(base *Catalog, listed map[string][]Provider) *Catalog {
	reserved := map[string]bool{}
	for _, rt := range agentruntime.All() {
		for _, id := range rt.Providers {
			reserved[id] = true
		}
	}
	var local []Provider
	for _, rt := range agentruntime.All() {
		switch providers, ok := listed[rt.ID]; {
		case ok && rt.IsDefault():
			local = append(local, slices.DeleteFunc(slices.Clone(providers), func(p Provider) bool { return reserved[p.ID] })...)
		case ok:
			local = append(local, providers...)
		case rt.Command != nil:
			local = append(local, LocalCommandProvider(rt))
		case localSources[rt.ID] != nil:
			local = append(local, localSources[rt.ID]()...)
		}
	}
	for _, p := range local {
		reserved[p.ID] = true
	}
	providers := make([]Provider, 0, len(local))
	if base != nil {
		for _, p := range base.Providers {
			if !reserved[p.ID] {
				providers = append(providers, p)
			}
		}
	}
	return New(append(providers, local...))
}
