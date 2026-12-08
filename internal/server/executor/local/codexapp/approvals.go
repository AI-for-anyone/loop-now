package codexapp

import (
	"context"
	"encoding/json"
	"sort"
	"strings"

	"loop-now/internal/server/executor"
)

// Approval is something Codex asks to do: run a command, change files, or get more permissions than its sandbox gives.
type Approval struct {
	Kind   string // executor.PermissionCommand, PermissionFileChange, PermissionNetwork or PermissionOther
	Title  string
	Detail string
	// Command is the command line a command or network request runs: Codex's command string, or the script of a
	// [shell, -c|-lc, script] argv; "" when not known.
	Command string
}

// ApprovalFunc answers approval requests. It runs on its own goroutine and may wait for a person; ctx ends when the
// turn ends or is interrupted, or the process exits (its cause is an *executor.PermissionCancel).
type ApprovalFunc func(ctx context.Context, a Approval) (approved bool)

// SetApprovals sets who answers approval requests; nil grants them, as with approval policy never.
func (c *Client) SetApprovals(fn ApprovalFunc) {
	c.mu.Lock()
	c.approve = fn
	c.mu.Unlock()
}

// approvalMethods are the server requests that ask for an approval.
var approvalMethods = map[string]bool{"item/commandExecution/requestApproval": true, "item/fileChange/requestApproval": true,
	"item/permissions/requestApproval": true, "execCommandApproval": true, "applyPatchApproval": true}

// askApproval answers an approval request through the ApprovalFunc, on its own goroutine; false when no ApprovalFunc is
// set (the request is then granted as before).
func (c *Client) askApproval(id json.RawMessage, method string, params json.RawMessage) bool {
	c.mu.Lock()
	fn, closed := c.approve, c.closed
	c.mu.Unlock()
	if fn == nil || closed {
		return false
	}
	a := approvalOf(method, params, c.itemChanges(params))
	ctx, cancel := context.WithCancelCause(context.Background())
	key := string(id)
	c.mu.Lock()
	if c.asking == nil {
		c.asking = map[string]context.CancelCauseFunc{}
	}
	c.asking[key] = cancel
	c.mu.Unlock()
	go func() {
		approved := fn(ctx, a)
		c.mu.Lock()
		delete(c.asking, key)
		c.mu.Unlock()
		cancelled := ctx.Err() != nil
		cancel(nil)
		_ = c.send(map[string]any{"jsonrpc": "2.0", "id": id, "result": approvalResult(method, params, approved, cancelled)})
	}()
	return true
}

