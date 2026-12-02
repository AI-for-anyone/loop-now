package pirpc

import (
	"context"
	"encoding/json"
	"errors"
	"os/exec"
	"strings"
	"sync"
	"testing"
	"time"

	"loop-now/internal/server/executor"
)

const testMarker = PermissionMarkerPrefix + "0123456789abcdef0123"

// gateDialog is the dialog the permission gate sends for a tool call (the placeholder holds the request as JSON).
func gateDialog(id, title string, req any) string {
	placeholder, _ := req.(string)
	if placeholder == "" {
		b, _ := json.Marshal(req)
		placeholder = string(b)
	}
	return jsonLine(map[string]any{"type": "extension_ui_request", "id": id, "method": "input", "title": title, "placeholder": placeholder})
}

func bashRequest(command string) map[string]any {
	return map[string]any{"v": 1, "toolCallId": "call_1", "toolName": "bash", "input": map[string]any{"command": command},
		"cwd": "/work", "mode": "supervised", "why": "mode"}
}

// asker records the requests it gets and answers each with the next answer from answers, or waits until it is
// cancelled when block is set, keeping why.
type asker struct {
	mu        sync.Mutex
	got       []PermissionRequest
	cancelled []string
	answer    PermissionAnswer
	block     bool
	asked     chan struct{}
	done      chan struct{}
}

func newAsker(answer PermissionAnswer, block bool) *asker {
	return &asker{answer: answer, block: block, asked: make(chan struct{}, 8), done: make(chan struct{}, 8)}
}

func (a *asker) ask(ctx context.Context, r PermissionRequest) PermissionAnswer {
	a.mu.Lock()
	a.got = append(a.got, r)
	a.mu.Unlock()
	a.asked <- struct{}{}
	defer func() { a.done <- struct{}{} }()
	if !a.block {
		return a.answer
	}
	<-ctx.Done()
	a.mu.Lock()
	a.cancelled = append(a.cancelled, executor.CancelReason(ctx))
	a.mu.Unlock()
	return PermissionAnswer{}
}

func wait(t *testing.T, ch chan struct{}, what string) {
	t.Helper()
	select {
	case <-ch:
	case <-time.After(5 * time.Second):
		t.Fatalf("timed out waiting for %s", what)
	}
}

// answerValue reads the gate's answer from an extension_ui_response.
func answerValue(t *testing.T, m map[string]any) map[string]any {
	t.Helper()
	if m["type"] != "extension_ui_response" {
		t.Fatalf("want an extension_ui_response, got %v", m)
	}
	s, ok := m["value"].(string)
	if !ok {
		t.Fatalf("the answer has no value: %v", m)
	}
	var v map[string]any
	if err := json.Unmarshal([]byte(s), &v); err != nil {
		t.Fatalf("the value is not JSON: %q", s)
	}
	return v
}

// The gate's dialog becomes a permission request: approving answers {approved: true}; rejecting answers the reason,
// which the gate gives the model.
func TestGateDialogBecomesPermissionRequest(t *testing.T) {
	f := newPipeFake(t)
	f.c.SetPermissionMarker(testMarker)
	a := newAsker(PermissionAnswer{Approved: true}, false)
	f.c.SetPermissions(Permissions{Ask: a.ask})
	f.send(gateDialog("d1", testMarker, map[string]any{"v": 1, "toolCallId": "call_2/1", "parentToolCallId": "call_2", "toolName": "bash",
		"input": map[string]any{"command": "ls -la"}, "cwd": "/work", "mode": "auto", "why": "danger", "detail": "runs a command as another user"}))
	m := f.next()
	if m["id"] != "d1" || answerValue(t, m)["approved"] != true {
		t.Fatalf("approved: %v", m)
	}
	got := a.got[0]
	if got.ToolName != "bash" || string(got.Input) != `{"command":"ls -la"}` || got.Cwd != "/work" || got.ParentToolCallID != "call_2" ||
		got.ToolCallID != "call_2/1" || got.Mode != "auto" || got.Why != "danger" || got.Detail != "runs a command as another user" {
		t.Fatalf("request: %+v", got)
	}
	a.answer = PermissionAnswer{Reason: "Use the staging database."}
	f.send(gateDialog("d2", testMarker, bashRequest("psql prod")))
	v := answerValue(t, f.next())
	if v["approved"] != false || v["reason"] != "Use the staging database." {
		t.Fatalf("rejected: %v", v)
	}
}

