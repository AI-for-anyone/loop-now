package pirpc

import (
	"bufio"
	"context"
	"encoding/json"
	"fmt"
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
	"loop-now/internal/browsertools"
)

// browserModel is an OpenAI-compatible chat completions endpoint on loopback for TestInstalledPiBrowserTools: the
// first request gets one tool call, the second another, every other request the text "done"; it keeps every request.
type browserModel struct {
	mu       sync.Mutex
	calls    [][2]string // name, arguments as JSON
	requests []string
}

func (m *browserModel) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	body, _ := io.ReadAll(r.Body)
	m.mu.Lock()
	m.requests = append(m.requests, string(body))
	var call *[2]string
	if len(m.calls) > 0 {
		call, m.calls = &m.calls[0], m.calls[1:]
	}
	n := len(m.requests)
	m.mu.Unlock()
	w.Header().Set("Content-Type", "text/event-stream")
	chunk := func(delta map[string]any, finish any) {
		b, _ := json.Marshal(map[string]any{"id": "chatcmpl-1", "object": "chat.completion.chunk", "created": 0, "model": "fake-1",
			"choices": []any{map[string]any{"index": 0, "delta": delta, "finish_reason": finish}},
			"usage":   map[string]any{"prompt_tokens": 40, "completion_tokens": 1, "total_tokens": 41}})
		fmt.Fprintf(w, "data: %s\n\n", b)
	}
	if call == nil {
		chunk(map[string]any{"role": "assistant", "content": "done"}, "stop")
	} else {
		chunk(map[string]any{"role": "assistant", "tool_calls": []any{map[string]any{"index": 0, "id": fmt.Sprintf("call_browser_%d", n), "type": "function",
			"function": map[string]any{"name": call[0], "arguments": call[1]}}}}, "tool_calls")
	}
	fmt.Fprint(w, "data: [DONE]\n\n")
}

