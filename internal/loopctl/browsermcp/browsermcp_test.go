package browsermcp_test

import (
	"bufio"
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"

	"loop-now/internal/browsertools"
	"loop-now/internal/loopctl/browsermcp"
	"loop-now/internal/loopctl/toolmcp"
)

// session runs a server on pipes and lets the test send requests and read answers.
type session struct {
	t   *testing.T
	in  *io.PipeWriter
	out *bufio.Scanner
}

func start(t *testing.T, caller toolmcp.Caller) *session {
	t.Helper()
	inR, inW := io.Pipe()
	outR, outW := io.Pipe()
	s := &toolmcp.Server{Tools: browsermcp.Tools(), Caller: caller, Version: "9.9.9"}
	done := make(chan struct{})
	go func() {
		defer close(done)
		_ = s.Serve(context.Background(), inR, outW)
		outW.Close()
	}()
	t.Cleanup(func() {
		inW.Close()
		<-done
	})
	sc := bufio.NewScanner(outR)
	sc.Buffer(make([]byte, 1<<20), 1<<24)
	return &session{t: t, in: inW, out: sc}
}

func (s *session) send(v any) {
	s.t.Helper()
	b, _ := json.Marshal(v)
	if _, err := s.in.Write(append(b, '\n')); err != nil {
		s.t.Fatal(err)
	}
}

type answer struct {
	ID     json.RawMessage `json:"id"`
	Result json.RawMessage `json:"result"`
	Error  *struct {
		Code int `json:"code"`
	} `json:"error"`
}

func (s *session) read() answer {
	s.t.Helper()
	ch := make(chan answer, 1)
	go func() {
		var a answer
		if s.out.Scan() {
			_ = json.Unmarshal(s.out.Bytes(), &a)
		}
		ch <- a
	}()
	select {
	case a := <-ch:
		return a
	case <-time.After(5 * time.Second):
		s.t.Fatal("no answer")
		return answer{}
	}
}

type fakeCaller struct {
	mu    sync.Mutex
	calls []string
	block chan struct{}
	ended chan error
}

func (f *fakeCaller) Call(ctx context.Context, tool string, input json.RawMessage, toolCallID string) (toolmcp.Result, error) {
	f.mu.Lock()
	f.calls = append(f.calls, strings.TrimSpace(tool+" "+string(input)+" "+toolCallID))
	f.mu.Unlock()
	if tool == "wait" && f.block != nil {
		select {
		case <-f.block:
		case <-ctx.Done():
			f.ended <- ctx.Err()
			return toolmcp.Result{}, ctx.Err()
		}
	}
	if tool == "screenshot" {
		return toolmcp.Result{Content: []toolmcp.Content{{Type: "text", Text: "shot"}, {Type: "image", Data: "AAA=", MimeType: "image/jpeg"}}}, nil
	}
	if tool == "tabs_create" {
		return toolmcp.Result{Content: []toolmcp.Content{{Type: "text", Text: "Chrome has no window open"}}, IsError: true, Code: "browser_no_window"}, nil
	}
	return toolmcp.Result{Content: []toolmcp.Content{{Type: "text", Text: "did " + tool}}}, nil
}

