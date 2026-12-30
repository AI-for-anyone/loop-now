package acp

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"maps"
	"slices"
	"strings"
	"sync"
	"time"
	"unicode"

	"loop-now/internal/server/executor"
	"loop-now/internal/server/executor/local/runturn"
	"loop-now/internal/server/messageimage"
)

// Agent is what the agent says about itself in initialize.
type Agent struct {
	ProtocolVersion int
	LoadSession     bool
	Images          bool
	// Meta is the agent's own _meta (for example the models Grok lists there).
	Meta json.RawMessage
}

// Initialize opens the connection. The client offers no file system and no terminal.
func (c *Client) Initialize(ctx context.Context, name, version string) (Agent, error) {
	var out struct {
		ProtocolVersion   int `json:"protocolVersion"`
		AgentCapabilities struct {
			LoadSession        bool `json:"loadSession"`
			PromptCapabilities struct {
				Image bool `json:"image"`
			} `json:"promptCapabilities"`
		} `json:"agentCapabilities"`
		Meta json.RawMessage `json:"_meta"`
	}
	params := map[string]any{"protocolVersion": ProtocolVersion,
		"clientCapabilities": map[string]any{"fs": map[string]any{"readTextFile": false, "writeTextFile": false}, "terminal": false,
			"elicitation": map[string]any{"form": map[string]any{}}},
		"clientInfo": map[string]any{"name": name, "version": version}}
	if err := c.Call(ctx, "initialize", params, &out); err != nil {
		return Agent{}, err
	}
	return Agent{ProtocolVersion: out.ProtocolVersion, LoadSession: out.AgentCapabilities.LoadSession, Images: out.AgentCapabilities.PromptCapabilities.Image, Meta: out.Meta}, nil
}

// MCPServer is an MCP server given to a session (the stdio kind, which every agent supports).
type MCPServer struct {
	Name    string
	Command string
	Args    []string
	Env     map[string]string
}

func mcpParams(servers []MCPServer) []any {
	out := []any{}
	for _, s := range servers {
		env := []any{}
		for k, v := range s.Env {
			env = append(env, map[string]any{"name": k, "value": v})
		}
		args := s.Args
		if args == nil {
			args = []string{}
		}
		out = append(out, map[string]any{"name": s.Name, "command": s.Command, "args": args, "env": env})
	}
	return out
}

// Model is a model an agent offers in a session.
type Model struct {
	ID, Name string
	Meta     json.RawMessage
}

// Session is a session the agent opened or loaded.
type Session struct {
	ID     string
	Models []Model
	// Modes are the ids of the session modes the agent offers (session/set_mode), when it says.
	Modes []string
	// Replayed is how many history updates the agent sent while loading the session (0 for a new one).
	Replayed int
}

type sessionResponse struct {
	SessionID string `json:"sessionId"`
	Models    struct {
		AvailableModels []struct {
			ModelID string          `json:"modelId"`
			Name    string          `json:"name"`
			Meta    json.RawMessage `json:"_meta"`
		} `json:"availableModels"`
	} `json:"models"`
	Modes struct {
		AvailableModes []struct {
			ID string `json:"id"`
		} `json:"availableModes"`
	} `json:"modes"`
}

func (r sessionResponse) session() Session {
	s := Session{ID: r.SessionID}
	for _, m := range r.Models.AvailableModels {
		s.Models = append(s.Models, Model{ID: m.ModelID, Name: m.Name, Meta: m.Meta})
	}
	for _, m := range r.Modes.AvailableModes {
		s.Modes = append(s.Modes, m.ID)
	}
	return s
}

// NewSession opens a new session in cwd.
func (c *Client) NewSession(ctx context.Context, cwd string, mcp []MCPServer) (Session, error) {
	var out sessionResponse
	if err := c.Call(ctx, "session/new", map[string]any{"cwd": cwd, "mcpServers": mcpParams(mcp)}, &out); err != nil {
		return Session{}, err
	}
	if out.SessionID == "" {
		return Session{}, errors.New("acp: session/new returned no session id")
	}
	return out.session(), nil
}

// loading counts the history a session/load replays.
type loading struct {
	sessionID string
	count     int
	last      time.Time
}