// TestInstalledPiBrowserTools runs the real Pi (LOOP_NOW_TEST_PI) with Loop Now's browser tools extension as Loop Now
// starts it for an Agent without its own configuration (--no-extensions, --no-mcp), a scripted model on loopback and a
// fake of loopctl's browser MCP server, in a temporary agent folder: nothing reaches a real model, Chrome or the
// person's ~/.pi. The model is offered the tools directly, its calls reach the server with Pi's tool call id, and a
// screenshot's image goes back to the model. In Supervised, with Loop Now's permission gate loaded too, the gate lets
// the browser tools through: the Loop Now server asks about them, so the gate shows no card of its own.
func TestInstalledPiBrowserTools(t *testing.T) {
	r := installedPi(t)
	root, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	private := filepath.Join(root, "private")
	if err := os.Mkdir(private, 0o700); err != nil {
		t.Fatal(err)
	}
	assets, err := authhelper.Install(filepath.Join(private, "helper"))
	if err != nil {
		t.Fatal(err)
	}
	// loopctl runs the fake browser MCP server with the node that runs Pi.
	fake, err := filepath.Abs(filepath.Join("..", "..", "..", "..", "..", "auth-helper", "testdata", "fake-browser-mcp.mjs"))
	if err != nil {
		t.Fatal(err)
	}
	loopctl := filepath.Join(root, "loopctl")
	if err := os.WriteFile(loopctl, []byte(fmt.Sprintf("#!/bin/sh\nexec %q %q \"$@\"\n", r.Node, fake)), 0o700); err != nil {
		t.Fatal(err)
	}
	tools, _ := json.Marshal(browsertools.MCPList())
	for _, mode := range []string{"full", "supervised"} {
		t.Run(mode, func(t *testing.T) {
			model := &browserModel{calls: [][2]string{
				{"mcp__loop_now_browser__tabs_create", `{"url":"https://example.com/"}`},
				{"mcp__loop_now_browser__screenshot", `{"tabId":7}`},
			}}
			srv := httptest.NewServer(model)
			defer srv.Close()
			dir := filepath.Join(root, mode)
			agentDir, work := filepath.Join(dir, "agent"), filepath.Join(dir, "work")
			for _, d := range []string{agentDir, work} {
				if err := os.MkdirAll(d, 0o700); err != nil {
					t.Fatal(err)
				}
			}
			models, _ := json.Marshal(map[string]any{"providers": map[string]any{"fakeprov": map[string]any{"baseUrl": srv.URL + "/v1", "api": "openai-completions",
				"apiKey": "test-only-key", "models": []any{map[string]any{"id": "fake-1", "name": "Fake 1", "contextWindow": 32000, "maxTokens": 4096, "input": []string{"text", "image"}}}}}})
			if err := os.WriteFile(filepath.Join(agentDir, "models.json"), models, 0o600); err != nil {
				t.Fatal(err)
			}
			mcpLog := filepath.Join(dir, "mcp.jsonl")
			args := []string{r.CLI, "--mode", "rpc", "--no-approve", "--no-extensions", "--no-skills", "--no-prompt-templates", "--no-themes", "--no-mcp",
				"--provider", "fakeprov", "--model", "fake-1", "--session-dir", filepath.Join(dir, "sessions")}
			env := []string{"HOME=" + root, "PATH=" + filepath.Dir(r.Node) + ":/usr/bin:/bin", "PI_CODING_AGENT_DIR=" + agentDir, "PI_TELEMETRY=0", "PI_OFFLINE=1",
				"LOOP_NOW_BROWSER_MCP=" + loopctl, "LOOP_NOW_BROWSER_TOOLS=" + string(tools), "FAKE_MCP_LOG=" + mcpLog, "LOOPCTL_AGENT_URL=http://127.0.0.1:1/agent"}
			nonce := "0123456789abcdef-browser"
			if mode != "full" {
				// The gate first, as Loop Now starts Pi.
				args = append(args, "-e", filepath.Join(assets, "pi-permission-gate.mjs"))
				env = append(env, "LOOP_NOW_PERMISSION_MODE="+mode, "LOOP_NOW_PERMISSION_NONCE="+nonce)
			}
			cmd := exec.Command(r.Node, append(args, "-e", filepath.Join(assets, "pi-browser-tools.mjs"))...)
			cmd.Dir = work
			cmd.Env = env
			c, err := Start(cmd)
			if err != nil {
				t.Fatal(err)
			}
			t.Cleanup(func() {
				_ = c.CloseStdin()
				select {
				case <-c.Done():
				case <-time.After(10 * time.Second):
					_ = cmd.Process.Kill()
				}
			})
			var mu sync.Mutex
			var asked []string
			if mode != "full" {
				c.SetPermissionMarker(PermissionMarkerPrefix + nonce)
				c.SetPermissions(Permissions{Ask: func(_ context.Context, req PermissionRequest) PermissionAnswer {
					mu.Lock()
					asked = append(asked, req.ToolName)
					mu.Unlock()
					return PermissionAnswer{Reason: "the gate should not have asked"}
				}})
			}
			ctx, cancel := context.WithTimeout(context.Background(), 60*time.Second)
			defer cancel()
			res, err := c.Prompt(ctx, "Open example.com and take a screenshot.", nil)
			if err != nil || res.Outcome != OutcomeCompleted {
				t.Fatalf("turn: %+v %v\n%s", res, err, c.Stderr())
			}
			mu.Lock()
			if len(asked) != 0 {
				t.Fatalf("the gate asked about %v", asked)
			}
			mu.Unlock()

			model.mu.Lock()
			requests := append([]string(nil), model.requests...)
			model.mu.Unlock()
			if len(requests) != 3 {
				t.Fatalf("%d model requests", len(requests))
			}
			var first struct {
				Tools []struct {
					Function struct {
						Name string `json:"name"`
					} `json:"function"`
				} `json:"tools"`
			}
			_ = json.Unmarshal([]byte(requests[0]), &first)
			offered := map[string]bool{}
			for _, tool := range first.Tools {
				offered[tool.Function.Name] = true
			}
			for _, tool := range browsertools.List() {
				if !offered["mcp__loop_now_browser__"+tool.Name] {
					t.Fatalf("the model is not offered %s: %v", tool.Name, offered)
				}
			}
			if !strings.Contains(requests[2], `"image_url"`) && !strings.Contains(requests[2], "data:image/jpeg;base64,AAAA") {
				t.Fatalf("the screenshot's image does not reach the model: %s", requests[2])
			}

			f, err := os.Open(mcpLog)
			if err != nil {
				t.Fatalf("the browser MCP server never started: %v\n%s", err, c.Stderr())
			}
			defer f.Close()
			var calls []string
			starts := 0
			sc := bufio.NewScanner(f)
			for sc.Scan() {
				var m struct {
					Start  []string `json:"start"`
					Method string   `json:"method"`
					Params struct {
						Name      string            `json:"name"`
						Arguments json.RawMessage   `json:"arguments"`
						Meta      map[string]string `json:"_meta"`
					} `json:"params"`
				}
				_ = json.Unmarshal(sc.Bytes(), &m)
				if m.Start != nil {
					starts++
				}
				if m.Method == "tools/call" {
					calls = append(calls, m.Params.Name+" "+string(m.Params.Arguments)+" "+m.Params.Meta["loop-now/toolCallId"])
				}
			}
			if starts != 1 || len(calls) != 2 || calls[0] != `tabs_create {"url":"https://example.com/"} call_browser_1` || calls[1] != `screenshot {"tabId":7} call_browser_2` {
				t.Fatalf("server started %d times, calls %q", starts, calls)
			}
		})
	}
}
