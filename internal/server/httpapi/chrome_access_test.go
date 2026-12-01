package httpapi_test

import (
	"testing"

	"loop-now/internal/server/apitypes"
	"loop-now/internal/server/modelcatalog"
)

// An Agent can be allowed to use the person's Chrome on create and update. It is off by default, an update without it
// keeps it, and a change bumps the config version (Claude Code restarts with the new flag at the next message).
func TestAgentChromeAccess(t *testing.T) {
	e := newEnv(t)
	e.api.Config.Models = modelcatalog.New("1", nil, []modelcatalog.Provider{modelcatalog.ClaudeCodeProvider()})
	claude := map[string]any{"provider": "claude-code", "modelId": "opus"}
	plain := decode[apitypes.Agent](t, e.expect(201, "POST", e.agents(), map[string]any{"name": "plain", "model": claude}))
	if plain.ChromeAccess {
		t.Fatalf("off by default: %+v", plain)
	}
	a := decode[apitypes.Agent](t, e.expect(201, "POST", e.agents(), map[string]any{"name": "browser", "model": claude, "chromeAccess": true}))
	if !a.ChromeAccess {
		t.Fatalf("created: %+v", a)
	}
	kept := decode[apitypes.Agent](t, e.expect(200, "PATCH", "/agents/"+a.ID.String(), map[string]any{"name": "browser-2"}))
	if !kept.ChromeAccess || kept.ConfigVersion != a.ConfigVersion {
		t.Fatalf("an update without it keeps it: %+v", kept)
	}
	off := decode[apitypes.Agent](t, e.expect(200, "PATCH", "/agents/"+a.ID.String(), map[string]any{"chromeAccess": false}))
	if off.ChromeAccess || off.ConfigVersion != a.ConfigVersion+1 {
		t.Fatalf("turned off: %+v", off)
	}
	if got := decode[apitypes.Agent](t, e.expect(200, "GET", "/agents/"+a.ID.String(), nil)); got.ChromeAccess {
		t.Fatalf("read back: %+v", got)
	}
}
