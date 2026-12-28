package agentactivity

import (
	"strings"
	"sync"

	"github.com/google/uuid"

	"loop-now/internal/server/toolcommand"
)

// The run record events that tell what a tool works on.
const (
	EventCommand = "tool.command"
	EventTarget  = "tool.target"
)

const toolStarted = "started"

// Work remembers which tools are in use in the replies being worked on now, so a list can say it without reading run
// records. It is kept in memory only: after a server restart no reply is being worked on. The zero value is ready.
type Work struct {
	mu sync.Mutex
	// turns are the runs and task turns between Begin and End; what is told of any other is dropped.
	turns map[uuid.UUID]*turnWork
}

type turnWork struct {
	calls   map[string]*toolCall
	started int // how many calls have started, for their order
}

// toolCall is a tool call that has not ended.
type toolCall struct {
	name, command, target string
	// path: target is one file.
	path bool
	// order is its place among the calls that started, from 1; 0 for one that was told about but has not started.
	order int
	ended bool
}

// Begin says that a run or task turn is being worked on.
func (w *Work) Begin(turn uuid.UUID) {
	w.mu.Lock()
	defer w.mu.Unlock()
	if w.turns == nil {
		w.turns = map[uuid.UUID]*turnWork{}
	}
	if w.turns[turn] == nil {
		w.turns[turn] = &turnWork{calls: map[string]*toolCall{}}
	}
}

// End says that a run or task turn has ended.
func (w *Work) End(turn uuid.UUID) {
	w.mu.Lock()
	defer w.mu.Unlock()
	delete(w.turns, turn)
}

// Tool follows a tool call of the turn: state started, or how it ended.
func (w *Work) Tool(turn uuid.UUID, callID, name, state string) {
	w.mu.Lock()
	defer w.mu.Unlock()
	t := w.turns[turn]
	if t == nil {
		return
	}
	c := t.call(callID)
	if state != toolStarted {
		// Kept without its words, so what is told of it later starts nothing.
		*c = toolCall{ended: true}
		return
	}
	if c.order == 0 && !c.ended {
		t.started++
		c.name, c.order = name, t.started
	}
}

// Detail follows a run record event of the turn that says what a tool call works on; it may come before or after the
// call starts. Any other event is ignored.
func (w *Work) Detail(turn uuid.UUID, event string, data map[string]any) {
	if event != EventCommand && event != EventTarget {
		return
	}
	str := func(key string) string { s, _ := data[key].(string); return s }
	w.mu.Lock()
	defer w.mu.Unlock()
	t := w.turns[turn]
	if t == nil {
		return
	}
	c := t.call(str("toolCallId"))
	if c.ended {
		return
	}
	if event == EventCommand {
		c.command = PlainLine(toolcommand.Display(str("command")))
	} else if str("kind") == "query" {
		c.target = toolcommand.Query(str("target"))
	} else {
		c.target = toolcommand.Files("", []string{str("target")})
		c.path = !strings.Contains(c.target, ", ")
	}
}

func (t *turnWork) call(id string) *toolCall {
	c := t.calls[id]
	if c == nil {
		c = &toolCall{}
		t.calls[id] = c
	}
	return c
}

// Now is the tool in use in the turn, the one that started last: its command, or its name and what it works on. Both
// are empty while none is.
func (w *Work) Now(turn uuid.UUID) (kind, text string) {
	w.mu.Lock()
	defer w.mu.Unlock()
	t := w.turns[turn]
	if t == nil {
		return "", ""
	}
	var last *toolCall
	for _, c := range t.calls {
		if !c.ended && c.order > 0 && (last == nil || c.order > last.order) {
			last = c
		}
	}
	if last == nil {
		return "", ""
	}
	if last.command != "" {
		return KindCommand, last.command
	}
	text = PlainLine(last.name)
	if last.target != "" {
		// Of one long path the end, the file's name, says the most.
		target, room := []rune(last.target), MaxChars-len([]rune(text))-1
		if len(target) > room && room > 1 && last.path {
			return KindTool, text + " …" + string(target[len(target)-room+1:])
		}
		text = PlainLine(text + " " + last.target)
	}
	if text == "" {
		return "", ""
	}
	return KindTool, text
}
