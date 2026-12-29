package drawingmcp_test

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

	"loop-now/internal/drawingtools"
	"loop-now/internal/loopctl/drawingmcp"
)

// runMain runs Main on the requests, one after another, and returns its answers.
func runMain(t *testing.T, env map[string]string, requests ...string) []string {
	t.Helper()
	inR, inW := io.Pipe()
	outR, outW := io.Pipe()
	done := make(chan int, 1)
	go func() {
		var errOut strings.Builder
		done <- drawingmcp.Main(context.Background(), inR, outW, &errOut, func(k string) string { return env[k] }, "9.9.9", "darwin", "arm64")
		outW.Close()
	}()
	sc := bufio.NewScanner(outR)
	sc.Buffer(make([]byte, 1<<20), 1<<24)
	var lines []string
	for _, r := range requests {
		if _, err := inW.Write([]byte(r + "\n")); err != nil {
			t.Fatal(err)
		}
		if !sc.Scan() {
			t.Fatalf("no answer to %s", r)
		}
		lines = append(lines, sc.Text())
	}
	inW.Close()
	if code := <-done; code != 0 {
		t.Fatalf("exit %d", code)
	}
	return lines
}

// The platform prompt says how to draw, so the server has no instructions: every Agent would pay for them twice.
func TestInitializeAndListTheDrawingTools(t *testing.T) {
	lines := runMain(t, map[string]string{},
		`{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-11-25","capabilities":{},"clientInfo":{"name":"claude-code"}}}`,
		`{"jsonrpc":"2.0","id":2,"method":"tools/list"}`)
	var init struct {
		Result map[string]json.RawMessage `json:"result"`
	}
	if err := json.Unmarshal([]byte(lines[0]), &init); err != nil {
		t.Fatal(err)
	}
	if _, has := init.Result["instructions"]; has || string(init.Result["protocolVersion"]) != `"2025-11-25"` ||
		string(init.Result["serverInfo"]) != `{"name":"loop-now-drawings","title":"Loop Now drawings","version":"9.9.9"}` {
		t.Fatalf("initialize: %s", lines[0])
	}
	var list struct {
		Result struct {
			Tools []struct {
				Name        string          `json:"name"`
				Description string          `json:"description"`
				InputSchema json.RawMessage `json:"inputSchema"`
				Annotations struct {
					ReadOnlyHint bool `json:"readOnlyHint"`
				} `json:"annotations"`
			} `json:"tools"`
		} `json:"result"`
	}
	if err := json.Unmarshal([]byte(lines[1]), &list); err != nil {
		t.Fatal(err)
	}
	want := drawingtools.List()
	if len(list.Result.Tools) != len(want) {
		t.Fatalf("%d tools", len(list.Result.Tools))
	}
	for i, tool := range list.Result.Tools {
		if tool.Name != want[i].Name || tool.Description != want[i].Description || string(tool.InputSchema) != string(want[i].InputSchema) || tool.Annotations.ReadOnlyHint == want[i].Changes {
			t.Fatalf("tool %d: %+v", i, tool)
		}
	}
}

// A call goes to the Agent API with the Agent's own token; a refusal from the server is a tool error the model reads.
func TestCallsGoToTheAgentAPI(t *testing.T) {
	var mu sync.Mutex
	var got []string
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		b, _ := io.ReadAll(r.Body)
		mu.Lock()
		got = append(got, r.Method+" "+r.URL.Path+" "+r.Header.Get("Authorization")+" "+string(b))
		mu.Unlock()
		w.Header().Set("Content-Type", "application/json")
		if strings.Contains(string(b), `"rename_drawing"`) {
			w.WriteHeader(403)
			_, _ = w.Write([]byte(`{"error":{"code":"forbidden","message":"An Agent of the platform has no drawings."}}`))
			return
		}
		_, _ = w.Write([]byte(`{"content":[{"type":"text","text":"a picture"},{"type":"image","data":"AAA=","mimeType":"image/png"}],"isError":false}`))
	}))
	defer srv.Close()
	lines := runMain(t, map[string]string{"LOOPCTL_AGENT_URL": srv.URL + "/agent/v1", "LOOPCTL_AGENT_TOKEN": "lna_abc.def"},
		`{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"get_image","arguments":{"drawing":"Login"},"_meta":{"claudecode/toolUseId":"toolu_7"}}}`,
		`{"jsonrpc":"2.0","id":2,"method":"tools/call","params":{"name":"rename_drawing","arguments":{"drawing":"Login","name":"Sign in"}}}`,
		`{"jsonrpc":"2.0","id":3,"method":"tools/call","params":{"name":"delete_drawing","arguments":{}}}`)
	if want := `POST /agent/v1/drawings/actions Bearer lna_abc.def {"input":{"drawing":"Login"},"tool":"get_image","toolCallId":"toolu_7"}`; len(got) != 2 || got[0] != want {
		t.Fatalf("requests: %q", got)
	}
	if !strings.Contains(lines[0], `{"data":"AAA=","mimeType":"image/png","type":"image"}`) && !strings.Contains(lines[0], `{"type":"image","data":"AAA=","mimeType":"image/png"}`) {
		t.Fatalf("a picture: %s", lines[0])
	}
	if !strings.Contains(lines[1], `"isError":true`) || !strings.Contains(lines[1], "You cannot use the drawings: An Agent of the platform has no drawings.") {
		t.Fatalf("a refusal: %s", lines[1])
	}
	if !strings.Contains(lines[2], `"code":-32602`) {
		t.Fatalf("an unknown tool: %s", lines[2])
	}
}

func TestWithoutAnAgentIdentityEveryCallSaysSo(t *testing.T) {
	lines := runMain(t, map[string]string{}, `{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"list_drawings","arguments":{}}}`)
	if !strings.Contains(lines[0], "The drawing tools run only for an Agent inside Loop Now") || !strings.Contains(lines[0], `"isError":true`) {
		t.Fatalf("%v", lines)
	}
}
