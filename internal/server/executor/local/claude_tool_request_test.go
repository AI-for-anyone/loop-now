package local

import (
	"encoding/json"
	"strconv"
	"strings"
	"testing"

	"loop-now/internal/server/executor"
	"loop-now/internal/server/executor/local/ccstream"
)

func claudeAsk(t *testing.T, tool string, input any) (kind, title, detail string) {
	t.Helper()
	raw, err := json.Marshal(input)
	if err != nil {
		t.Fatal(err)
	}
	return claudeToolRequest(ccstream.ToolPermission{ToolName: tool, Input: raw})
}

// noEscapes fails when a detail still reads as JSON source: escaped HTML characters or written-out line breaks.
func noEscapes(t *testing.T, detail string) {
	t.Helper()
	for _, esc := range []string{`\u003c`, `\u003e`, `\u0026`, `\n`, `\"`} {
		if strings.Contains(detail, esc) {
			t.Errorf("detail has %s:\n%s", esc, detail)
		}
	}
}

// An Edit is the file's path and the lines its old text and new text differ in: shared lines unchanged, the rest
// removed and added, with the real characters.
func TestClaudeEditIsADiff(t *testing.T) {
	kind, title, detail := claudeAsk(t, "Edit", map[string]any{"file_path": "/w/site/index.html",
		"old_string":  "      <g class=\"wing\" transform=\"translate(170 160)\">\n        <path d=\"M0 0\"/>\n      </g>",
		"new_string":  "      <g class=\"wing\" transform=\"translate(170 160)\">\n        <path d=\"M0 0 L4 4\"/>\n      </g>",
		"replace_all": false})
	want := "/w/site/index.html\n" +
		"       <g class=\"wing\" transform=\"translate(170 160)\">\n" +
		"-        <path d=\"M0 0\"/>\n" +
		"+        <path d=\"M0 0 L4 4\"/>\n" +
		"       </g>"
	if kind != executor.PermissionFileChange || title != "Edit /w/site/index.html" || detail != want {
		t.Fatalf("%s %q:\n%s\nwant\n%s", kind, title, detail, want)
	}
	noEscapes(t, detail)
}

// replace_all is said in a line of its own after the path.
func TestClaudeEditReplaceAll(t *testing.T) {
	_, _, detail := claudeAsk(t, "Edit", map[string]any{"file_path": "/w/a.go", "old_string": "foo", "new_string": "bar", "replace_all": true})
	if want := "/w/a.go\nReplaces every occurrence\n-foo\n+bar"; detail != want {
		t.Fatalf("%q", detail)
	}
}

// A MultiEdit shows each edit in turn, each part labelled.
func TestClaudeMultiEditShowsEachEdit(t *testing.T) {
	kind, title, detail := claudeAsk(t, "MultiEdit", map[string]any{"file_path": "/w/a.md", "edits": []any{
		map[string]any{"old_string": "# Title", "new_string": "# Better <title>"},
		map[string]any{"old_string": "a & b", "new_string": "a and b", "replace_all": true}}})
	want := "/w/a.md\n@@ Edit 1 of 2\n-# Title\n+# Better <title>\n@@ Edit 2 of 2, replaces every occurrence\n-a & b\n+a and b"
	if kind != executor.PermissionFileChange || title != "MultiEdit /w/a.md" || detail != want {
		t.Fatalf("%s %q:\n%s", kind, title, detail)
	}
}

// A Write is the path and the whole new content, every line added.
func TestClaudeWriteIsTheContent(t *testing.T) {
	kind, title, detail := claudeAsk(t, "Write", map[string]any{"file_path": "/w/new.html",
		"content": "<!doctype html>\n<p class=\"x\">Tom & Jerry</p>\n\n- not a removal\n"})
	want := "/w/new.html\n+<!doctype html>\n+<p class=\"x\">Tom & Jerry</p>\n+\n+- not a removal"
	if kind != executor.PermissionFileChange || title != "Write /w/new.html" || detail != want {
		t.Fatalf("%s %q:\n%s", kind, title, detail)
	}
	if _, _, detail := claudeAsk(t, "Write", map[string]any{"file_path": "/w/empty.txt", "content": ""}); detail != "/w/empty.txt\nEmpty file" {
		t.Fatalf("empty: %q", detail)
	}
}