// LoadSession continues a saved session; the agent replays its history as updates, which are counted and not passed
// on. Some agents never answer session/load: once history was replayed and the agent stayed quiet for LoadQuiet, the
// session counts as loaded.
func (c *Client) LoadSession(ctx context.Context, sessionID, cwd string, mcp []MCPServer) (Session, error) {
	l := &loading{sessionID: sessionID, last: time.Now()}
	c.mu.Lock()
	c.loading = l
	c.mu.Unlock()
	defer func() {
		c.mu.Lock()
		if c.loading == l {
			c.loading = nil
		}
		c.mu.Unlock()
	}()
	ch, err := c.request("session/load", map[string]any{"sessionId": sessionID, "cwd": cwd, "mcpServers": mcpParams(mcp)})
	if err != nil {
		return Session{}, err
	}
	tick := time.NewTicker(100 * time.Millisecond)
	defer tick.Stop()
	for {
		select {
		case r := <-ch:
			if r.err != nil {
				return Session{}, r.err
			}
			var out sessionResponse
			_ = json.Unmarshal(r.result, &out)
			s := out.session()
			s.ID = sessionID
			c.mu.Lock()
			s.Replayed = l.count
			c.mu.Unlock()
			return s, nil
		case <-tick.C:
			c.mu.Lock()
			quiet := l.count > 0 && time.Since(l.last) >= c.o.LoadQuiet
			count := l.count
			c.mu.Unlock()
			if quiet {
				return Session{ID: sessionID, Replayed: count}, nil
			}
		case <-ctx.Done():
			return Session{}, ctx.Err()
		}
	}
}

// SetModel chooses the session's model (session/set_model).
func (c *Client) SetModel(ctx context.Context, sessionID, modelID string) error {
	return c.Call(ctx, "session/set_model", map[string]any{"sessionId": sessionID, "modelId": modelID}, nil)
}

// SetConfigOption changes one of the session's config options (session/set_config_option) to the option value id, in
// the shape Grok 2.0.5 documents ({"value": <id>}), and checks the complete option list the agent answers with: the
// option must now have that value. An agent that drops the change (Grok drops an effort the model does not take) or
// answers otherwise fails it.
func (c *Client) SetConfigOption(ctx context.Context, sessionID, configID, value string) error {
	var res struct {
		ConfigOptions []struct {
			ID           string          `json:"id"`
			CurrentValue json.RawMessage `json:"currentValue"`
		} `json:"configOptions"`
	}
	params := map[string]any{"sessionId": sessionID, "configId": configID, "value": map[string]any{"value": value}}
	if err := c.Call(ctx, "session/set_config_option", params, &res); err != nil {
		return err
	}
	for _, o := range res.ConfigOptions {
		if o.ID != configID {
			continue
		}
		var plain string
		var typed struct {
			Value string `json:"value"`
		}
		if json.Unmarshal(o.CurrentValue, &plain) == nil && plain == value || json.Unmarshal(o.CurrentValue, &typed) == nil && typed.Value == value {
			return nil
		}
		return fmt.Errorf("acp: the agent kept %s at %s instead of %s", configID, o.CurrentValue, value)
	}
	return fmt.Errorf("acp: the agent's options after the change do not list %s", configID)
}

// turn is a prompt in progress, and with Background the time after it while the agent goes on with work it reports
// on by itself.
type turn struct {
	sessionID string
	sink      runturn.Sink
	done      chan struct{}
	// changed is nudged when a message of the agent's own reply comes.
	changed chan struct{}

	mu        sync.Mutex
	text      strings.Builder
	tools     map[string]openTool
	seq       int
	cancelled bool
	finished  bool
	result    runturn.Result
	// usageSeen: in a reply of the agent's own (ownReply), its last message was usage_update. toolSince: a tool call came
	// since the last text, so the next text is a new paragraph.
	usageSeen, toolSince bool
	// self is the id of the prompt the agent runs by itself that this turn is (ownReply for a reply with no prompt);
	// end is told how it ended.
	self string
	end  func(runturn.Result)
	// hidden leaves Options.Hidden out of the reply's text.
	hidden hiddenText
	// calls times the model calls of the prompt (nil: none kept); a call is reported once it ended (usage_update), as
	// an agent may make calls it never reports one by one.
	calls *runturn.Calls
	// stopReason is the stop reason the prompt's result gave (empty when it gave none, or ended otherwise).
	stopReason string
}

