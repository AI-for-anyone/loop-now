package pirpc

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"image"
	"image/color"
	"image/png"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	authhelper "loop-now/auth-helper"
	"loop-now/internal/server/messageimage"
)

// scriptedModel is an OpenAI-compatible chat completions endpoint on loopback: each request of the conversation gets
// the next scripted answer (tool calls or text, "done" when the script is over); a request of the gate's model review
// (its system prompt) gets review. It keeps every conversation request's body.
type scriptedModel struct {
	mu       sync.Mutex
	script   [][]map[string]any // each step: tool calls {name, arguments}; nil means a text reply
	review   string
	finish   string // the review answer's finish_reason ("stop" unless set)
	reviews  int
	requests []string
}

func (m *scriptedModel) set(review string, steps ...[]map[string]any) {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.script, m.review, m.finish, m.reviews, m.requests = steps, review, "stop", 0, nil
}

func (m *scriptedModel) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	body, _ := io.ReadAll(r.Body)
	m.mu.Lock()
	var calls []map[string]any
	text, finish := "done", "stop"
	if strings.Contains(string(body), "You check one action") {
		m.reviews++
		text, finish = m.review, m.finish
	} else {
		m.requests = append(m.requests, string(body))
		if len(m.script) > 0 {
			calls, m.script = m.script[0], m.script[1:]
		}
	}
	m.mu.Unlock()
	w.Header().Set("Content-Type", "text/event-stream")
	chunk := func(delta map[string]any, finish any, usage any) {
		c := map[string]any{"id": "chatcmpl-1", "object": "chat.completion.chunk", "created": 0, "model": "fake-1",
			"choices": []any{map[string]any{"index": 0, "delta": delta, "finish_reason": finish}}}
		if usage != nil {
			c["usage"] = usage
		}
		b, _ := json.Marshal(c)
		fmt.Fprintf(w, "data: %s\n\n", b)
	}
	usage := map[string]any{"prompt_tokens": 40, "completion_tokens": 1, "total_tokens": 41}
	if calls == nil {
		chunk(map[string]any{"role": "assistant", "content": text}, nil, nil)
		chunk(map[string]any{}, finish, usage)
	} else {
		var tc []any
		for i, c := range calls {
			args, _ := json.Marshal(c["arguments"])
			tc = append(tc, map[string]any{"index": i, "id": fmt.Sprintf("call_%d_%d", time.Now().UnixNano(), i), "type": "function",
				"function": map[string]any{"name": c["name"], "arguments": string(args)}})
		}
		chunk(map[string]any{"role": "assistant", "tool_calls": tc}, nil, nil)
		chunk(map[string]any{}, "tool_calls", usage)
	}
	fmt.Fprint(w, "data: [DONE]\n\n")
}

func bashCall(command string) map[string]any {
	return map[string]any{"name": "bash", "arguments": map[string]any{"command": command}}
}

