package runtimes

import (
	"testing"

	"loop-now/internal/server/agentruntime"
)

// Every built-in runtime has a probe that checks its CLI on this computer (local ACP commands are checked by their
// command).
func TestEveryRuntimeHasAStatus(t *testing.T) {
	for _, rt := range agentruntime.All() {
		if _, probe := probes[rt.ID]; !probe && rt.Command == nil {
			t.Errorf("%s has no probe", rt.ID)
		}
	}
	for id := range probes {
		if !agentruntime.Known(id) {
			t.Errorf("probe for unknown runtime %s", id)
		}
	}
}