// ownReply marks a turn that is a reply the agent gives by itself with no prompt of its own (Antigravity's after a
// background command ended).
const ownReply = "own reply"

// openTool is a tool call that has started and not ended; holds: it goes on in the background when the prompt ends
// (see Background.Holds); command is its command line.
type openTool struct {
	id, name, command string
	kind              string // the ACP tool kind (read, edit, execute, search, …)
	seq               int
	holds             bool
	targeted          bool // its target (file or search) was reported
}

// Prompt sends one message (session/prompt) and waits for its stop reason, streaming text and tool calls to sink; the
// usage its result reports goes to the observer (see SetObserver). With Background, the commands still running when it
// ends go on in the background (see Background); other tools still open are closed without a result. It returns ErrExited when
// the process has already exited; when the process exits during the turn the result is failed with runtime_exited. When
// ctx ends it stops waiting.
func (c *Client) Prompt(ctx context.Context, sessionID, text string, sink runturn.Sink, images ...messageimage.Content) (runturn.Result, error) {
	r, _, err := c.prompt(ctx, sessionID, text, sink, images...)
	return r, err
}

// PromptStop is Prompt that also gives the stop reason the prompt's result named (end_turn, max_tokens,
// max_turn_requests, refusal, cancelled; empty when the prompt ended otherwise or the agent named none): a prompt that
// stopped at a limit, or named no reason, still completes, which a command that must finish (a compaction) tells apart
// by it.
func (c *Client) PromptStop(ctx context.Context, sessionID, text string, sink runturn.Sink) (runturn.Result, string, error) {
	return c.prompt(ctx, sessionID, text, sink)
}

func (c *Client) prompt(ctx context.Context, sessionID, text string, sink runturn.Sink, images ...messageimage.Content) (runturn.Result, string, error) {
	blocks := []any{map[string]any{"type": "text", "text": text}}
	for _, img := range images {
		blocks = append(blocks, map[string]any{"type": "image", "data": img.Data, "mimeType": img.MimeType})
	}
	sent := c.o.Clock.At(nil)
	t := &turn{sessionID: sessionID, sink: sink, done: make(chan struct{}), changed: make(chan struct{}, 1), tools: map[string]openTool{},
		calls: runturn.NewQuietCalls(sink, &sent)}
	c.mu.Lock()
	if c.closed {
		c.mu.Unlock()
		return runturn.Result{}, "", ErrExited
	}
	c.session = sessionID
	if c.turn != nil && c.turn.self != "" {
		// The agent runs a prompt of its own: this one only starts after it. Wait for it to end, so its output is not
		// taken for the reply to this one.
		self := c.turn
		c.mu.Unlock()
		select {
		case <-self.done:
		case <-ctx.Done():
			return runturn.Result{}, "", ctx.Err()
		}
		return c.prompt(ctx, sessionID, text, sink, images...)
	}
	if c.turn != nil {
		c.mu.Unlock()
		return runturn.Result{}, "", errors.New("acp: a prompt is already in progress")
	}
	c.turn = t
	c.mu.Unlock()
	defer func() {
		c.mu.Lock()
		if c.turn == t {
			c.turn = nil
			c.endPermissionsLocked(executor.CancelReplyEnded)
		}
		c.mu.Unlock()
	}()
	ch, err := c.request("session/prompt", map[string]any{"sessionId": sessionID, "prompt": blocks})
	if err != nil {
		return runturn.Result{}, "", err
	}
	for {
		select {
		case r := <-ch:
			ch = nil
			switch {
			case errors.Is(r.err, ErrExited):
				continue // the prompt ends with the process (t.exited)
			case r.err != nil:
				code := executor.ErrRuntimeError
				if IsAuthRequired(r.err) {
					code = executor.ErrRuntimeLoginRequired
				}
				t.finish(runturn.OutcomeFailed, code, rpcMessage(r.err))
			default:
				var out struct {
					StopReason string `json:"stopReason"`
				}
				_ = json.Unmarshal(r.result, &out)
				t.mu.Lock()
				t.stopReason = out.StopReason
				t.mu.Unlock()
				c.observe(r.result)
				c.promptCalls(t, r.result, r.at)
				c.stopped(t, out.StopReason)
			}
		case <-t.done:
			t.mu.Lock()
			defer t.mu.Unlock()
			return t.result, t.stopReason, nil
		case <-ctx.Done():
			return runturn.Result{}, "", ctx.Err()
		}
	}
}

