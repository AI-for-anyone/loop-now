package permissions

import (
	"context"
	"testing"

	"github.com/google/uuid"

	"loop-now/internal/server/executor"
)

// A plain single loopctl call is approved at once, for every runtime and also as Codex's network request, without
// recording anything (the Service has no store here: recording would fail). Anything else is asked about.
func TestPlainLoopctlIsApprovedWithoutACard(t *testing.T) {
	s := &Service{}
	for _, kind := range []string{executor.PermissionCommand, executor.PermissionNetwork} {
		for _, runtime := range []string{"claude-code", "codex", "pi", "grok"} {
			q := executor.PermissionAsk{AgentID: uuid.New(), RunID: uuid.New(), Runtime: runtime, Kind: kind, Title: "Run loopctl",
				Command: "loopctl agent create --project p --name n --provider claude-code --model haiku --prompt-file - <<'EOF'\nHi\nEOF"}
			if a := s.AskPermission(context.Background(), q); !a.Approved {
				t.Errorf("%s %s: %+v", runtime, kind, a)
			}
		}
	}
	defer func() {
		if recover() == nil {
			t.Error("a command that is not plain should have been recorded (the nil store panics here)")
		}
	}()
	s.AskPermission(context.Background(), executor.PermissionAsk{Kind: executor.PermissionCommand, Command: "loopctl inbox list; rm -rf ~"})
}
