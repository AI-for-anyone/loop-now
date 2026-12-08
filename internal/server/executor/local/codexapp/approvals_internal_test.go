package codexapp

import (
	"encoding/json"
	"testing"

	"loop-now/internal/server/executor"
)

// The changes of the older applyPatchApproval (fileChanges, by path) read the same way: each file in path order, a new
// file's content added, a deleted file's removed, an update's unified diff as it is, and a move said.
func TestApplyPatchApprovalShowsTheChanges(t *testing.T) {
	params := json.RawMessage(`{"conversationId":"c","callId":"x","reason":"needs \u003cwrite\u003e access","fileChanges":{
		"/w/b.go":{"type":"add","content":"package b\n"},
		"/w/a.go":{"type":"update","unified_diff":"@@ -1 +1 @@\n-x := 1\n+x := 2\n","move_path":"/w/c.go"},
		"/w/d.go":{"type":"delete","content":"package d\n"}}}`)
	a := approvalOf("applyPatchApproval", params, nil)
	want := "/w/a.go\nMoves the file to /w/c.go\n@@ -1 +1 @@\n-x := 1\n+x := 2\n\n/w/b.go\nNew file\n+package b\n\n" +
		"/w/d.go\nDeletes the file\n-package d"
	if a.Kind != executor.PermissionFileChange || a.Title != "Change files: needs <write> access" || a.Detail != want {
		t.Fatalf("%s %q:\n%s\nwant\n%s", a.Kind, a.Title, a.Detail, want)
	}
}

// Changes in a shape not known here are shown as indented JSON rather than dropped; none at all leave the detail empty.
func TestFileChangeApprovalUnknownChanges(t *testing.T) {
	a := approvalOf("item/fileChange/requestApproval", json.RawMessage(`{"itemId":"i"}`), json.RawMessage(`[{"file":"/w/a","patch":"<x>"}]`))
	if a.Detail != "[\n  {\n    \"file\": \"/w/a\",\n    \"patch\": \"<x>\"\n  }\n]" {
		t.Fatalf("%q", a.Detail)
	}
	if a := approvalOf("item/fileChange/requestApproval", json.RawMessage(`{"itemId":"i"}`), nil); a.Detail != "" || a.Title != "Change files" {
		t.Fatalf("%+v", a)
	}
}

// More permissions and network access show what is asked for as indented JSON, without HTML escapes.
func TestOtherApprovalsKeepReadableJSON(t *testing.T) {
	a := approvalOf("item/permissions/requestApproval", json.RawMessage(`{"reason":"r","permissions":{"fileSystem":{"write":["/w/<dir>"]}}}`), nil)
	if a.Kind != executor.PermissionOther || a.Detail != "{\n  \"fileSystem\": {\n    \"write\": [\n      \"/w/<dir>\"\n    ]\n  }\n}" {
		t.Fatalf("%s %q", a.Kind, a.Detail)
	}
	a = approvalOf("item/commandExecution/requestApproval", json.RawMessage(`{"command":"curl x.test","networkApprovalContext":{"host":"x.test","protocol":"https"}}`), nil)
	if a.Kind != executor.PermissionNetwork || a.Detail != "curl x.test\n\n{\n  \"host\": \"x.test\",\n  \"protocol\": \"https\"\n}" {
		t.Fatalf("%s %q", a.Kind, a.Detail)
	}
}

func TestApprovalCommandLineForThePlainLoopctlCheck(t *testing.T) {
	for _, c := range []struct {
		params, want string
	}{
		{`{"command":"loopctl inbox list"}`, "loopctl inbox list"},
		{`{"command":["/bin/zsh","-lc","loopctl inbox list --unread"]}`, "loopctl inbox list --unread"},
		{`{"command":["/bin/bash","-c","loopctl task current"]}`, "loopctl task current"},
		// Only a shell at a fixed system place is looked into (see executor.TrustedShell).
		{`{"command":["bash","-c","loopctl task current"]}`, ""},
		{`{"command":["/tmp/bin/zsh","-lc","loopctl task current"]}`, ""},
		{`{"command":["python3","-c","loopctl inbox list"]}`, ""},
		{`{"command":["loopctl","inbox","list"]}`, ""},
	} {
		if a := approvalOf("item/commandExecution/requestApproval", json.RawMessage(c.params), nil); a.Command != c.want {
			t.Errorf("%s: command %q, want %q", c.params, a.Command, c.want)
		}
	}
	a := approvalOf("item/commandExecution/requestApproval", json.RawMessage(`{"command":"loopctl inbox list","networkApprovalContext":{"host":"127.0.0.1"}}`), nil)
	if a.Kind != executor.PermissionNetwork || a.Command != "loopctl inbox list" {
		t.Errorf("network approval: %+v", a)
	}
}