// promptCalls gives a prompt that made a single model call its counts: the prompt's usage is that call's when one
// usage_update ended a call in it (Antigravity), or when the agent says it made one call and sent no usage_update
// (Grok's modelCalls), which ends the call at the answer (read at at). With more calls the prompt's counts are not split
// among them.
func (c *Client) promptCalls(t *turn, result json.RawMessage, at time.Time) {
	if c.o.CallCounts == nil {
		return
	}
	u, ok := parseUsage(result)
	if !ok {
		return
	}
	switch ended, open := t.calls.Ended(); {
	case ended == 1 && !open:
		t.calls.Amend(c.o.CallCounts(u))
	case ended == 0 && u.Calls != nil && *u.Calls == 1:
		t.calls.End(at, c.o.CallCounts(u))
	}
}

// Cancel asks the agent to stop the prompt in progress (session/cancel); the prompt then ends as cancelled. A reply the
// agent gives by itself ends as cancelled at once (no answer to the prompt comes for it).
func (c *Client) Cancel() error {
	c.mu.Lock()
	t, closed := c.turn, c.closed
	c.mu.Unlock()
	if closed {
		return ErrExited
	}
	if t == nil {
		return nil
	}
	t.mu.Lock()
	t.cancelled = true
	t.mu.Unlock()
	// A request still waiting is answered cancelled, as the protocol asks of a client that cancels.
	c.endPermissions(executor.CancelReplyStopped)
	err := c.notify("session/cancel", map[string]any{"sessionId": t.sessionID})
	c.backgroundCancelled(t.sessionID) // the cancel ends the session's background commands too
	if t.self != "" {
		c.mu.Lock()
		if c.turn == t {
			c.turn = nil
		}
		c.mu.Unlock()
		t.finish(runturn.OutcomeAborted, "", "")
	}
	return err
}

// InPrompt reports whether a turn is in progress: a prompt of the client's, or a reply the agent gives by itself.
func (c *Client) InPrompt() bool {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.turn != nil
}

// Answered reports whether the agent has begun to answer a prompt of the session (sent text, thoughts, a tool call or
// a plan for it), during the prompt or after it.
func (c *Client) Answered(sessionID string) bool {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.answered[sessionID]
}

// sessionUpdate is what the client uses of one session/update notification.
type sessionUpdate struct {
	SessionID, Kind, ToolCallID, Title, ToolKind, Status string
	// Text is the text of a message or thought chunk (its content is one ContentBlock; a tool call's is a list of
	// ToolCallContent, which the client does not use).
	Text                string
	RawInput, RawOutput json.RawMessage
	// Locations are the paths of the files a tool call works on.
	Locations []string
	// Commands are the commands an available_commands_update advertises.
	Commands []Command
	// Used and Size are a usage_update's tokens in the context and the context window; nil when not given.
	Used, Size *int64
}

// Command is a command an agent advertises (available_commands_update, or Grok's initialize _meta.availableCommands):
// its name without "/", its description and the hint for its input (empty when it takes none).
type Command struct {
	Name, Description, Hint string
}

// ParseCommands reads a list of AvailableCommand; entries without a name are left out.
func ParseCommands(raw json.RawMessage) []Command {
	var list []struct {
		Name        string `json:"name"`
		Description string `json:"description"`
		Input       *struct {
			Hint string `json:"hint"`
		} `json:"input"`
	}
	if json.Unmarshal(raw, &list) != nil {
		return nil
	}
	out := []Command{}
	for _, c := range list {
		if c.Name == "" {
			continue
		}
		cmd := Command{Name: c.Name, Description: c.Description}
		if c.Input != nil {
			cmd.Hint = c.Input.Hint
		}
		out = append(out, cmd)
	}
	return out
}

