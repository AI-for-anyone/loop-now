package modelcatalog

import "loop-now/internal/server/picli"

// PiProviders are the catalog of the Pi runtime: the models the pi on this computer lists for its own login, one
// provider per Pi provider, in the order Pi lists them. Pi gives each model its thinking levels, context window and
// maximum output.
func PiProviders(models []picli.Model) []Provider {
	var out []Provider
	at := map[string]int{}
	for _, m := range models {
		i, ok := at[m.Provider]
		if !ok {
			i = len(out)
			at[m.Provider] = i
			out = append(out, Provider{ID: m.Provider, Models: []Model{}})
		}
		out[i].Models = append(out[i].Models, Model{ID: m.ID, Name: m.Name, Reasoning: m.Reasoning, ThinkingLevels: m.ThinkingLevels,
			DefaultThinkingLevel: m.DefaultThinkingLevel, ContextWindow: m.ContextWindow, MaxTokens: m.MaxTokens, Input: m.Input})
	}
	return out
}
