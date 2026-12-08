package pirpc

import (
	"bytes"
	"encoding/json"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"loop-now/internal/server/executor"
	"loop-now/internal/server/executor/local/runturn"
)

// responseFrame is a Pi command response.
type responseFrame struct {
	ID      string          `json:"id"`
	Command string          `json:"command"`
	Success bool            `json:"success"`
	Data    json.RawMessage `json:"data"`
	Error   string          `json:"error"`
}

// wireMessage is a subset of the message field in events.
type wireMessage struct {
	Role         string          `json:"role"`
	Content      json.RawMessage `json:"content"`
	StopReason   string          `json:"stopReason"`
	ErrorMessage string          `json:"errorMessage"`
}

// handleLine parses one line and dispatches it; unparseable lines are counted and skipped, unknown types are ignored.
func (c *Client) handleLine(line []byte) {
	line = bytes.TrimSuffix(line, []byte{'\n'})
	line = bytes.TrimSuffix(line, []byte{'\r'})
	if len(bytes.TrimSpace(line)) == 0 {
		return
	}
	var head struct {
		Type string `json:"type"`
	}
	if err := json.Unmarshal(line, &head); err != nil {
		c.malformed.Add(1)
		return
	}
	if head.Type == "message_end" {
		c.observeMessageEnd(line)
	}
	c.observeLine(head.Type, line)
	c.observeCall(head.Type, line, c.clock.At(line))
	switch head.Type {
	case "extension_ui_request":
		c.extensionUI(line)
	case "response":
		var r responseFrame
		if err := json.Unmarshal(line, &r); err != nil {
			c.malformed.Add(1)
			return
		}
		c.routeResponse(&r)
	case "message_start", "message_end":
		var ev struct {
			Message *wireMessage `json:"message"`
		}
		if err := json.Unmarshal(line, &ev); err != nil {
			c.malformed.Add(1)
			return
		}
		if ev.Message == nil || ev.Message.Role != "assistant" {
			return
		}
		if t := c.activeTurn(); t != nil {
			if head.Type == "message_start" {
				t.assistantStarted()
			} else {
				t.assistantEnded(ev.Message)
			}
		}
	case "message_update":
		var ev struct {
			AssistantMessageEvent struct {
				Type  string `json:"type"`
				Delta string `json:"delta"`
			} `json:"assistantMessageEvent"`
		}
		if err := json.Unmarshal(line, &ev); err != nil {
			c.malformed.Add(1)
			return
		}
		if ev.AssistantMessageEvent.Type != "text_delta" {
			return
		}
		if t := c.activeTurn(); t != nil {
			t.textDelta(ev.AssistantMessageEvent.Delta)
		}
	case "tool_execution_start", "tool_execution_end":
		var ev struct {
			ToolCallID string          `json:"toolCallId"`
			ToolName   string          `json:"toolName"`
			IsError    bool            `json:"isError"`
			Args       json.RawMessage `json:"args"`
		}
		if err := json.Unmarshal(line, &ev); err != nil {
			c.malformed.Add(1)
			return
		}
		if t := c.activeTurn(); t != nil {
			t.tool(head.Type == "tool_execution_end", ev.ToolCallID, ev.ToolName, ev.IsError, ev.Args)
		}
	case "agent_settled":
		var ev struct {
			Aborted bool `json:"aborted"`
		}
		if err := json.Unmarshal(line, &ev); err != nil {
			c.malformed.Add(1)
			return
		}
		t := c.activeTurn()
		// The agent loop has ended, so no tool call waits on the gate any more.
		if ev.Aborted || (t != nil && t.abortRequested.Load()) {
			c.cancelAsking(executor.CancelReplyStopped)
		} else {
			c.cancelAsking(executor.CancelReplyEnded)
		}
		if t != nil {
			t.settled(ev.Aborted)
		}
	}
}