// SetCommands sets who hears the commands the agent advertises, each time it does (also while a session loads).
func (c *Client) SetCommands(fn func(sessionID string, commands []Command)) {
	c.mu.Lock()
	c.commands = fn
	c.mu.Unlock()
}

// parseUpdate reads a session/update notification field by field: a field of an unexpected type or shape (a tool
// call's content list, a title that is not a string) is left empty and the others are still used, so the status of a
// tool's end is never lost to its output. It fails only when there is no update object at all.
func parseUpdate(params json.RawMessage) (sessionUpdate, bool) {
	var p struct {
		SessionID json.RawMessage            `json:"sessionId"`
		Update    map[string]json.RawMessage `json:"update"`
	}
	if json.Unmarshal(params, &p) != nil || p.Update == nil {
		return sessionUpdate{}, false
	}
	str := func(raw json.RawMessage) string {
		var s string
		_ = json.Unmarshal(raw, &s)
		return s
	}
	u := sessionUpdate{SessionID: str(p.SessionID), Kind: str(p.Update["sessionUpdate"]), ToolCallID: str(p.Update["toolCallId"]),
		Title: str(p.Update["title"]), ToolKind: str(p.Update["kind"]), Status: str(p.Update["status"]), RawInput: p.Update["rawInput"], RawOutput: p.Update["rawOutput"]}
	var locations []struct {
		Path string `json:"path"`
	}
	if json.Unmarshal(p.Update["locations"], &locations) == nil {
		for _, l := range locations {
			if l.Path != "" {
				u.Locations = append(u.Locations, l.Path)
			}
		}
	}
	switch u.Kind {
	case "available_commands_update":
		u.Commands = ParseCommands(p.Update["availableCommands"])
	case "usage_update":
		if v, ok := count(p.Update, "used"); ok {
			u.Used = &v
		}
		if v, ok := count(p.Update, "size"); ok && v > 0 {
			u.Size = &v
		}
	case "agent_message_chunk", "agent_thought_chunk", "user_message_chunk":
		var block map[string]json.RawMessage
		if json.Unmarshal(p.Update["content"], &block) == nil && str(block["type"]) == "text" {
			u.Text = str(block["text"])
		}
	}
	return u, true
}