// trackFileChange keeps the changes of each file change item from its start to its end: Codex asks to approve one by
// its item id alone (item/fileChange/requestApproval), right after the item started.
func (c *Client) trackFileChange(method string, params json.RawMessage) {
	if method != "item/started" && method != "item/completed" {
		return
	}
	var p struct {
		Item struct {
			Type    string          `json:"type"`
			ID      string          `json:"id"`
			Changes json.RawMessage `json:"changes"`
		} `json:"item"`
	}
	if json.Unmarshal(params, &p) != nil || p.Item.Type != "fileChange" || p.Item.ID == "" {
		return
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	if method == "item/completed" {
		delete(c.fileChanges, p.Item.ID)
		return
	}
	if c.fileChanges == nil {
		c.fileChanges = map[string]json.RawMessage{}
	}
	c.fileChanges[p.Item.ID] = p.Item.Changes
}

// itemChanges are the changes of the file change item an approval request names, when it started.
func (c *Client) itemChanges(params json.RawMessage) json.RawMessage {
	var p struct {
		ItemID string `json:"itemId"`
	}
	if json.Unmarshal(params, &p) != nil || p.ItemID == "" {
		return nil
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.fileChanges[p.ItemID]
}

// endApprovals cancels the requests still waiting: the turn ended (stopped, when interrupted) or the process exited.
func (c *Client) endApprovals(cause error) {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.fileChanges = nil
	for key, cancel := range c.asking {
		delete(c.asking, key)
		cancel(cause)
	}
}

// approvalResult is Codex's answer: accept or decline (cancel when the request was cancelled); for more permissions,
// the ones asked for or none.
func approvalResult(method string, params json.RawMessage, approved, cancelled bool) any {
	switch method {
	case "item/permissions/requestApproval":
		granted := json.RawMessage(`{}`)
		if approved {
			var p struct {
				Permissions json.RawMessage `json:"permissions"`
			}
			if json.Unmarshal(params, &p) == nil && len(p.Permissions) > 0 {
				granted = p.Permissions
			}
		}
		return map[string]any{"permissions": granted, "scope": "turn"}
	case "execCommandApproval", "applyPatchApproval":
		switch {
		case approved:
			return map[string]any{"decision": "approved"}
		case cancelled:
			return map[string]any{"decision": "abort"}
		}
		return map[string]any{"decision": "denied"}
	}
	switch {
	case approved:
		return map[string]any{"decision": "accept"}
	case cancelled:
		return map[string]any{"decision": "cancel"}
	}
	return map[string]any{"decision": "decline"}
}

// approvalOf is how an approval request is shown; itemChanges are the changes of the file change item it names.
func approvalOf(method string, params, itemChanges json.RawMessage) Approval {
	var p struct {
		Command  any             `json:"command"`
		Cwd      string          `json:"cwd"`
		Reason   string          `json:"reason"`
		Changes  json.RawMessage `json:"changes"`
		FileDiff json.RawMessage `json:"fileChanges"`
		Perms    json.RawMessage `json:"permissions"`
		Network  json.RawMessage `json:"networkApprovalContext"`
	}
	_ = json.Unmarshal(params, &p)
	command := commandText(p.Command)
	switch method {
	case "item/commandExecution/requestApproval", "execCommandApproval":
		if len(p.Network) > 0 && string(p.Network) != "null" {
			return Approval{Kind: executor.PermissionNetwork, Title: firstLine("Network access for " + command), Detail: joinDetail(command, executor.PrettyJSON(p.Network), p.Reason),
				Command: commandLine(p.Command)}
		}
		return Approval{Kind: executor.PermissionCommand, Title: firstLine("Run " + command), Detail: joinDetail(command, p.Reason), Command: commandLine(p.Command)}
	case "item/fileChange/requestApproval", "applyPatchApproval":
		title := "Change files"
		if p.Reason != "" {
			title += ": " + p.Reason
		}
		return Approval{Kind: executor.PermissionFileChange, Title: firstLine(title), Detail: fileChangeDetail(p.Changes, p.FileDiff, itemChanges)}
	}
	title := "More permissions"
	if p.Reason != "" {
		title += ": " + p.Reason
	}
	return Approval{Kind: executor.PermissionOther, Title: firstLine(title), Detail: joinDetail(executor.PrettyJSON(p.Perms))}
}

// fileChangeDetail shows the changes of a file change request (see executor.ChangeDetail): a list of changes (the
// request's own, else those of its item), each with a path, a kind and a diff, or the older request's fileChanges by
// path. Changes in another shape are shown as indented JSON.
func fileChangeDetail(changes, fileChanges, itemChanges json.RawMessage) string {
	for _, raw := range []json.RawMessage{changes, itemChanges} {
		if given(raw) {
			if s, ok := changeList(raw); ok {
				return s
			}
			return executor.PrettyJSON(raw)
		}
	}
	if given(fileChanges) {
		if s, ok := changeMap(fileChanges); ok {
			return s
		}
		return executor.PrettyJSON(fileChanges)
	}
	return ""
}

func given(raw json.RawMessage) bool {
	s := strings.TrimSpace(string(raw))
	return s != "" && s != "null"
}

// changeList reads the changes of a fileChange item: [{path, kind: {type, move_path}, diff}].
func changeList(raw json.RawMessage) (string, bool) {
	var list []struct {
		Path string `json:"path"`
		Kind struct {
			Type     string `json:"type"`
			MovePath string `json:"move_path"`
		} `json:"kind"`
		Diff string `json:"diff"`
	}
	if json.Unmarshal(raw, &list) != nil || len(list) == 0 {
		return "", false
	}
	var d executor.ChangeDetail
	for _, c := range list {
		if c.Path == "" || !knownChange(c.Kind.Type) {
			return "", false
		}
		writeChange(&d, c.Path, c.Kind.Type, c.Diff, c.Kind.MovePath)
	}
	return d.String(), true
}

// changeMap reads applyPatchApproval's fileChanges: {path: {type, content | unified_diff, move_path}}, in path order.
func changeMap(raw json.RawMessage) (string, bool) {
	var byPath map[string]struct {
		Type        string `json:"type"`
		Content     string `json:"content"`
		UnifiedDiff string `json:"unified_diff"`
		MovePath    string `json:"move_path"`
	}
	if json.Unmarshal(raw, &byPath) != nil || len(byPath) == 0 {
		return "", false
	}
	paths := make([]string, 0, len(byPath))
	for path, c := range byPath {
		if !knownChange(c.Type) {
			return "", false
		}
		paths = append(paths, path)
	}
	sort.Strings(paths)
	var d executor.ChangeDetail
	for _, path := range paths {
		c := byPath[path]
		text := c.Content
		if c.Type == "update" {
			text = c.UnifiedDiff
		}
		writeChange(&d, path, c.Type, text, c.MovePath)
	}
	return d.String(), true
}

func knownChange(kind string) bool { return kind == "add" || kind == "delete" || kind == "update" }

// writeChange adds one file: a new file's content added, a deleted file's removed, an update's unified diff as it is.
func writeChange(d *executor.ChangeDetail, path, kind, text, movePath string) {
	d.File(path)
	switch kind {
	case "add":
		d.Note("New file")
		d.Added(text)
	case "delete":
		d.Note("Deletes the file")
		d.Removed(text)
	default:
		if movePath != "" {
			d.Note("Moves the file to " + movePath)
		}
		d.Unified(text)
	}
}

// commandText is a command given as a string or as an argument list.
func commandText(v any) string {
	switch c := v.(type) {
	case string:
		return c
	case []any:
		parts := make([]string, 0, len(c))
		for _, a := range c {
			if s, ok := a.(string); ok {
				parts = append(parts, s)
			}
		}
		return strings.Join(parts, " ")
	}
	return ""
}

// commandLine is the command line Codex runs: its command string, or the script of a [shell, -c|-lc, script] argv; ""
// for any other argv (its words are not quoted, so joining them would not be the line it runs), and for a shell that is
// not a trusted one (see executor.TrustedShell).
func commandLine(v any) string {
	switch c := v.(type) {
	case string:
		return c
	case []any:
		if len(c) == 3 {
			shell, _ := c[0].(string)
			flag, _ := c[1].(string)
			script, _ := c[2].(string)
			if executor.TrustedShell(shell) && (flag == "-c" || flag == "-lc") {
				return script
			}
		}
	}
	return ""
}

func joinDetail(parts ...string) string {
	var keep []string
	for _, p := range parts {
		if p = strings.TrimSpace(p); p != "" && p != "null" {
			keep = append(keep, p)
		}
	}
	return strings.Join(keep, "\n\n")
}

// firstLine is the first line of s, at most 200 characters.
func firstLine(s string) string {
	s, _, _ = strings.Cut(strings.TrimSpace(s), "\n")
	if r := []rune(s); len(r) > 200 {
		s = string(r[:200]) + "…"
	}
	return s
}