// Without anyone to answer, or with a request that cannot be read, the gate is told no (it then blocks the call);
// dialogs of other extensions, or with another nonce, are still answered as cancelled.
func TestGateDialogRefusedOrNotOurs(t *testing.T) {
	f := newPipeFake(t)
	f.c.SetPermissionMarker(testMarker)
	f.send(gateDialog("d1", testMarker, bashRequest("ls")))
	if v := answerValue(t, f.next()); v["approved"] != false || v["reason"] == "" {
		t.Fatalf("no one to answer: %v", v)
	}
	a := newAsker(PermissionAnswer{Approved: true}, false)
	f.c.SetPermissions(Permissions{Ask: a.ask})
	for i, bad := range []string{"not json", `{"v":2,"toolName":"bash"}`, `{"v":1}`} {
		f.send(gateDialog("bad", testMarker, bad))
		if v := answerValue(t, f.next()); v["approved"] != false || v["reason"] == "" {
			t.Fatalf("malformed %d: %v", i, v)
		}
	}
	f.send(gateDialog("o1", PermissionMarkerPrefix+"another-nonce-0000", bashRequest("ls")), gateDialog("o2", "Name", "type here"))
	for range 2 {
		if m := f.next(); m["cancelled"] != true {
			t.Fatalf("not ours: %v", m)
		}
	}
	if len(a.got) != 0 {
		t.Fatalf("nothing of these reaches the asker: %+v", a.got)
	}
	// Without a marker (Full access: no gate started) every dialog is cancelled.
	g := newPipeFake(t)
	g.c.SetPermissions(Permissions{Ask: a.ask})
	g.send(gateDialog("x", "", bashRequest("ls")))
	if m := g.next(); m["cancelled"] != true {
		t.Fatalf("no marker: %v", m)
	}
}

// A request still waiting is cancelled when the reply is stopped (Abort), when the turn ends, and when the process
// exits; nothing is written back for it afterwards.
func TestGateRequestsCancelled(t *testing.T) {
	t.Run("stopped", func(t *testing.T) {
		f := newPipeFake(t)
		f.c.SetPermissionMarker(testMarker)
		a := newAsker(PermissionAnswer{}, true)
		f.c.SetPermissions(Permissions{Ask: a.ask})
		ch := goPrompt(testCtx(t), f.c, "x", nil)
		id := f.expect("prompt")
		f.send(okResp(id, "prompt", map[string]any{"disposition": "started"}), gateDialog("d1", testMarker, bashRequest("rm -rf build")))
		wait(t, a.asked, "the request")
		abortErr := make(chan error, 1)
		go func() { abortErr <- f.c.Abort(testCtx(t)) }()
		wait(t, a.done, "the cancel")
		cq := f.expect("clear_queue")
		f.send(okResp(cq, "clear_queue", nil))
		ab := f.expect("abort")
		f.send(okResp(ab, "abort", nil), evSettled(true))
		if err := <-abortErr; err != nil {
			t.Fatal(err)
		}
		recvPrompt(t, ch)
		if a.cancelled[0] != "reply_stopped" {
			t.Fatalf("cancelled: %v", a.cancelled)
		}
	})
	t.Run("turn ended", func(t *testing.T) {
		f := newPipeFake(t)
		f.c.SetPermissionMarker(testMarker)
		a := newAsker(PermissionAnswer{}, true)
		f.c.SetPermissions(Permissions{Ask: a.ask})
		ch := goPrompt(testCtx(t), f.c, "x", nil)
		id := f.expect("prompt")
		f.send(okResp(id, "prompt", map[string]any{"disposition": "started"}), gateDialog("d1", testMarker, bashRequest("ls")))
		wait(t, a.asked, "the request")
		f.send(evStart(), evEnd("done", "stop", ""), evSettled(false))
		recvPrompt(t, ch)
		wait(t, a.done, "the cancel")
		if a.cancelled[0] != "reply_ended" {
			t.Fatalf("cancelled: %v", a.cancelled)
		}
	})
	t.Run("process exited", func(t *testing.T) {
		f := newPipeFake(t)
		f.c.SetPermissionMarker(testMarker)
		a := newAsker(PermissionAnswer{}, true)
		f.c.SetPermissions(Permissions{Ask: a.ask})
		f.send(gateDialog("d1", testMarker, bashRequest("ls")))
		wait(t, a.asked, "the request")
		_ = f.out.Close()
		wait(t, a.done, "the cancel")
		if a.cancelled[0] != "process_exited" {
			t.Fatalf("cancelled: %v", a.cancelled)
		}
	})
}