// update handles a session/update notification, read at at.
func (c *Client) update(params json.RawMessage, at time.Time) {
	u, ok := parseUpdate(params)
	if !ok {
		return
	}
	if u.Kind == "available_commands_update" {
		c.mu.Lock()
		fn := c.commands
		c.mu.Unlock()
		if fn != nil && u.Commands != nil {
			fn(u.SessionID, u.Commands)
		}
		return
	}
	c.mu.Lock()
	l := c.loading
	if l != nil && l.sessionID == u.SessionID {
		switch u.Kind {
		case "user_message_chunk", "agent_message_chunk", "agent_thought_chunk", "tool_call", "tool_call_update", "plan":
			l.count++
			l.last = time.Now()
		}
		c.mu.Unlock()
		return
	}
	c.mu.Unlock()
	if u.Kind == "tool_call_update" && (u.Status == "completed" || u.Status == "failed") && c.backgroundEnded(u) {
		return
	}
	t := c.ownReply(u)
	if t == nil || t.sessionID != u.SessionID || t.sink == nil {
		return
	}
	switch u.Kind {
	case "agent_message_chunk", "agent_thought_chunk", "tool_call", "tool_call_update", "plan":
		c.mu.Lock()
		if c.answered == nil {
			c.answered = map[string]bool{}
		}
		c.answered[u.SessionID] = true
		c.mu.Unlock()
	}
	t.mu.Lock()
	if t.finished {
		t.mu.Unlock()
		return
	}
	if t.self == ownReply {
		t.usageSeen = u.Kind == "usage_update"
	}
	t.mu.Unlock()
	switch u.Kind {
	case "agent_message_chunk", "agent_thought_chunk":
		// The model's text or thought: its call's output (an empty chunk is none). A tool call is not counted: the agent
		// may announce it after the call's usage_update.
		if u.Text != "" {
			t.calls.Output(at)
		}
	case "tool_call_update":
		if u.Status == "completed" || u.Status == "failed" {
			t.calls.ToolEnded(at)
		}
	case "usage_update":
		// One usage_update follows each model call (Antigravity 1.5.14): it ends the call, with the context it gives.
		t.calls.End(at, runturn.CallCounts{Context: u.Used, Window: u.Size})
	}
	switch u.Kind {
	case "agent_message_chunk":
		if u.Text != "" {
			t.mu.Lock()
			text := t.hidden.feed(c.o.Hidden, u.Text)
			if text == "" {
				t.mu.Unlock()
				break
			}
			if t.toolSince && t.text.Len() > 0 && !strings.HasPrefix(text, "\n") {
				text = "\n\n" + text // the agent gives no break between text before and after a tool call
			}
			t.toolSince = false
			t.text.WriteString(text)
			t.mu.Unlock()
			t.sink.TextDelta(text)
		}
	case "tool_call":
		t.mu.Lock()
		t.toolSince = true
		t.mu.Unlock()
		name := u.ToolKind
		if name == "" || name == "other" {
			name = u.Title
		}
		bg := c.o.Background
		holds := bg != nil && bg.Holds != nil && bg.Holds(u.ToolKind, u.RawInput)
		var in struct {
			Command     any    `json:"command"`
			CommandLine string `json:"CommandLine"`
			ToolName    string `json:"tool_name"`
		}
		_ = json.Unmarshal(u.RawInput, &in)
		if name == "use_tool" && in.ToolName != "" {
			name = in.ToolName // Grok calls an MCP server's tool, <server>__<tool>, through its own use_tool (2.0.25)
		}
		command := commandText(in.Command)
		if command == "" {
			command = in.CommandLine
		}
		t.mu.Lock()
		_, seen := t.tools[u.ToolCallID]
		if !seen {
			t.seq++
			t.tools[u.ToolCallID] = openTool{id: u.ToolCallID, name: name, kind: u.ToolKind, seq: t.seq, holds: holds, command: command}
		}
		t.mu.Unlock()
		if !seen {
			t.sink.ToolStarted(u.ToolCallID, name)
			// Antigravity gives its command as CommandLine.
			if command != "" {
				if s, ok := t.sink.(interface {
					ToolCommand(id, name, command string)
				}); ok {
					s.ToolCommand(u.ToolCallID, name, command)
				}
			}
		}
		t.target(u)
		if u.Status == "completed" || u.Status == "failed" {
			t.toolEnded(u.ToolCallID, u.Status == "failed")
		}
	case "tool_call_update":
		t.target(u) // the locations may come only with an update
		if u.Status == "completed" || u.Status == "failed" {
			t.toolEnded(u.ToolCallID, u.Status == "failed")
		}
	}
	if t.self != "" {
		select {
		case t.changed <- struct{}{}:
		default:
		}
	}
}

func commandText(v any) string {
	switch c := v.(type) {
	case string:
		return c
	case []any:
		var parts []string
		for _, p := range c {
			if s, ok := p.(string); ok {
				parts = append(parts, s)
			}
		}
		return strings.Join(parts, " ")
	}
	return ""
}

// toolEnded reports the end of an open tool.
func (t *turn) toolEnded(id string, failed bool) {
	t.mu.Lock()
	tool, ok := t.tools[id]
	delete(t.tools, id)
	t.mu.Unlock()
	if ok {
		t.sink.ToolEnded(id, tool.name, failed)
	}
}

// stopped ends the prompt with the agent's stop reason: cancelled (or anything after a cancel) is a stop; refusal is
// a failure; the rest (end_turn, max_tokens, max_turn_requests) complete with the text so far. On a normal end, the
// tools that go on in the background (Background.Holds) are handed over: they stay open on this turn, and their ends
// come later (see backgroundEnded).
func (c *Client) stopped(t *turn, reason string) {
	t.mu.Lock()
	cancelled := t.cancelled
	t.mu.Unlock()
	switch {
	case reason == "cancelled", cancelled:
		t.finish(runturn.OutcomeAborted, "", "")
	case reason == "refusal":
		t.finish(runturn.OutcomeFailed, executor.ErrRuntimeError, "The agent refused to answer this message.")
	default:
		c.handOver(t)
		t.finish(runturn.OutcomeCompleted, "", "")
	}
}