func TestInitializeListAndCall(t *testing.T) {
	f := &fakeCaller{}
	s := start(t, f)
	// Claude Code first tries the 2026 discovery; it must get "method not found" to fall back to initialize.
	s.send(map[string]any{"jsonrpc": "2.0", "id": 1, "method": "server/discover", "params": map[string]any{}})
	if a := s.read(); a.Error == nil || a.Error.Code != -32601 {
		t.Fatalf("server/discover: %+v", a)
	}
	s.send(map[string]any{"jsonrpc": "2.0", "id": 2, "method": "initialize", "params": map[string]any{"protocolVersion": "2025-11-25", "capabilities": map[string]any{}, "clientInfo": map[string]any{"name": "claude-code"}}})
	var init struct {
		ProtocolVersion string `json:"protocolVersion"`
		ServerInfo      struct {
			Name, Version string
		} `json:"serverInfo"`
		Capabilities map[string]any `json:"capabilities"`
		Instructions string         `json:"instructions"`
	}
	if err := json.Unmarshal(s.read().Result, &init); err != nil {
		t.Fatal(err)
	}
	if init.ProtocolVersion != "2025-11-25" || init.ServerInfo.Name != "loop-now-browser" || init.ServerInfo.Version != "9.9.9" || init.Capabilities["tools"] == nil || !strings.Contains(init.Instructions, "upload_file") {
		t.Fatalf("initialize: %+v", init)
	}
	s.send(map[string]any{"jsonrpc": "2.0", "method": "notifications/initialized"})
	s.send(map[string]any{"jsonrpc": "2.0", "id": 3, "method": "tools/list", "params": map[string]any{"_meta": map[string]any{"progressToken": 0}}})
	var list struct {
		Tools []struct {
			Name        string          `json:"name"`
			Description string          `json:"description"`
			InputSchema json.RawMessage `json:"inputSchema"`
			Annotations struct {
				ReadOnlyHint bool `json:"readOnlyHint"`
			} `json:"annotations"`
		} `json:"tools"`
	}
	if err := json.Unmarshal(s.read().Result, &list); err != nil {
		t.Fatal(err)
	}
	want := browsertools.List()
	if len(list.Tools) != len(want) {
		t.Fatalf("%d tools", len(list.Tools))
	}
	for i, tool := range list.Tools {
		if tool.Name != want[i].Name || tool.Description != want[i].Description || string(tool.InputSchema) != string(want[i].InputSchema) || tool.Annotations.ReadOnlyHint == want[i].Acts {
			t.Fatalf("tool %d: %+v", i, tool)
		}
	}
	s.send(map[string]any{"jsonrpc": "2.0", "id": "a", "method": "tools/call", "params": map[string]any{"name": "screenshot", "arguments": map[string]any{"tabId": 4},
		"_meta": map[string]any{"claudecode/toolUseId": "toolu_9", "progressToken": 2}}})
	a := s.read()
	var res toolmcp.Result
	if err := json.Unmarshal(a.Result, &res); err != nil || string(a.ID) != `"a"` {
		t.Fatalf("%s %v", a.Result, err)
	}
	if len(res.Content) != 2 || res.Content[1].Type != "image" || res.Content[1].MimeType != "image/jpeg" || res.IsError {
		t.Fatalf("screenshot: %+v", res)
	}
	s.send(map[string]any{"jsonrpc": "2.0", "id": 5, "method": "tools/call", "params": map[string]any{"name": "rm_rf", "arguments": map[string]any{}}})
	if a := s.read(); a.Error == nil || a.Error.Code != -32602 {
		t.Fatalf("unknown tool: %+v", a)
	}
	s.send(map[string]any{"jsonrpc": "2.0", "id": 6, "method": "ping"})
	if a := s.read(); a.Error != nil || string(a.ID) != "6" {
		t.Fatalf("ping: %+v", a)
	}
	s.send(map[string]any{"jsonrpc": "2.0", "id": 9, "method": "tools/call", "params": map[string]any{"name": "tabs_list", "arguments": map[string]any{},
		"_meta": map[string]any{"callId": "exec-1", "x-codex-turn-metadata": map[string]any{}}}})
	if a := s.read(); a.Error != nil {
		t.Fatalf("Codex call: %+v", a)
	}
	s.send(map[string]any{"jsonrpc": "2.0", "id": 10, "method": "tools/call", "params": map[string]any{"name": "tabs_list", "arguments": map[string]any{},
		"_meta": map[string]any{"loop-now/toolCallId": "call_pi_1"}}})
	if a := s.read(); a.Error != nil {
		t.Fatalf("Pi call: %+v", a)
	}
	if f.calls[0] != `screenshot {"tabId":4} toolu_9` || f.calls[1] != `tabs_list {} exec-1` || f.calls[2] != `tabs_list {} call_pi_1` {
		t.Fatalf("calls %v", f.calls)
	}
	// A named answer carries its code in _meta (not as a field of the MCP result).
	s.send(map[string]any{"jsonrpc": "2.0", "id": 11, "method": "tools/call", "params": map[string]any{"name": "tabs_create", "arguments": map[string]any{"url": "https://example.com/"}}})
	var named map[string]json.RawMessage
	if a := s.read(); a.Error != nil || json.Unmarshal(a.Result, &named) != nil || string(named["_meta"]) != `{"loop-now/code":"browser_no_window"}` || named["code"] != nil || string(named["isError"]) != "true" {
		t.Fatalf("a named answer: %s", a.Result)
	}
}