// The gate's report of a model review (a setStatus keyed by the marker) reaches Reviewed with its verdict and usage,
// tied to the turn; a status of another key does not.
func TestGateReviewReported(t *testing.T) {
	f := newPipeFake(t)
	f.c.SetPermissionMarker(testMarker)
	got := make(chan Review, 4)
	inTurn := make(chan bool, 4)
	f.c.SetPermissions(Permissions{Reviewed: func(r Review, in bool) { got <- r; inTurn <- in }})
	ch := goPrompt(testCtx(t), f.c, "x", nil)
	id := f.expect("prompt")
	report := `{"review":{"verdict":"yes","provider":"anthropic","model":"claude-x","usage":{"input":120,"output":2,"cacheRead":10,"cacheWrite":0,"reasoning":0},"durationMs":850}}`
	f.send(okResp(id, "prompt", map[string]any{"disposition": "started"}),
		jsonLine(map[string]any{"type": "extension_ui_request", "id": "s1", "method": "setStatus", "statusKey": "other", "statusText": report}),
		jsonLine(map[string]any{"type": "extension_ui_request", "id": "s2", "method": "setStatus", "statusKey": testMarker, "statusText": report}),
		evStart(), evEnd("done", "stop", ""), evSettled(false))
	recvPrompt(t, ch)
	select {
	case r := <-got:
		u := r.Usage
		if r.Verdict != "yes" || r.Provider != "anthropic" || r.Model != "claude-x" || u.Kind != UsageOther || u.Provider != "anthropic" ||
			u.Model != "claude-x" || u.Input != 120 || u.Output != 2 || u.CacheRead != 10 || u.DurationMs == nil || *u.DurationMs != 850 {
			t.Fatalf("review: %+v usage %+v", r, u)
		}
		if !<-inTurn {
			t.Fatal("the review belongs to the turn")
		}
	case <-time.After(5 * time.Second):
		t.Fatal("no review reported")
	}
	select {
	case r := <-got:
		t.Fatalf("only the marked status counts: %+v", r)
	default:
	}
}

// fakepi with the gate loaded asks about each !bash call; the client answers through Permissions: the approved call
// runs, the refused one gets the reason as its result, and a "yes" review runs a call unasked with its usage reported.
func TestFakeGateRoundTrip(t *testing.T) {
	gate := "/opt/loop-now/auth-helper/pi-permission-gate.mjs"
	p := startFake(t, []string{"LOOP_NOW_PERMISSION_MODE=supervised", "LOOP_NOW_PERMISSION_NONCE=0123456789abcdef0123"}, "-e", gate)
	p.SetPermissionMarker(testMarker)
	var mu sync.Mutex
	var asked []string
	var reviews []Review
	p.SetPermissions(Permissions{
		Ask: func(_ context.Context, r PermissionRequest) PermissionAnswer {
			var in struct{ Command string }
			_ = json.Unmarshal(r.Input, &in)
			mu.Lock()
			asked = append(asked, r.Why+" "+in.Command)
			mu.Unlock()
			if in.Command == "ls" {
				return PermissionAnswer{Approved: true}
			}
			return PermissionAnswer{Reason: "Not that one."}
		},
		Reviewed: func(r Review, _ bool) {
			mu.Lock()
			reviews = append(reviews, r)
			mu.Unlock()
		},
	})
	res, err := p.Prompt(testCtx(t), "!bash=ls !bash=rm_-rf_build", nil)
	if err != nil || res.Text != "allowed ls; blocked rm -rf build: Not that one." {
		t.Fatalf("%+v %v", res, err)
	}
	res, err = p.Prompt(testCtx(t), "!review=yes !bash=npm_test", nil)
	if err != nil || res.Text != "allowed npm test" {
		t.Fatalf("%+v %v", res, err)
	}
	res, err = p.Prompt(testCtx(t), "!review=no !bash=npm_run_deploy", nil)
	if err != nil || res.Text != "blocked npm run deploy: Not that one." {
		t.Fatalf("%+v %v", res, err)
	}
	mu.Lock()
	defer mu.Unlock()
	if strings.Join(asked, ",") != "mode ls,mode rm -rf build,review_no npm run deploy" {
		t.Fatalf("asked: %q", asked)
	}
	if len(reviews) != 2 || reviews[0].Verdict != "yes" || reviews[1].Verdict != "no" || reviews[0].Usage.Input != 50 || reviews[0].Usage.Kind != UsageOther {
		t.Fatalf("reviews: %+v", reviews)
	}
}

// fakepi, as the gate, does not start without its settings.
func TestFakeGateWithoutSettingsDoesNotStart(t *testing.T) {
	dir := t.TempDir()
	cmd := exec.Command(fakepiBin, "--mode", "rpc", "-e", "/x/pi-permission-gate.mjs")
	cmd.Dir = dir
	cmd.Env = []string{"PATH=/usr/bin:/bin", "HOME=" + dir, "LOOP_NOW_PERMISSION_MODE=full", "LOOP_NOW_PERMISSION_NONCE=0123456789abcdef0123"}
	err := cmd.Run()
	var exit *exec.ExitError
	if !errors.As(err, &exit) || exit.ExitCode() != 78 {
		t.Fatalf("want exit 78, got %v", err)
	}
}