// exited ends the prompt when the process exits: a stop when a cancel was asked for (the agent was killed after it),
// a failure otherwise.
func (t *turn) exited() {
	t.mu.Lock()
	cancelled := t.cancelled
	t.mu.Unlock()
	if cancelled {
		t.finish(runturn.OutcomeAborted, "", "")
		return
	}
	t.finish(runturn.OutcomeFailed, executor.ErrRuntimeExited, "The agent process exited.")
}

func (t *turn) finish(outcome runturn.Outcome, code, msg string) {
	t.mu.Lock()
	if t.finished {
		t.mu.Unlock()
		return
	}
	t.finished = true
	open := slices.SortedFunc(maps.Values(t.tools), func(a, b openTool) int { return a.seq - b.seq })
	t.tools = map[string]openTool{}
	rest := t.hidden.flush()
	t.text.WriteString(rest)
	t.mu.Unlock()
	if rest != "" && t.sink != nil {
		t.sink.TextDelta(rest)
	}
	if s, ok := t.sink.(interface{ ToolNoResult(id, name string) }); ok {
		for _, tool := range open {
			s.ToolNoResult(tool.id, tool.name)
		}
	}
	t.mu.Lock()
	text := t.text.String()
	if t.hidden.removed {
		text = strings.TrimRightFunc(text, unicode.IsSpace) // the blank lines before a hidden text at the end
	}
	t.result = runturn.Result{Outcome: outcome, Text: text, ErrorCode: code, ErrorMessage: msg}
	result := t.result
	close(t.done)
	t.mu.Unlock()
	if t.end != nil {
		t.end(result)
	}
}

func rpcMessage(err error) string {
	var e *RPCError
	if errors.As(err, &e) {
		return e.Message
	}
	return err.Error()
}

// target reports, once per open tool, what a file or search tool works on: the files of a read or edit (its locations,
// else the path in its input), the pattern or query of a search. Contents and other input never go out.
func (t *turn) target(u sessionUpdate) {
	t.mu.Lock()
	tool, ok := t.tools[u.ToolCallID]
	if !ok || tool.targeted {
		t.mu.Unlock()
		return
	}
	kind := tool.kind
	if u.ToolKind != "" {
		kind = u.ToolKind
	}
	var in map[string]any
	_ = json.Unmarshal(u.RawInput, &in)
	first := func(keys ...string) string {
		for _, k := range keys {
			if v := unquote(in[k]); v != "" {
				return v
			}
		}
		return ""
	}
	var paths []string
	query := ""
	switch kind {
	case "read", "edit":
		paths = u.Locations
		if len(paths) == 0 {
			// Antigravity names the file Path, AbsolutePath or TargetFile.
			if p := first("path", "file_path", "filePath", "Path", "AbsolutePath", "TargetFile"); p != "" {
				paths = []string{p}
			}
		}
	case "search":
		query = first("query", "pattern", "Query", "Pattern")
	}
	if len(paths) == 0 && query == "" {
		t.mu.Unlock()
		return
	}
	tool.targeted = true
	t.tools[u.ToolCallID] = tool
	t.mu.Unlock()
	if len(paths) > 0 {
		runturn.ToolFiles(t.sink, u.ToolCallID, tool.name, paths...)
	} else {
		runturn.ToolQuery(t.sink, u.ToolCallID, tool.name, query)
	}
}

// unquote gives a string input value; Antigravity may send one as a quoted JSON string.
func unquote(v any) string {
	s, _ := v.(string)
	s = strings.TrimSpace(s)
	if len(s) >= 2 && s[0] == '"' && s[len(s)-1] == '"' {
		var inner string
		if json.Unmarshal([]byte(s), &inner) == nil {
			return inner
		}
	}
	return s
}
