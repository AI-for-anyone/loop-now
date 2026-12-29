package convimport

import (
	"testing"

	"loop-now/internal/server/modelcatalog"
)

// An imported Claude Code conversation goes to its family's name, which follows the newest version, also when the list
// has the version it ran on; a family without such a name goes to its version, and Codex's to the model it names.
func TestImportedModel(t *testing.T) {
	effort := []string{"medium"}
	s := &Service{Models: modelcatalog.New([]modelcatalog.Provider{
		modelcatalog.ClaudeCodeProvider([]modelcatalog.ClaudeCodeModel{{ID: "opus", Resolved: "claude-opus-5-6", Name: "Opus 5.6", Efforts: effort},
			{ID: "claude-opus-5-5", Resolved: "claude-opus-5-5", Name: "Opus 5.5", Efforts: effort}, {ID: "claude-saga-1", Resolved: "claude-saga-1", Name: "Saga 1", Efforts: effort}}),
		modelcatalog.CodexProvider([]modelcatalog.CodexModel{{ID: "gpt-6-luna"}, {ID: "gpt-6"}}),
	})}
	for _, c := range []struct{ cli, ran, want string }{
		{CLIClaude, "claude-opus-5-5", "opus"},
		{CLIClaude, "claude-opus-5-6", "opus"},
		{CLIClaude, "claude-haiku-4-5-20251001", "haiku"},
		{CLIClaude, "claude-saga-1", "claude-saga-1"},
		{CLIClaude, "", "fable"},
		{CLICodex, "gpt-6", "gpt-6"},
	} {
		if _, got, err := s.model(Conversation{CLI: c.cli, Model: c.ran}); err != nil || got != c.want {
			t.Errorf("%s ran on %q: %q %v, want %q", c.cli, c.ran, got, err, c.want)
		}
	}
}
