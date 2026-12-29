package modelcatalog

import (
	"context"
	"testing"
	"time"

	"loop-now/internal/server/agentruntime"
)

// waits calls AwaitModel and returns what it reports and how long it took.
func waits(ctx context.Context, r *Registry, provider, model string) (bool, time.Duration) {
	began := time.Now()
	return r.AwaitModel(ctx, provider, model), time.Since(began)
}

func TestAwaitModel(t *testing.T) {
	codex := agentruntime.Codex
	list := []Provider{CodexProvider([]CodexModel{{ID: "gpt-test"}})}
	id := list[0].ID
	at := func(what string, waited bool, took time.Duration, want bool, from, to time.Duration) {
		t.Helper()
		if waited != want || took < from || took > to {
			t.Errorf("%s: waited %t for %s", what, waited, took)
		}
	}
	const once, short = 0, 50 * time.Millisecond

	r := NewRegistry(nil)
	waited, took := waits(t.Context(), r, id, "gpt-test")
	at("no list is to come", waited, took, false, once, short)

	read := r.ExpectFirstList(codex, 10*time.Second)
	go func() {
		time.Sleep(2 * short)
		r.SetLocalProviders(codex, list)
		time.Sleep(short) // Agents may still be moved to the models of the list
		read()
	}()
	waited, took = waits(t.Context(), r, id, "gpt-test")
	at("the list comes", waited, took, true, 3*short, time.Second)
	if !r.HasModel(id, "gpt-test") {
		t.Error("the model is there after the wait")
	}
	waited, took = waits(t.Context(), r, id, "gpt-gone")
	at("a model the list does not have", waited, took, false, once, short)
	read() // once more is nothing

	r = NewRegistry(nil)
	r.ExpectFirstList(codex, 10*time.Second)
	r.SetLocalProviders(codex, list)
	waited, took = waits(t.Context(), r, id, "gpt-test")
	at("the model is there already", waited, took, false, once, short)
	waited, took = waits(t.Context(), r, "anthropic", "claude")
	at("another runtime's model", waited, took, false, once, short)
	ctx, cancel := context.WithTimeout(t.Context(), 2*short)
	defer cancel()
	waited, took = waits(ctx, r, id, "gpt-other")
	at("whoever waits is stopped", waited, took, true, short, time.Second)

	r = NewRegistry(nil)
	r.ExpectFirstList(codex, 2*short)
	waited, took = waits(t.Context(), r, id, "gpt-test")
	at("the list does not come", waited, took, true, short, time.Second)
	waited, took = waits(t.Context(), r, id, "gpt-test")
	at("the next one", waited, took, false, once, short)
}
