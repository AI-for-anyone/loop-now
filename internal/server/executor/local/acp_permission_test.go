package local

import (
	"encoding/json"
	"testing"

	"loop-now/internal/server/agentconfig"
	"loop-now/internal/server/executor"
	"loop-now/internal/server/executor/local/acp"
)

func TestACPElicitationInEveryPermissionMode(t *testing.T) {
	asker := newFakeAsker()
	h := newACPHarness(t, "agy", withAsker(asker))
	asker.set(executor.PermissionAnswer{Approved: true, QuestionAnswer: &executor.RuntimeQuestionAnswer{
		Answers: []executor.RuntimeQuestionItemAnswer{{ID: "q1", Selected: []string{"opt_2"}}},
	}}, false)
	for _, mode := range []string{executor.ModeFull, executor.ModeSupervised, executor.ModeAuto, executor.ModeAcceptEdits} {
		id := h.acpAgent(func(s *agentconfig.Snapshot) { s.PermissionMode = mode })
		res, _ := h.exec(id, "fake:elicit")
		if res.Outcome != executor.OutcomeCompleted || res.Text != `{"action":"accept","content":{"q1":"opt_2"}}` {
			t.Fatalf("%s: %+v", mode, res)
		}
		select {
		case q := <-asker.asking:
			if q.Kind != executor.PermissionQuestion || q.AgentID != id || q.Title != "Which scope should we use?" || q.Question == nil || len(q.Question.Questions) != 1 {
				t.Fatalf("%s: %+v", mode, q)
			}
		default:
			t.Fatalf("%s: no question", mode)
		}
	}
}

// Grok (0.3) asks about an edit with no content, its rawInput in Claude Code's shape ("variant" SearchReplace or
// Write): shown as the path and the lines removed and added, or the new content.
func TestACPGrokEditIsADiff(t *testing.T) {
	kind, title, detail := acpPermission(acp.PermissionRequest{Kind: "edit", Title: "Edit `/w/index.html`",
		RawInput: json.RawMessage(`{"variant":"SearchReplace","file_path":"/w/index.html","old_string":"<b>old</b>","new_string":"<b>new</b>","replace_all":false}`)})
	if kind != executor.PermissionFileChange || title != "Edit `/w/index.html`" || detail != "/w/index.html\n-<b>old</b>\n+<b>new</b>" {
		t.Fatalf("%s %q:\n%s", kind, title, detail)
	}
	_, _, detail = acpPermission(acp.PermissionRequest{Kind: "edit", Title: "Write `/w/page.html`",
		RawInput: json.RawMessage(`{"variant":"Write","file_path":"/w/page.html","content":"<p class=\"x\">Tom & Jerry</p>\n"}`)})
	if detail != "/w/page.html\n+<p class=\"x\">Tom & Jerry</p>" {
		t.Fatalf("%q", detail)
	}
	_, _, detail = acpPermission(acp.PermissionRequest{Kind: "edit", Title: "Edit",
		RawInput: json.RawMessage(`{"file_path":"/w/a","edits":[{"old_string":"a","new_string":"b"},{"old_string":"c","new_string":"d","replace_all":true}]}`)})
	if detail != "/w/a\n@@ Edit 1 of 2\n-a\n+b\n@@ Edit 2 of 2, replaces every occurrence\n-c\n+d" {
		t.Fatalf("%q", detail)
	}
}

// An ACP diff content (path, oldText, newText) is the path and the lines removed and added; without oldText, a new
// file's content.
func TestACPDiffContentIsADiff(t *testing.T) {
	_, _, detail := acpPermission(acp.PermissionRequest{Kind: "edit", Title: "Edit files",
		RawInput: json.RawMessage(`{"ignored":true}`),
		Content: json.RawMessage(`[{"type":"diff","path":"/w/a.html","oldText":"<a>\n<b>\n","newText":"<a>\n<c>\n"},` +
			`{"type":"content","content":{"type":"text","text":"Two files"}},` +
			`{"type":"diff","path":"/w/new.txt","oldText":null,"newText":"x & y"}]`)})
	want := "/w/a.html\n <a>\n-<b>\n+<c>\nTwo files\n\n/w/new.txt\nNew file\n+x & y"
	if detail != want {
		t.Fatalf("got\n%s\nwant\n%s", detail, want)
	}
}

// Anything else is the tool's input as indented JSON in its own order, without HTML escapes; an execute stays its
// command line.
func TestACPOtherInputKeepsReadableJSON(t *testing.T) {
	kind, _, detail := acpPermission(acp.PermissionRequest{Kind: "edit", Title: "Edit",
		RawInput: json.RawMessage(`{"TargetFile":"/w/a","CodeContent":"\u003cx\u003e & y"}`)})
	if kind != executor.PermissionFileChange || detail != "{\n  \"TargetFile\": \"/w/a\",\n  \"CodeContent\": \"<x> & y\"\n}" {
		t.Fatalf("%s %q", kind, detail)
	}
	kind, _, detail = acpPermission(acp.PermissionRequest{Kind: "fetch", Title: "Fetch",
		RawInput: json.RawMessage(`{"url":"https://x.test/?a=1&b=<2>"}`)})
	if kind != executor.PermissionNetwork || detail != "{\n  \"url\": \"https://x.test/?a=1&b=<2>\"\n}" {
		t.Fatalf("%s %q", kind, detail)
	}
	kind, _, detail = acpPermission(acp.PermissionRequest{Kind: "execute", Title: "Run",
		RawInput: json.RawMessage(`{"command":"echo '<a>' && ls"}`)})
	if kind != executor.PermissionCommand || detail != "echo '<a>' && ls" {
		t.Fatalf("%s %q", kind, detail)
	}
	if _, _, detail := acpPermission(acp.PermissionRequest{Kind: "delete", Title: "Delete"}); detail != "" {
		t.Fatalf("nothing given: %q", detail)
	}
}
