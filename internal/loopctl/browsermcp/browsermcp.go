// Package browsermcp is `loopctl browser mcp`: the stdio MCP server that gives an Agent's CLI Loop Now's browser
// tools. It lists the tools (internal/browsertools) and runs each call through the Agent API (POST /browser/actions)
// with the Agent's own identity (LOOPCTL_AGENT_URL and LOOPCTL_AGENT_TOKEN), so the server checks the Agent's tabs and
// asks the person. Messages are newline-delimited JSON-RPC 2.0 on stdin and stdout; nothing else is written to stdout.
package browsermcp

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"slices"
	"sync"
	"time"

	"loop-now/internal/browsertools"
	"loop-now/internal/loopctl/conn"
	"loop-now/internal/loopctl/output"
)

// Content is one part of a tool result (text, or an image).
type Content struct {
	Type     string `json:"type"`
	Text     string `json:"text,omitempty"`
	Data     string `json:"data,omitempty"`
	MimeType string `json:"mimeType,omitempty"`
}

// Result is a tool result.
type Result struct {
	Content []Content `json:"content"`
	IsError bool      `json:"isError"`
	// Code names an answer that has a name of its own (the Agent API's BrowserActionResult.code); the MCP result carries
	// it in _meta as loop-now/code.
	Code string `json:"code,omitempty"`
}

// Caller runs one browser tool; toolCallID is the CLI's id of the call, empty when it gave none.
type Caller interface {
	Call(ctx context.Context, tool string, input json.RawMessage, toolCallID string) (Result, error)
}

// toolCallID is the CLI's id of a tool call from the request's _meta: Claude Code sends claudecode/toolUseId (the
// tool_use id its run record shows), Codex callId (its item id), Loop Now's browser tools extension for Pi
// loop-now/toolCallId (Pi's tool call id).
func toolCallID(meta map[string]json.RawMessage) string {
	for _, key := range []string{"claudecode/toolUseId", "callId", "loop-now/toolCallId"} {
		var id string
		if json.Unmarshal(meta[key], &id) == nil && id != "" && len(id) <= 256 {
			return id
		}
	}
	return ""
}

// protocolVersions are the MCP versions this server speaks; it answers with the client's when it is one of them.
var protocolVersions = []string{"2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"}

const instructions = "Loop Now's browser tools act in the person's own Chrome, where they are signed in to their sites, so you act as them. " +
	"You can use only the tabs you open (tabs_create); they sit in the shared \"Loop Now\" tab group. Read a page with read_page to get element refs, " +
	"then click or type with them. To upload files, use upload_file: never click an upload button to pick files (no system window opens for you). " +
	"The person may be asked to allow opening a site, clicking, typing, pressing keys, uploading files and closing a tab. " +
	"Close your tabs when you are done."

type request struct {
	JSONRPC string          `json:"jsonrpc"`
	ID      json.RawMessage `json:"id,omitempty"`
	Method  string          `json:"method"`
	Params  json.RawMessage `json:"params,omitempty"`
}

type rpcError struct {
	Code    int    `json:"code"`
	Message string `json:"message"`
}

// Server is one MCP session.
type Server struct {
	Caller  Caller
	Version string

	wmu      sync.Mutex
	out      io.Writer
	mu       sync.Mutex
	inflight map[string]context.CancelFunc
	wg       sync.WaitGroup
}

// Serve reads requests from in until it ends, answering on out.
func (s *Server) Serve(ctx context.Context, in io.Reader, out io.Writer) error {
	s.out = out
	s.inflight = map[string]context.CancelFunc{}
	defer s.wg.Wait()
	sc := bufio.NewScanner(in)
	sc.Buffer(make([]byte, 64<<10), 16<<20)
	for sc.Scan() {
		line := sc.Bytes()
		if len(line) == 0 {
			continue
		}
		var req request
		if err := json.Unmarshal(line, &req); err != nil {
			s.reply(json.RawMessage("null"), nil, &rpcError{Code: -32700, Message: "parse error"})
			continue
		}
		s.handle(ctx, req)
	}
	s.mu.Lock()
	for _, cancel := range s.inflight {
		cancel()
	}
	s.mu.Unlock()
	return sc.Err()
}

