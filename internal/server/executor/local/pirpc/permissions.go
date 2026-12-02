package pirpc

import (
	"context"
	"encoding/json"

	"loop-now/internal/server/executor"
)

// PermissionMarkerPrefix starts the dialog title of Loop Now's permission gate (auth-helper/pi-permission-gate.mjs);
// the rest is the nonce the platform gives it at start (LOOP_NOW_PERMISSION_NONCE), so a dialog of another extension
// never passes for one.
const PermissionMarkerPrefix = "loop-now:permission:"

// PermissionRequest is a tool call the gate asks about before Pi runs it (the dialog's placeholder, as JSON).
type PermissionRequest struct {
	V                int             `json:"v"`
	ToolCallID       string          `json:"toolCallId"`
	ParentToolCallID string          `json:"parentToolCallId"` // set for a call another tool made (codemode)
	ToolName         string          `json:"toolName"`
	Input            json.RawMessage `json:"input"`
	Cwd              string          `json:"cwd"`
	Mode             string          `json:"mode"`
	// Why is why the gate asks: mode, outside_folder, credential, unresolved_path (where a path leads cannot be told, as
	// with a loop of links), danger (Detail says what matched), or review_<verdict>
	// when the model review in auto did not say a plain yes (no, unsure, error, timeout, unavailable, or incomplete: the
	// review could not be shown the whole request and call, so it was not asked).
	Why    string `json:"why"`
	Detail string `json:"detail"`
}

// PermissionAnswer is the answer the gate gets: Reason goes with a rejection and is what the model is told.
type PermissionAnswer struct {
	Approved bool
	Reason   string
}

// Review is the gate's model review of a call in auto: its verdict and the usage of the model call.
type Review struct {
	Verdict  string
	Provider string
	Model    string
	Usage    Usage
}

// Permissions answers the gate. Ask runs on its own goroutine and may wait for a person; its ctx ends when the turn
// ends, is stopped (Abort), or the process exits (the cause is an *executor.PermissionCancel); the gate is then no longer
// waiting and nothing is written back. Reviewed is called on the reader goroutine and must return quickly.
type Permissions struct {
	Ask      func(ctx context.Context, r PermissionRequest) PermissionAnswer
	Reviewed func(r Review, inTurn bool)
}

// SetPermissionMarker sets the title the gate started in this process uses (PermissionMarkerPrefix + nonce); without
// it every dialog is answered as cancelled.
func (c *Client) SetPermissionMarker(marker string) {
	c.mu.Lock()
	c.marker = marker
	c.mu.Unlock()
}

// SetPermissions sets who answers the gate; until it is set a request is refused.
func (c *Client) SetPermissions(p Permissions) {
	c.mu.Lock()
	c.permit = p
	c.mu.Unlock()
}

func (c *Client) permissionMarker() string {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.marker
}

// askPermission answers one gate dialog on its own goroutine, so the output keeps being read.
func (c *Client) askPermission(id, placeholder string) {
	ctx, cancel := context.WithCancelCause(context.Background())
	c.mu.Lock()
	ask := c.permit.Ask
	if c.closed {
		c.mu.Unlock()
		cancel(executor.CancelProcessExited)
		return
	}
	if c.asking == nil {
		c.asking = map[string]context.CancelCauseFunc{}
	}
	c.asking[id] = cancel
	c.mu.Unlock()
	go func() {
		var r PermissionRequest
		a := PermissionAnswer{Reason: "No one can answer permission requests here."}
		switch {
		case json.Unmarshal([]byte(placeholder), &r) != nil || r.V != 1 || r.ToolName == "":
			a = PermissionAnswer{Reason: "Loop Now could not read this permission request, so it is not allowed."}
		case ask != nil:
			a = ask(ctx, r)
		}
		c.mu.Lock()
		_, still := c.asking[id]
		delete(c.asking, id)
		c.mu.Unlock()
		cancel(nil)
		if still {
			c.answerDialog(id, a)
		}
	}()
}

// cancelAsking cancels every gate request still waiting, with cause.
func (c *Client) cancelAsking(cause error) {
	c.mu.Lock()
	defer c.mu.Unlock()
	c.cancelAskingLocked(cause)
}

func (c *Client) cancelAskingLocked(cause error) {
	for id, cancel := range c.asking {
		delete(c.asking, id)
		cancel(cause)
	}
}

// answerDialog writes the gate's answer: the value is {approved} or {approved: false, reason}.
func (c *Client) answerDialog(id string, a PermissionAnswer) {
	value := map[string]any{"approved": a.Approved}
	if !a.Approved {
		value["reason"] = a.Reason
	}
	v, _ := json.Marshal(value)
	b, _ := json.Marshal(map[string]any{"type": "extension_ui_response", "id": id, "value": string(v)})
	c.writeMu.Lock()
	defer c.writeMu.Unlock()
	_, _ = c.stdin.Write(append(b, '\n'))
}

// reviewed reads the gate's report of a model review (a setStatus with the marker as its key).
func (c *Client) reviewed(text string) {
	var report struct {
		Review *struct {
			Verdict    string     `json:"verdict"`
			Provider   string     `json:"provider"`
			Model      string     `json:"model"`
			Usage      *wireUsage `json:"usage"`
			DurationMs *int64     `json:"durationMs"`
		} `json:"review"`
	}
	if json.Unmarshal([]byte(text), &report) != nil || report.Review == nil {
		c.malformed.Add(1)
		return
	}
	c.mu.Lock()
	fn := c.permit.Reviewed
	t := c.turn
	c.mu.Unlock()
	if fn == nil {
		return
	}
	r := report.Review
	review := Review{Verdict: r.Verdict, Provider: r.Provider, Model: r.Model}
	if r.Usage != nil {
		review.Usage = r.Usage.toUsage(UsageOther)
	} else {
		review.Usage = Usage{Kind: UsageOther}
	}
	review.Usage.Provider, review.Usage.Model, review.Usage.DurationMs = r.Provider, r.Model, r.DurationMs
	fn(review, t != nil && t.active())
}