// observeCall times the model calls of the active turn: turn_start begins one (Pi calls the model at the start of each
// of its turns); the assistant message's first output is the first event that carries some: text, thinking or tool
// input, or a tool call's name (blocks start empty); its message_end ends it with its usage, a count Pi leaves out staying
// unknown; a tool's end moves the next call's start no earlier. now is when the line was read.
func (c *Client) observeCall(typ string, line []byte, now time.Time) {
	switch typ {
	case "turn_start", "message_start", "message_update", "message_end", "tool_execution_end":
	default:
		return
	}
	t := c.activeTurn()
	if t == nil || !t.active() {
		return
	}
	switch typ {
	case "turn_start":
		t.calls.Since(now)
	case "tool_execution_end":
		t.calls.ToolEnded(now)
	case "message_start", "message_update", "message_end":
		var ev struct {
			Message *struct {
				Role  string `json:"role"`
				Usage *struct {
					Input      *int64 `json:"input"`
					Output     *int64 `json:"output"`
					CacheRead  *int64 `json:"cacheRead"`
					CacheWrite *int64 `json:"cacheWrite"`
				} `json:"usage"`
			} `json:"message"`
			AssistantMessageEvent struct {
				Type         string `json:"type"`
				Delta        string `json:"delta"`
				ContentIndex int    `json:"contentIndex"`
				ToolName     string `json:"toolName"`
				Partial      *struct {
					Content []struct {
						Name string `json:"name"`
					} `json:"content"`
				} `json:"partial"`
			} `json:"assistantMessageEvent"`
		}
		if json.Unmarshal(line, &ev) != nil || ev.Message != nil && ev.Message.Role != "assistant" {
			return
		}
		switch typ {
		case "message_start":
			t.calls.Open()
		case "message_update":
			switch e := ev.AssistantMessageEvent; e.Type {
			case "toolcall_start":
				// The tool call's name is output; a start without one is not yet.
				named := e.ToolName != ""
				if p := e.Partial; p != nil && e.ContentIndex >= 0 && e.ContentIndex < len(p.Content) {
					named = named || p.Content[e.ContentIndex].Name != ""
				}
				if named {
					t.calls.Output(now)
				}
			case "text_delta", "thinking_delta", "toolcall_delta":
				if e.Delta != "" {
					t.calls.Output(now)
				}
			}
		case "message_end":
			if ev.Message == nil {
				return
			}
			var n runturn.CallCounts
			if u := ev.Message.Usage; u != nil {
				count := func(p *int64) *int64 {
					if p == nil {
						return nil
					}
					v := nonNeg(*p)
					return &v
				}
				n = runturn.CallCounts{Input: count(u.Input), CacheRead: count(u.CacheRead), CacheWrite: count(u.CacheWrite), Output: count(u.Output)}
			}
			t.calls.End(now, n)
		}
	}
}

func (c *Client) routeResponse(r *responseFrame) {
	if r.ID == "" {
		return // e.g. a parse error response, which cannot be matched to a command
	}
	c.mu.Lock()
	ch := c.pending[r.ID]
	delete(c.pending, r.ID)
	t := c.turn
	c.mu.Unlock()
	// Mark the turn as accepted inside the reader goroutine first, so the events after it are handled as part of this
	// turn.
	if t != nil && t.promptID == r.ID {
		t.responseReceived(r.Success)
	}
	if ch != nil {
		ch <- r
	}
}

// endedMessage is an assistant message that has ended.
type endedMessage struct {
	text         string
	stopReason   string
	errorMessage string
	superseded   bool // replaced by a later message from an automatic retry after an error
}

// turn is the state of one prompt turn; all event handling happens on the reader goroutine.
type turn struct {
	promptID  string
	sink      TurnSink
	responded chan struct{}   // closed when the prompt response arrives or the turn ends
	result    chan TurnResult // capacity 1

	mu            sync.Mutex
	detached      bool
	accepted      bool
	finished      bool
	respondedShut bool
	ended         []endedMessage
	partial       strings.Builder // delta text of the assistant message that has not ended yet
	// spoke: text has gone to the sink in this turn, so the text of a later assistant message starts after a blank
	// line there, as text() joins them.
	spoke bool
	// abortRequested: the platform sent abort (Abort) during this turn. Manual compaction uses it to tell a platform
	// cancel from an extension cancel.
	abortRequested atomic.Bool
	// calls times the model calls of the turn: each of Pi's turns (turn_start) is one call and its tool runs.
	calls *runturn.Calls
}

// newTurn is the turn of a prompt sent at sent.
func newTurn(promptID string, sink TurnSink, sent time.Time) *turn {
	return &turn{
		promptID:  promptID,
		sink:      sink,
		responded: make(chan struct{}),
		result:    make(chan TurnResult, 1),
		calls:     runturn.NewCalls(sink, &sent),
	}
}

func (t *turn) inactive() bool { return t.detached || t.finished }

// active reports whether the turn is still in progress (used to decide whether usage belongs to this turn).
func (t *turn) active() bool {
	t.mu.Lock()
	defer t.mu.Unlock()
	return !t.inactive()
}

func (t *turn) closeResponded() {
	if !t.respondedShut {
		t.respondedShut = true
		close(t.responded)
	}
}

func (t *turn) detach() {
	t.mu.Lock()
	t.detached = true
	t.closeResponded()
	t.mu.Unlock()
}

func (t *turn) responseReceived(success bool) {
	t.mu.Lock()
	defer t.mu.Unlock()
	if success {
		t.accepted = true
	}
	t.closeResponded()
}

// supersedeErrors marks earlier assistant messages that ended with an error as superseded by a retry.
func (t *turn) supersedeErrors() {
	for i := range t.ended {
		if t.ended[i].stopReason == "error" {
			t.ended[i].superseded = true
		}
	}
}

func (t *turn) assistantStarted() {
	t.mu.Lock()
	defer t.mu.Unlock()
	if t.inactive() {
		return
	}
	t.supersedeErrors()
	t.partial.Reset()
}

func (t *turn) assistantEnded(m *wireMessage) {
	t.mu.Lock()
	defer t.mu.Unlock()
	if t.inactive() {
		return
	}
	t.supersedeErrors()
	t.partial.Reset()
	t.ended = append(t.ended, endedMessage{
		text:         contentText(m.Content),
		stopReason:   m.StopReason,
		errorMessage: m.ErrorMessage,
	})
}