func (s *Server) handle(ctx context.Context, req request) {
	notification := len(req.ID) == 0 || string(req.ID) == "null"
	switch req.Method {
	case "initialize":
		var p struct {
			ProtocolVersion string `json:"protocolVersion"`
		}
		_ = json.Unmarshal(req.Params, &p)
		version := protocolVersions[1]
		if slices.Contains(protocolVersions, p.ProtocolVersion) {
			version = p.ProtocolVersion
		}
		s.reply(req.ID, map[string]any{"protocolVersion": version, "capabilities": map[string]any{"tools": map[string]any{"listChanged": false}},
			"serverInfo": map[string]any{"name": browsertools.ServerName, "title": "Loop Now browser", "version": s.Version}, "instructions": instructions}, nil)
	case "ping":
		s.reply(req.ID, map[string]any{}, nil)
	case "tools/list":
		s.reply(req.ID, map[string]any{"tools": browsertools.MCPList()}, nil)
	case "tools/call":
		var p struct {
			Name      string                     `json:"name"`
			Arguments json.RawMessage            `json:"arguments"`
			Meta      map[string]json.RawMessage `json:"_meta"`
		}
		if err := json.Unmarshal(req.Params, &p); err != nil || p.Name == "" {
			s.reply(req.ID, nil, &rpcError{Code: -32602, Message: "tools/call needs a tool name"})
			return
		}
		if _, ok := browsertools.Lookup(p.Name); !ok {
			s.reply(req.ID, nil, &rpcError{Code: -32602, Message: "unknown tool " + p.Name})
			return
		}
		cctx, cancel := context.WithCancel(ctx)
		key := string(req.ID)
		s.mu.Lock()
		s.inflight[key] = cancel
		s.mu.Unlock()
		s.wg.Add(1)
		go func() {
			defer s.wg.Done()
			defer func() {
				s.mu.Lock()
				delete(s.inflight, key)
				s.mu.Unlock()
				cancel()
			}()
			res, err := s.Caller.Call(cctx, p.Name, p.Arguments, toolCallID(p.Meta))
			if cctx.Err() != nil {
				return // cancelled: no answer
			}
			if err != nil {
				res = Result{Content: []Content{{Type: "text", Text: err.Error()}}, IsError: true}
			}
			if len(res.Content) == 0 {
				res.Content = []Content{{Type: "text", Text: "Done."}}
			}
			out := map[string]any{"content": res.Content, "isError": res.IsError}
			if res.Code != "" {
				out["_meta"] = map[string]any{"loop-now/code": res.Code}
			}
			s.reply(req.ID, out, nil)
		}()
	case "notifications/cancelled":
		var p struct {
			RequestID json.RawMessage `json:"requestId"`
		}
		_ = json.Unmarshal(req.Params, &p)
		s.mu.Lock()
		cancel := s.inflight[string(p.RequestID)]
		s.mu.Unlock()
		if cancel != nil {
			cancel()
		}
	default:
		if !notification {
			s.reply(req.ID, nil, &rpcError{Code: -32601, Message: "method not found: " + req.Method})
		}
	}
}

func (s *Server) reply(id json.RawMessage, result any, e *rpcError) {
	msg := map[string]any{"jsonrpc": "2.0", "id": id}
	if e != nil {
		msg["error"] = e
	} else {
		msg["result"] = result
	}
	b, err := json.Marshal(msg)
	if err != nil {
		b, _ = json.Marshal(map[string]any{"jsonrpc": "2.0", "id": id, "error": rpcError{Code: -32603, Message: err.Error()}})
	}
	s.wmu.Lock()
	defer s.wmu.Unlock()
	_, _ = s.out.Write(append(b, '\n'))
}

// HTTPCaller runs tools through the Agent API. A conn.Client keeps what its last response said, so each call (calls may
// run at the same time) gets its own.
type HTTPCaller struct{ NewClient func() *conn.Client }

// Call posts the tool to /browser/actions; an error from the server or the connection becomes a result the model
// reads.
func (h HTTPCaller) Call(ctx context.Context, tool string, input json.RawMessage, toolCallID string) (Result, error) {
	if len(input) == 0 {
		input = json.RawMessage("{}")
	}
	req := map[string]any{"tool": tool, "input": input}
	if toolCallID != "" {
		req["toolCallId"] = toolCallID
	}
	body, _ := json.Marshal(req)
	resp, e := h.NewClient().Do(ctx, conn.Request{Method: http.MethodPost, Path: []string{"browser", "actions"}, Body: body, ContentType: "application/json"})
	if e != nil {
		return Result{}, errors.New(errorText(e))
	}
	var res Result
	if err := json.Unmarshal(resp.Data, &res); err != nil {
		return Result{}, fmt.Errorf("Loop Now answered the browser tool with something unreadable: %v", err)
	}
	return res, nil
}

func errorText(e *output.Error) string {
	switch {
	case e.HTTPStatus == http.StatusForbidden:
		return "You cannot use the browser: " + e.Message
	case e.HTTPStatus == 0:
		return "Loop Now could not be reached for the browser tool: " + e.Message
	}
	return e.Message
}

// unavailable answers every call when loopctl has no Agent identity.
type unavailable struct{ why string }

func (u unavailable) Call(context.Context, string, json.RawMessage, string) (Result, error) {
	return Result{}, errors.New(u.why)
}

// Main runs `loopctl browser mcp` and returns its exit code. Without an Agent identity it still answers, saying so
// on every call.
func Main(ctx context.Context, in io.Reader, out, errOut io.Writer, getenv func(string) string, version, goos, goarch string) int {
	var caller Caller
	settings, e := conn.Resolve(conn.Options{Getenv: getenv, Timeout: 24 * time.Hour})
	switch {
	case e != nil:
		caller = unavailable{why: "The browser tools run only for an Agent inside Loop Now: " + e.Message}
	case settings.Identity != conn.IdentityAgent:
		caller = unavailable{why: "The browser tools run only for an Agent inside Loop Now (LOOPCTL_AGENT_TOKEN is not set)."}
	default:
		caller = HTTPCaller{NewClient: func() *conn.Client {
			return conn.NewClient(settings, conn.ClientOptions{Version: version, GOOS: goos, GOARCH: goarch})
		}}
	}
	s := &Server{Caller: caller, Version: version}
	if err := s.Serve(ctx, in, out); err != nil {
		fmt.Fprintln(errOut, "loopctl browser mcp:", err)
		return 1
	}
	return 0
}
