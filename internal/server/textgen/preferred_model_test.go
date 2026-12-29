package textgen

import (
	"testing"

	"loop-now/internal/server/modelcatalog"
)

// Automatic still writes with Claude Code's haiku, the name, when the list has the versions of its family too.
func TestAutomaticWritesWithTheNameNotAVersion(t *testing.T) {
	models := modelcatalog.ClaudeCodeProvider([]modelcatalog.ClaudeCodeModel{{ID: "haiku", Resolved: "claude-haiku-5-5", Name: "Haiku 5.5", Efforts: []string{"low"}},
		{ID: "claude-haiku-4-5-20251001", Resolved: "claude-haiku-4-5-20251001", Name: "Haiku 4.5"}}).Models
	if m := preferredModel(models, []string{"haiku"}); m.ID != "haiku" {
		t.Fatalf("writes with %s", m.ID)
	}
}