func (t *turn) textDelta(delta string) {
	t.mu.Lock()
	defer t.mu.Unlock()
	if t.inactive() || delta == "" {
		return
	}
	out := delta
	if t.partial.Len() == 0 && t.spoke {
		out = "\n\n" + delta
	}
	t.partial.WriteString(delta)
	t.spoke = true
	t.sink.TextDelta(out)
}

func (t *turn) tool(end bool, id, name string, isError bool, args json.RawMessage) {
	t.mu.Lock()
	defer t.mu.Unlock()
	if t.inactive() {
		return
	}
	if end {
		t.sink.ToolEnded(id, name, isError)
	} else {
		// Only bash.command, the path of a file tool and the pattern of a search
		// tool are observed; other tool arguments and results never enter the
		// public run-record path. Old sinks remain compatible.
		toolTarget(t.sink, id, name, args)
		if name == "bash" {
			if s, ok := t.sink.(interface{ ToolCommand(string, string, string) }); ok {
				var input struct {
					Command string `json:"command"`
				}
				if json.Unmarshal(args, &input) == nil && input.Command != "" {
					s.ToolCommand(id, name, input.Command)
				}
			}
		}
		t.sink.ToolStarted(id, name)
	}
}

func (t *turn) settled(aborted bool) {
	t.mu.Lock()
	defer t.mu.Unlock()
	if t.inactive() {
		return
	}
	if !t.accepted {
		// An agent_settled before the prompt response belongs to the previous run: discard the accumulated state.
		t.ended = nil
		t.partial.Reset()
		return
	}
	var res TurnResult
	switch {
	case aborted:
		res = TurnResult{Outcome: OutcomeAborted, Text: t.text(true)}
	case len(t.ended) > 0 && t.ended[len(t.ended)-1].stopReason == "error":
		msg := t.ended[len(t.ended)-1].errorMessage
		if msg == "" {
			msg = "Pi reported that this turn ended with an error."
		}
		res = TurnResult{Outcome: OutcomeFailed, Text: t.text(false), ErrorCode: ErrorCodePi, ErrorMessage: msg}
	default:
		res = TurnResult{Outcome: OutcomeCompleted, Text: t.text(false)}
	}
	t.finish(res)
}

// exited is called when stdout ends: the turn fails with pi_exited, keeping the text produced so far.
func (t *turn) exited() {
	t.mu.Lock()
	defer t.mu.Unlock()
	if t.inactive() {
		return
	}
	t.finish(TurnResult{
		Outcome:      OutcomeFailed,
		Text:         t.text(true),
		ErrorCode:    ErrorCodePiExited,
		ErrorMessage: "The Pi process exited unexpectedly.",
	})
}

func (t *turn) finish(res TurnResult) {
	t.finished = true
	t.result <- res
	t.closeResponded()
}

// text joins this turn's reply text by the rules: error messages superseded by a retry are skipped; with withPartial
// the delta of the unfinished message is appended.
func (t *turn) text(withPartial bool) string {
	var parts []string
	for _, m := range t.ended {
		if m.superseded {
			continue
		}
		if s := trimBlank(m.text); s != "" {
			parts = append(parts, s)
		}
	}
	if withPartial {
		if s := trimBlank(t.partial.String()); s != "" {
			parts = append(parts, s)
		}
	}
	return strings.Join(parts, "\n\n")
}

// trimBlank removes the blank lines a message's text starts with and the white space it ends with; the indentation of
// its first line stays, as it streamed (four spaces start a Markdown code block).
func trimBlank(s string) string {
	s = strings.TrimRight(s, " \t\r\n")
	for {
		line, rest, found := strings.Cut(s, "\n")
		if !found || strings.TrimSpace(line) != "" {
			return s
		}
		s = rest
	}
}

// contentText joins the text blocks of a message's content; content may also be a string.
func contentText(raw json.RawMessage) string {
	if len(raw) == 0 {
		return ""
	}
	var parts []struct {
		Type string `json:"type"`
		Text string `json:"text"`
	}
	if err := json.Unmarshal(raw, &parts); err != nil {
		var s string
		if json.Unmarshal(raw, &s) == nil {
			return s
		}
		return ""
	}
	var b strings.Builder
	for _, p := range parts {
		if p.Type == "text" {
			b.WriteString(p.Text)
		}
	}
	return b.String()
}

// toolTarget reports what a file or search tool of Pi works on: the path of read, edit and write, the pattern of grep
// and find.
func toolTarget(sink any, id, name string, args json.RawMessage) {
	var in struct {
		Path    string `json:"path"`
		Pattern string `json:"pattern"`
	}
	if json.Unmarshal(args, &in) != nil {
		return
	}
	switch name {
	case "read", "edit", "write":
		runturn.ToolFiles(sink, id, name, in.Path)
	case "grep", "find":
		runturn.ToolQuery(sink, id, name, in.Pattern)
	}
}