// A long Write is clipped (as every detail is) at a line's end, saying how many lines were left out.
func TestClaudeLongWriteIsClipped(t *testing.T) {
	content := strings.Repeat("<li>an item of the list</li>\n", 2000)
	_, _, detail := claudeAsk(t, "Write", map[string]any{"file_path": "/w/long.html", "content": content})
	clipped := executor.ClipDetail(detail)
	lines := strings.Split(clipped, "\n")
	last := lines[len(lines)-1]
	shown := len(lines) - 2 // the path and the note
	if len(clipped) > executor.MaxPermissionDetail || lines[1] != "+<li>an item of the list</li>" ||
		last != "… "+strconv.Itoa(2000-shown)+" more lines not shown" {
		t.Fatalf("%d bytes, %d lines, last %q", len(clipped), len(lines), last)
	}
	for _, l := range lines[1 : len(lines)-1] {
		if l != "+<li>an item of the list</li>" {
			t.Fatalf("a shown line was cut: %q", l)
		}
	}
}

// A NotebookEdit is the notebook's path, which cell and how, and the cell's new source.
func TestClaudeNotebookEdit(t *testing.T) {
	cases := []struct {
		in   map[string]any
		want string
	}{
		{map[string]any{"notebook_path": "/w/n.ipynb", "cell_id": "c1", "new_source": "print(\"<b>\")\nx = 1", "cell_type": "code"},
			"/w/n.ipynb\nReplaces cell c1 (code)\n+print(\"<b>\")\n+x = 1"},
		{map[string]any{"notebook_path": "/w/n.ipynb", "cell_id": "c1", "new_source": "# Notes", "cell_type": "markdown", "edit_mode": "insert"},
			"/w/n.ipynb\nInserts a new markdown cell after cell c1\n+# Notes"},
		{map[string]any{"notebook_path": "/w/n.ipynb", "new_source": "x", "edit_mode": "insert"},
			"/w/n.ipynb\nInserts a new cell at the start\n+x"},
		{map[string]any{"notebook_path": "/w/n.ipynb", "cell_id": "c2", "new_source": "", "edit_mode": "delete"},
			"/w/n.ipynb\nDeletes cell c2"},
	}
	for _, c := range cases {
		kind, title, detail := claudeAsk(t, "NotebookEdit", c.in)
		if kind != executor.PermissionFileChange || title != "NotebookEdit /w/n.ipynb" || detail != c.want {
			t.Errorf("%v: %s %q:\n%s\nwant\n%s", c.in, kind, title, detail, c.want)
		}
	}
}

// Input a file tool does not normally have is shown as indented JSON rather than guessed at.
func TestClaudeFileToolUnknownInput(t *testing.T) {
	kind, _, detail := claudeAsk(t, "Edit", map[string]any{"file_path": "/w/a", "patch": "<x>"})
	if kind != executor.PermissionFileChange || detail != "{\n  \"file_path\": \"/w/a\",\n  \"patch\": \"<x>\"\n}" {
		t.Fatalf("%s:\n%s", kind, detail)
	}
}

// Other tools are their input as indented JSON, keys in the order given and without HTML escapes.
func TestClaudeOtherToolsKeepReadableJSON(t *testing.T) {
	kind, title, detail := claudeToolRequest(ccstream.ToolPermission{ToolName: "mcp__docs__search", DisplayName: "search",
		Input: json.RawMessage(`{"query":"<tag> & \u003cother\u003e","limit":5}`)})
	if kind != executor.PermissionTool || title != "search" || detail != "{\n  \"query\": \"<tag> & <other>\",\n  \"limit\": 5\n}" {
		t.Fatalf("%s %q:\n%s", kind, title, detail)
	}
	kind, title, detail = claudeToolRequest(ccstream.ToolPermission{ToolName: "WebFetch",
		Input: json.RawMessage(`{"url":"https://x.test/?a=1\u0026b=\u003c2\u003e","prompt":"Summarize"}`)})
	if kind != executor.PermissionTool || title != "Fetch https://x.test/?a=1&b=<2>" ||
		detail != "{\n  \"url\": \"https://x.test/?a=1&b=<2>\",\n  \"prompt\": \"Summarize\"\n}" {
		t.Fatalf("%s %q:\n%s", kind, title, detail)
	}
	if kind, _, detail := claudeAsk(t, "Bash", map[string]any{"command": "echo '<a>' && ls"}); kind != executor.PermissionCommand || detail != "echo '<a>' && ls" {
		t.Fatalf("Bash: %s %q", kind, detail)
	}
}