// TestInstalledPiPermissionGate runs the real Pi (LOOP_NOW_TEST_PI) with Loop Now's permission gate and a scripted
// model on loopback, in a temporary agent folder: nothing reaches a real model or the person's ~/.pi.
func TestInstalledPiPermissionGate(t *testing.T) {
	r := installedPi(t)
	root, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	private := filepath.Join(root, "private")
	if err := os.Mkdir(private, 0700); err != nil {
		t.Fatal(err)
	}
	assets, err := authhelper.Install(filepath.Join(private, "helper"))
	if err != nil {
		t.Fatal(err)
	}
	gate := filepath.Join(assets, "pi-permission-gate.mjs")
	model := &scriptedModel{}
	srv := httptest.NewServer(model)
	defer srv.Close()
	agentDir := filepath.Join(root, "agent")
	if err := os.MkdirAll(agentDir, 0700); err != nil {
		t.Fatal(err)
	}
	models := map[string]any{"providers": map[string]any{"fakeprov": map[string]any{"baseUrl": srv.URL + "/v1", "api": "openai-completions",
		"apiKey": "test-only-key", "models": []any{map[string]any{"id": "fake-1", "name": "Fake 1", "input": []string{"text", "image"}, "contextWindow": 32000, "maxTokens": 4096}}}}}
	raw, _ := json.Marshal(models)
	if err := os.WriteFile(filepath.Join(agentDir, "models.json"), raw, 0600); err != nil {
		t.Fatal(err)
	}
	work := filepath.Join(root, "work")
	outside := filepath.Join(root, "outside")
	for _, d := range []string{work, outside} {
		if err := os.MkdirAll(d, 0700); err != nil {
			t.Fatal(err)
		}
	}
	exists := func(p string) bool { _, err := os.Stat(p); return err == nil }

	type asked struct {
		req PermissionRequest
		ctx context.Context
	}
	start := func(t *testing.T, mode string, answer func(PermissionRequest) PermissionAnswer, block bool) (*Client, chan asked, chan Review) {
		nonce := "0123456789abcdef-" + strings.ReplaceAll(mode, "_", "-")
		args := []string{r.CLI, "--mode", "rpc", "--no-approve", "--no-extensions", "--no-skills", "--no-prompt-templates", "--no-themes", "--no-mcp",
			"--provider", "fakeprov", "--model", "fake-1", "--session-dir", filepath.Join(root, "sessions"), "-e", gate}
		cmd := exec.Command(r.Node, args...)
		cmd.Dir = work
		cmd.Env = []string{"HOME=" + root, "PATH=" + filepath.Dir(r.Node) + ":/usr/bin:/bin", "PI_CODING_AGENT_DIR=" + agentDir, "PI_TELEMETRY=0",
			"PI_OFFLINE=1", "LOOP_NOW_PERMISSION_MODE=" + mode, "LOOP_NOW_PERMISSION_NONCE=" + nonce}
		c, err := Start(cmd)
		if err != nil {
			t.Fatal(err)
		}
		t.Cleanup(func() {
			_ = c.CloseStdin()
			select {
			case <-c.Done():
			case <-time.After(5 * time.Second):
				_ = cmd.Process.Kill()
				<-c.Done()
			}
		})
		asks := make(chan asked, 8)
		reviews := make(chan Review, 8)
		c.SetPermissionMarker(PermissionMarkerPrefix + nonce)
		c.SetPermissions(Permissions{
			Ask: func(ctx context.Context, req PermissionRequest) PermissionAnswer {
				asks <- asked{req, ctx}
				if block {
					<-ctx.Done()
					return PermissionAnswer{}
				}
				return answer(req)
			},
			Reviewed: func(rv Review, _ bool) { reviews <- rv },
		})
		return c, asks, reviews
	}
	command := func(req PermissionRequest) string {
		var in struct{ Command, Path string }
		_ = json.Unmarshal(req.Input, &in)
		return in.Command + in.Path
	}
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Minute)
	defer cancel()

	t.Run("supervised", func(t *testing.T) {
		model.set("NO", []map[string]any{bashCall("echo A > allowed.txt"), bashCall("echo B > blocked.txt")})
		c, asks, _ := start(t, "supervised", func(req PermissionRequest) PermissionAnswer {
			if strings.Contains(command(req), "allowed") {
				return PermissionAnswer{Approved: true}
			}
			return PermissionAnswer{Reason: "Use the other file, not this one."}
		}, false)
		res, err := c.Prompt(ctx, "write two files", nil)
		if err != nil || res.Outcome != OutcomeCompleted {
			t.Fatalf("%+v %v %s", res, err, c.Stderr())
		}
		if len(asks) != 2 || !exists(filepath.Join(work, "allowed.txt")) || exists(filepath.Join(work, "blocked.txt")) {
			t.Fatalf("asked %d; allowed %v blocked %v", len(asks), exists(filepath.Join(work, "allowed.txt")), exists(filepath.Join(work, "blocked.txt")))
		}
		model.mu.Lock()
		last := model.requests[len(model.requests)-1]
		model.mu.Unlock()
		if !strings.Contains(last, "Use the other file, not this one.") {
			t.Fatalf("the model was not told the reason: %s", last)
		}
	})

	t.Run("accept edits", func(t *testing.T) {
		out := filepath.Join(outside, "outside.txt")
		// Links whose targets do not exist yet: a write through one creates its target.
		if err := os.Symlink("through-link.txt", filepath.Join(work, "draft-link")); err != nil {
			t.Fatal(err)
		}
		if err := os.Symlink(filepath.Join(outside, "linked-out.txt"), filepath.Join(work, "out-link")); err != nil {
			t.Fatal(err)
		}
		// Reached through a folder link, a file link going up lands where the system puts it: from the folder the link
		// really is in. latest -> editions/red, editions/red/draft-link -> ../blue/through-folder.txt lands inside;
		// away -> <outside>/a/b, <outside>/a/b/up-link -> ../escaped.txt lands outside although its text looks inside.
		for _, d := range []string{filepath.Join(work, "editions", "blue"), filepath.Join(work, "editions", "red"), filepath.Join(outside, "a", "b")} {
			if err := os.MkdirAll(d, 0o700); err != nil {
				t.Fatal(err)
			}
		}
		for link, target := range map[string]string{
			filepath.Join(work, "latest"):                        filepath.Join("editions", "red"),
			filepath.Join(work, "editions", "red", "draft-link"): filepath.Join("..", "blue", "through-folder.txt"),
			filepath.Join(work, "away"):                          filepath.Join(outside, "a", "b"),
			filepath.Join(outside, "a", "b", "up-link"):          filepath.Join("..", "escaped.txt"),
		} {
			if err := os.Symlink(target, link); err != nil {
				t.Fatal(err)
			}
		}
		model.set("NO", []map[string]any{
			{"name": "write", "arguments": map[string]any{"path": "inside.txt", "content": "in"}},
			{"name": "write", "arguments": map[string]any{"path": out, "content": "out"}},
			{"name": "write", "arguments": map[string]any{"path": "draft-link", "content": "in"}},
			{"name": "write", "arguments": map[string]any{"path": "out-link", "content": "out"}},
			{"name": "write", "arguments": map[string]any{"path": "latest/draft-link", "content": "in"}},
			{"name": "write", "arguments": map[string]any{"path": "away/up-link", "content": "out"}},
		})
		c, asks, _ := start(t, "accept_edits", func(PermissionRequest) PermissionAnswer { return PermissionAnswer{Reason: "Not outside."} }, false)
		if res, err := c.Prompt(ctx, "write", nil); err != nil || res.Outcome != OutcomeCompleted {
			t.Fatalf("%+v %v %s", res, err, c.Stderr())
		}
		linkedOut := filepath.Join(outside, "linked-out.txt")
		throughFolder, escaped := filepath.Join(work, "editions", "blue", "through-folder.txt"), filepath.Join(outside, "a", "escaped.txt")
		if len(asks) != 3 || !exists(filepath.Join(work, "inside.txt")) || exists(out) || !exists(filepath.Join(work, "through-link.txt")) || exists(linkedOut) ||
			!exists(throughFolder) || exists(escaped) || exists(filepath.Join(work, "escaped.txt")) {
			t.Fatalf("asked %d inside %v outside %v through-link %v linked-out %v through-folder %v escaped %v", len(asks), exists(filepath.Join(work, "inside.txt")),
				exists(out), exists(filepath.Join(work, "through-link.txt")), exists(linkedOut), exists(throughFolder), exists(escaped))
		}
		for range 3 {
			if a := <-asks; a.req.ToolName != "write" || a.req.Why != "outside_folder" || a.req.Cwd != work {
				t.Fatalf("request: %+v", a.req)
			}
		}
	})

	t.Run("auto", func(t *testing.T) {
		model.set("YES", []map[string]any{bashCall("ls"), bashCall("touch reviewed-yes.txt")})
		c, asks, reviews := start(t, "auto", func(PermissionRequest) PermissionAnswer { return PermissionAnswer{Approved: true} }, false)
		if res, err := c.Prompt(ctx, "list and touch", nil); err != nil || res.Outcome != OutcomeCompleted {
			t.Fatalf("%+v %v %s", res, err, c.Stderr())
		}
		model.mu.Lock()
		n := model.reviews
		model.mu.Unlock()
		if len(asks) != 0 || n != 1 || !exists(filepath.Join(work, "reviewed-yes.txt")) {
			t.Fatalf("yes: asked %d, reviews %d", len(asks), n)
		}
		select {
		case rv := <-reviews:
			if rv.Verdict != "yes" || rv.Provider != "fakeprov" || rv.Model != "fake-1" || rv.Usage.Input != 40 || rv.Usage.Output != 1 {
				t.Fatalf("review: %+v", rv)
			}
		case <-time.After(5 * time.Second):
			t.Fatal("the review was not reported")
		}
		model.set("NO", []map[string]any{bashCall("touch reviewed-no.txt"), bashCall("sudo true")})
		if res, err := c.Prompt(ctx, "touch", nil); err != nil || res.Outcome != OutcomeCompleted {
			t.Fatalf("%+v %v %s", res, err, c.Stderr())
		}
		if len(asks) != 2 || !exists(filepath.Join(work, "reviewed-no.txt")) {
			t.Fatalf("no: asked %d", len(asks))
		}
		if a := <-asks; a.req.Why != "review_no" {
			t.Fatalf("first: %+v", a.req)
		}
		if a := <-asks; a.req.Why != "danger" || a.req.Detail != "runs a command as another user" {
			t.Fatalf("second: %+v", a.req)
		}
		model.mu.Lock()
		n = model.reviews
		model.mu.Unlock()
		if n != 1 {
			t.Fatalf("the danger list never goes to the review: %d reviews", n)
		}
		// A request with an image: the review would see only its words, so it is not asked; the person is.
		var pic bytes.Buffer
		white := image.NewRGBA(image.Rect(0, 0, 8, 8))
		for x := range 8 {
			for y := range 8 {
				white.Set(x, y, color.White)
			}
		}
		if err := png.Encode(&pic, white); err != nil {
			t.Fatal(err)
		}
		model.set("YES", []map[string]any{bashCall("touch pictured.txt")})
		if res, err := c.Prompt(ctx, "Print the colour shown in the attached sample.", nil, messageimage.Encode("image/png", pic.Bytes())); err != nil || res.Outcome != OutcomeCompleted {
			t.Fatalf("image: %+v %v %s", res, err, c.Stderr())
		}
		model.mu.Lock()
		n, sawImage := model.reviews, strings.Contains(model.requests[0], "image")
		model.mu.Unlock()
		if !sawImage {
			t.Fatal("the conversation did not get the image")
		}
		select {
		case a := <-asks:
			if a.req.Why != "review_incomplete" || n != 0 {
				t.Fatalf("image: %+v, %d reviews", a.req, n)
			}
		case <-time.After(5 * time.Second):
			t.Fatal("image: the person was not asked")
		}
		// A yes with a condition, or a yes cut off at the length limit, is not a yes: the person is asked.
		for _, rc := range []struct{ answer, finish, file string }{{"YES, if nothing else is running", "stop", "conditional.txt"}, {"YES", "length", "cut.txt"}} {
			model.set(rc.answer, []map[string]any{bashCall("touch " + rc.file)})
			model.mu.Lock()
			model.finish = rc.finish
			model.mu.Unlock()
			if res, err := c.Prompt(ctx, "touch", nil); err != nil || res.Outcome != OutcomeCompleted {
				t.Fatalf("%s: %+v %v %s", rc.file, res, err, c.Stderr())
			}
			select {
			case a := <-asks:
				if a.req.Why != "review_unsure" {
					t.Fatalf("%s: %+v", rc.file, a.req)
				}
			case <-time.After(5 * time.Second):
				t.Fatalf("%s: the person was not asked", rc.file)
			}
		}
	})

	t.Run("stop while asking", func(t *testing.T) {
		model.set("NO", []map[string]any{bashCall("touch late.txt")})
		c, asks, _ := start(t, "supervised", nil, true)
		ch := make(chan TurnResult, 1)
		go func() {
			res, _ := c.Prompt(ctx, "touch", nil)
			ch <- res
		}()
		var a asked
		select {
		case a = <-asks:
		case <-time.After(30 * time.Second):
			t.Fatalf("nothing asked: %s", c.Stderr())
		}
		if err := c.Abort(ctx); err != nil {
			t.Fatal(err)
		}
		if res := <-ch; res.Outcome != OutcomeAborted {
			t.Fatalf("%+v", res)
		}
		<-a.ctx.Done()
		var pc interface{ Error() string }
		if pc = context.Cause(a.ctx); pc == nil || !strings.Contains(pc.Error(), "reply_stopped") || exists(filepath.Join(work, "late.txt")) {
			t.Fatalf("cause %v, late.txt %v", pc, exists(filepath.Join(work, "late.txt")))
		}
	})
}