// A call the client cancels (the person stopped the reply) ends its request to Loop Now and gets no answer.
func TestACancelledCallEndsItsRequest(t *testing.T) {
	f := &fakeCaller{block: make(chan struct{}), ended: make(chan error, 1)}
	s := start(t, f)
	s.send(map[string]any{"jsonrpc": "2.0", "id": 7, "method": "tools/call", "params": map[string]any{"name": "wait", "arguments": map[string]any{"seconds": 30}}})
	for deadline := time.Now().Add(5 * time.Second); ; time.Sleep(5 * time.Millisecond) {
		f.mu.Lock()
		n := len(f.calls)
		f.mu.Unlock()
		if n == 1 {
			break
		}
		if time.Now().After(deadline) {
			t.Fatal("the call never started")
		}
	}
	s.send(map[string]any{"jsonrpc": "2.0", "method": "notifications/cancelled", "params": map[string]any{"requestId": 7, "reason": "user stopped"}})
	select {
	case err := <-f.ended:
		if err == nil {
			t.Fatal("not cancelled")
		}
	case <-time.After(5 * time.Second):
		t.Fatal("the request to Loop Now was not cancelled")
	}
	s.send(map[string]any{"jsonrpc": "2.0", "id": 8, "method": "ping"})
	if a := s.read(); string(a.ID) != "8" {
		t.Fatalf("the cancelled call was answered: %+v", a)
	}
}

// runMain runs Main on the requests and returns its answers once it has given want of them; stdin stays open until
// then (at its end Main cancels the calls in progress, as their CLI is gone).
func runMain(t *testing.T, env map[string]string, requests []string, want int) []string {
	t.Helper()
	inR, inW := io.Pipe()
	outR, outW := io.Pipe()
	done := make(chan int, 1)
	go func() {
		var errOut strings.Builder
		done <- browsermcp.Main(context.Background(), inR, outW, &errOut, func(k string) string { return env[k] }, "1.0", "darwin", "arm64")
		outW.Close()
	}()
	for _, r := range requests {
		if _, err := inW.Write([]byte(r + "\n")); err != nil {
			t.Fatal(err)
		}
	}
	sc := bufio.NewScanner(outR)
	var lines []string
	for len(lines) < want && sc.Scan() {
		lines = append(lines, sc.Text())
	}
	inW.Close()
	for sc.Scan() {
	}
	if code := <-done; code != 0 {
		t.Fatalf("exit %d", code)
	}
	return lines
}

// Main calls the Agent API with the Agent's token; a refusal from the server is a tool error the model reads.
func TestMainCallsTheAgentAPIWithTheAgentsToken(t *testing.T) {
	var mu sync.Mutex
	var got []string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		b, _ := io.ReadAll(r.Body)
		mu.Lock()
		got = append(got, r.Method+" "+r.URL.Path+" "+r.Header.Get("Authorization")+" "+string(b))
		mu.Unlock()
		w.Header().Set("Content-Type", "application/json")
		if strings.Contains(string(b), `"tabs_close"`) {
			w.WriteHeader(403)
			_, _ = w.Write([]byte(`{"error":{"code":"forbidden","message":"This Agent cannot use Chrome."}}`))
			return
		}
		_, _ = w.Write([]byte(`{"content":[{"type":"text","text":"Your tabs: none"}],"isError":false}`))
	}))
	defer srv.Close()
	env := map[string]string{"LOOPCTL_AGENT_URL": srv.URL + "/agent/v1", "LOOPCTL_AGENT_TOKEN": "lna_abc.def"}
	lines := runMain(t, env, []string{
		`{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"tabs_list","arguments":{},"_meta":{"claudecode/toolUseId":"toolu_7"}}}`,
		`{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"tabs_close","arguments":{"tabId":1}}}`,
	}, 2)
	mu.Lock()
	defer mu.Unlock()
	want := `POST /agent/v1/browser/actions Bearer lna_abc.def {"input":{},"tool":"tabs_list","toolCallId":"toolu_7"}`
	if len(got) != 2 || (got[0] != want && got[1] != want) {
		t.Fatalf("requests: %q", got)
	}
	all := strings.Join(lines, "\n")
	if len(lines) != 2 || !strings.Contains(all, `"Your tabs: none"`) || !strings.Contains(all, `"isError":true`) ||
		!strings.Contains(all, "You cannot use the browser: This Agent cannot use Chrome.") {
		t.Fatalf("answers:\n%s", all)
	}
}

func TestWithoutAnAgentIdentityEveryCallSaysSo(t *testing.T) {
	lines := runMain(t, map[string]string{}, []string{`{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"tabs_list","arguments":{}}}`}, 1)
	if len(lines) != 1 || !strings.Contains(lines[0], "only for an Agent inside Loop Now") || !strings.Contains(lines[0], `"isError":true`) {
		t.Fatalf("%v", lines)
	}
}
