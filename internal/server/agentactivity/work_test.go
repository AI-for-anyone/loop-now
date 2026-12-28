package agentactivity

import (
	"strings"
	"testing"
	"unicode/utf8"

	"github.com/google/uuid"

	"loop-now/internal/server/toolcommand"
)

func wantNow(t *testing.T, w *Work, turn uuid.UUID, when, kind, text string) {
	t.Helper()
	if k, s := w.Now(turn); k != kind || s != text {
		t.Fatalf("%s: %q %q, want %q %q", when, k, s, kind, text)
	}
}

func command(id, line string) map[string]any {
	return map[string]any{"toolCallId": id, "toolName": "Bash", "command": line}
}

func target(id, kind, what string) map[string]any {
	return map[string]any{"toolCallId": id, "toolName": "Read", "kind": kind, "target": what}
}

func TestWorkNow(t *testing.T) {
	var w Work // the zero value is ready
	turn, other := uuid.New(), uuid.New()
	wantNow(t, &w, turn, "unknown turn", "", "")
	w.Begin(turn)
	w.Begin(other)
	wantNow(t, &w, turn, "thinking", "", "")

	// A command is told before or after its tool starts.
	w.Detail(turn, EventCommand, command("1", "npm run db:migrate\necho done"))
	wantNow(t, &w, turn, "told, not started", "", "")
	w.Tool(turn, "1", "Bash", "started")
	wantNow(t, &w, turn, "a command", KindCommand, "npm run db:migrate")
	wantNow(t, &w, other, "another turn", "", "")
	w.Tool(turn, "1", "Bash", "succeeded")
	wantNow(t, &w, turn, "ended", "", "")
	w.Detail(turn, EventCommand, command("1", "too late"))
	wantNow(t, &w, turn, "told after it ended", "", "")

	w.Tool(turn, "2", "Read", "started")
	wantNow(t, &w, turn, "a tool", KindTool, "Read")
	w.Detail(turn, EventTarget, target("2", "files", "src/a.go"))
	wantNow(t, &w, turn, "a file", KindTool, "Read src/a.go")

	// Several at once: the one that started last, then the ones before it.
	w.Tool(turn, "3", "Bash", "started")
	w.Detail(turn, EventCommand, command("3", "go test ./..."))
	wantNow(t, &w, turn, "the later one", KindCommand, "go test ./...")
	w.Tool(turn, "2", "Read", "started") // said again: not a new start
	wantNow(t, &w, turn, "a start said twice", KindCommand, "go test ./...")
	w.Tool(turn, "3", "Bash", "failed")
	wantNow(t, &w, turn, "back to the earlier one", KindTool, "Read src/a.go")

	w.End(turn)
	wantNow(t, &w, turn, "ended turn", "", "")
	w.Tool(turn, "4", "Bash", "started")
	wantNow(t, &w, turn, "a tool told after the end", "", "")
	if len(w.turns) != 1 {
		t.Fatalf("%d turns are kept, want the one at work", len(w.turns))
	}
}

// What the run record hides is hidden here too, and a long line is cut: a path keeps its end.
func TestWorkNowHidesAndCuts(t *testing.T) {
	var w Work
	turn := uuid.New()
	w.Begin(turn)
	w.Tool(turn, "1", "Bash", "started")
	w.Detail(turn, EventCommand, command("1", "deploy \\\n  --token=abc123"))
	wantNow(t, &w, turn, "a command with credentials", KindCommand, toolcommand.Hidden)
	w.Tool(turn, "2", "WebSearch", "started")
	w.Detail(turn, EventTarget, target("2", "query", "password=hunter2"))
	wantNow(t, &w, turn, "a query with credentials", KindTool, "WebSearch "+toolcommand.HiddenQuery)
	w.Tool(turn, "3", "Read", "started")
	w.Detail(turn, EventTarget, target("3", "files", strings.Repeat("deep/", 60)+"name.go"))
	_, text := w.Now(turn)
	if utf8.RuneCountInString(text) > MaxChars || !strings.HasPrefix(text, "Read …") || !strings.HasSuffix(text, "deep/name.go") {
		t.Fatalf("a long path: %q", text)
	}
	w.Tool(turn, "4", "Grep", "started")
	w.Detail(turn, EventTarget, target("4", "query", "first words "+strings.Repeat("and more ", 30)))
	_, text = w.Now(turn)
	if utf8.RuneCountInString(text) != MaxChars || !strings.HasPrefix(text, "Grep first words and more") || !strings.HasSuffix(text, "…") {
		t.Fatalf("a long query: %q", text)
	}
	w.Tool(turn, "5", "", "started")
	wantNow(t, &w, turn, "a tool without a name", "", "")
}

func TestWorkLastWords(t *testing.T) {
	var w Work
	turn := uuid.New()
	w.Words(turn, "Not begun.")
	if got := w.LastWords(turn, "The reply."); got != "The reply." {
		t.Fatalf("a turn that is not worked on: %q", got)
	}
	w.Begin(turn)
	if got := w.LastWords(turn, "The reply."); got != "The reply." {
		t.Fatalf("nothing said: %q", got)
	}
	w.Words(turn, "First. ")
	w.Tool(turn, "1", "Read", "started")
	w.Tool(turn, "1", "Read", "succeeded")
	w.Words(turn, "\n\nThen ")
	w.Tool(turn, "1", "Read", "started") // said again: not a new start
	w.Words(turn, "this.")
	if got := w.LastWords(turn, "First. \n\nThen this.\n"); got != "Then this.\n" {
		t.Fatalf("after the tool: %q", got)
	}
	// The runtime's own final text wins when it says something else.
	if got := w.LastWords(turn, "Something else."); got != "Something else." {
		t.Fatalf("another final text: %q", got)
	}
	// Only the beginning of long words is kept: enough to find them again.
	w.Tool(turn, "2", "Read", "started")
	w.Words(turn, "At last:")
	more := strings.Repeat("长", 3000)
	for range 5 {
		w.Words(turn, more)
	}
	last := "At last:" + strings.Repeat(more, 5)
	if got := w.LastWords(turn, "First.\n\n"+last); got != last || len(w.turns[turn].said) > maxWords+len(more) {
		t.Fatalf("long words: %d bytes, want %d; %d kept", len(got), len(last), len(w.turns[turn].said))
	}
	w.End(turn)
}
