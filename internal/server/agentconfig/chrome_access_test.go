package agentconfig_test

import (
	"context"
	"testing"

	"loop-now/internal/server/agentconfig"
)

// The Agent's Chrome access is stored on create and update and goes into its start snapshot; a change bumps the config
// version, so its CLI restarts with the next message.
func TestChromeAccessSnapshot(t *testing.T) {
	e := localAgentsEnv(t)
	ctx := context.Background()
	a, err := e.svc.CreateAgentWithSettings(ctx, e.scope, "browser", "claude-code", "opus", "", nil, nil,
		agentconfig.AgentSettings{ChromeAccess: boolPtr(true)})
	if err != nil || !a.ChromeAccess {
		t.Fatalf("created: %+v %v", a, err)
	}
	if snap, err := e.svc.ExecutionSnapshot(ctx, a.ID); err != nil || !snap.ChromeAccess {
		t.Fatalf("snapshot: %v %v", snap.ChromeAccess, err)
	}
	b, err := e.svc.UpdateAgent(ctx, a.ID, agentconfig.AgentPatch{ChromeAccess: boolPtr(false)})
	if err != nil || b.ChromeAccess || b.ConfigVersion != a.ConfigVersion+1 {
		t.Fatalf("turned off: %+v %v", b, err)
	}
	if snap, err := e.svc.ExecutionSnapshot(ctx, a.ID); err != nil || snap.ChromeAccess {
		t.Fatalf("snapshot after turning it off: %v %v", snap.ChromeAccess, err)
	}
	if plain := e.agent(t); plain.ChromeAccess {
		t.Fatalf("off by default: %+v", plain)
	}
}
