// Package browsertest is a fake Loop Now Chrome extension for tests: it connects to the server's extension endpoint
// like the real one and keeps a table of Agent tabs, answering the server's calls from it.
package browsertest

import (
	"encoding/base64"
	"encoding/json"
	"fmt"
	"net/http"
	"strings"
	"sync"
	"time"

	"loop-now/internal/server/browser/ws"
)

// Tab is an Agent tab in the fake browser.
type Tab struct {
	TabID    int    `json:"tabId"`
	URL      string `json:"url"`
	Title    string `json:"title"`
	Owner    string `json:"owner"`
	OpenedAt int64  `json:"openedAt"`
	// Handed: the person handed it over (one of their own tabs); giving it back keeps it open.
	Handed bool `json:"handed,omitempty"`
}

// HeldTabs is what Hold takes to hold the lists of tabs sent after calls.
const HeldTabs = "tabs"

// Call is a call the fake received.
type Call struct {
	Method string
	Params map[string]any
}

// Welcome is what the server answered the hello with.
type Welcome struct {
	Type           string `json:"type"`
	Error          string `json:"error"`
	BundledVersion string `json:"bundledVersion"`
	Close          []int  `json:"close"`
	Release        []int  `json:"release"`
}

// Extension is a connected fake extension.
type Extension struct {
	Welcome Welcome

	c          *ws.Conn
	mu         sync.Mutex
	tabs       map[int]*Tab
	released   []int // the tabs given back to the person (still open)
	next       int
	calls      []Call
	answers    map[int64]chan Answer
	asked      int64
	pongs      int
	hold       map[string]chan struct{}
	oldAnswers bool
	// busy: lists of tabs are put off (putOff: one was), see Busy.
	busy, putOff bool
	answered     map[string]int // answers sent, by method
	// holdResult are the methods whose calls act at once and hold only their answer.
	holdResult map[string]chan struct{}
	element    map[string]string // ref -> name, for describe
	// noWindow: Chrome has no window open, so tabs_create answers the no_window error (see NoWindow).
	noWindow bool
	done     chan struct{}
}

// NoWindow makes Chrome have no window open (or have one again): tabs_create then answers with the no_window error code,
// as the extension does.
func (e *Extension) NoWindow(none bool) {
	e.mu.Lock()
	e.noWindow = none
	e.mu.Unlock()
}

// Options of a fake connection.
type Options struct {
	Origin  string // default chrome-extension://fake
	Key     string
	Version string
	Tabs    []Tab // Agent tabs it already has (a reconnect)
	// Source is how it found the server (folder, pairing, nativeHost); empty says nothing, like an older extension.
	Source string
	// OldAnswers answers close_all as older extensions did: without the Agent tabs left (they come only in the list
	// sent after it).
	OldAnswers bool
}

// Connect connects to a server's extension endpoint (a ws:// address) and says hello. A refused hello is not an
// error: Welcome.Type is "refused" then.
func Connect(url string, o Options) (*Extension, error) {
	origin := o.Origin
	if origin == "" {
		origin = "chrome-extension://fake"
	}
	c, err := ws.Dial(url, http.Header{"Origin": {origin}}, 64<<20)
	if err != nil {
		return nil, err
	}
	e := &Extension{c: c, tabs: map[int]*Tab{}, next: 100, hold: map[string]chan struct{}{}, holdResult: map[string]chan struct{}{}, element: map[string]string{}, done: make(chan struct{}),
		answers: map[int64]chan Answer{}, oldAnswers: o.OldAnswers, answered: map[string]int{}}
	for _, t := range o.Tabs {
		cp := t
		e.tabs[t.TabID] = &cp
		if t.TabID >= e.next {
			e.next = t.TabID + 1
		}
	}
	version := o.Version
	if version == "" {
		version = "0.0.1"
	}
	hello := map[string]any{"type": "hello", "key": o.Key, "version": version, "chrome": "158.0.0.0", "tabs": e.list()}
	if o.Source != "" {
		hello["source"] = o.Source
	}
	if err := e.send(hello); err != nil {
		return nil, err
	}
	b, err := c.Read()
	if err != nil {
		return nil, err
	}
	if err := json.Unmarshal(b, &e.Welcome); err != nil {
		return nil, err
	}
	if e.Welcome.Type != "welcome" {
		c.Close()
		close(e.done)
		return e, nil
	}
	for _, id := range e.Welcome.Close {
		delete(e.tabs, id)
	}
	for _, id := range e.Welcome.Release {
		delete(e.tabs, id)
		e.released = append(e.released, id)
	}
	go e.loop()
	return e, nil
}

func (e *Extension) send(v any) error {
	b, err := json.Marshal(v)
	if err != nil {
		return err
	}
	return e.c.WriteText(b)
}

// Close disconnects.
func (e *Extension) Close() { e.c.Close() }

// Done is closed when the connection ends.
func (e *Extension) Done() <-chan struct{} { return e.done }

// Ping sends a ping; the server's pong is counted by Pongs.
func (e *Extension) Ping() error { return e.send(map[string]any{"type": "ping"}) }

// Pongs is how many pongs came back.
func (e *Extension) Pongs() int {
	e.mu.Lock()
	defer e.mu.Unlock()
	return e.pongs
}

// Tabs returns the Agent tabs, by id.
func (e *Extension) Tabs() map[int]Tab {
	e.mu.Lock()
	defer e.mu.Unlock()
	out := map[int]Tab{}
	for id, t := range e.tabs {
		out[id] = *t
	}
	return out
}

// Calls returns the calls received so far.
func (e *Extension) Calls() []Call {
	e.mu.Lock()
	defer e.mu.Unlock()
	return append([]Call(nil), e.calls...)
}

// Hold makes calls of a method wait, before they do anything, until the returned function is called. Hold(HeldTabs)
// holds the list of tabs a call sends after it changed them (the real extension sends it a moment later).
func (e *Extension) Hold(method string) func() {
	ch := make(chan struct{})
	e.mu.Lock()
	e.hold[method] = ch
	e.mu.Unlock()
	var once sync.Once
	return func() { once.Do(func() { close(ch) }) }
}

// HoldResult makes calls of a method do their work at once (by the time Calls lists them) and hold their answer until
// the returned function is called, as when Chrome is slow to confirm the last step.
func (e *Extension) HoldResult(method string) func() {
	ch := make(chan struct{})
	e.mu.Lock()
	e.holdResult[method] = ch
	e.mu.Unlock()
	var once sync.Once
	return func() { once.Do(func() { close(ch) }) }
}

// Busy makes the extension send no list of its tabs until the returned function is called, then the one it put off (if
// any), with the tabs it has then: an older extension sends its list a moment after its tabs last changed, so a page in
// one of its tabs that keeps changing (its title every few ms) puts the list off for as long as it changes.
func (e *Extension) Busy() func() {
	e.mu.Lock()
	e.busy = true
	e.mu.Unlock()
	var once sync.Once
	return func() {
		once.Do(func() {
			e.mu.Lock()
			defer e.mu.Unlock()
			e.busy = false
			if e.putOff {
				e.putOff = false
				_ = e.send(map[string]any{"type": "tabs", "tabs": e.list()})
			}
		})
	}
}

// Answered is how many calls of a method the extension has answered (sent the result of).
func (e *Extension) Answered(method string) int {
	e.mu.Lock()
	defer e.mu.Unlock()
	return e.answered[method]
}

// Name gives an element ref the name describe reports.
func (e *Extension) Name(ref, name string) {
	e.mu.Lock()
	e.element[ref] = name
	e.mu.Unlock()
}

// OpenByPage adds a tab the page of an Agent tab opened (a link to a new tab): it belongs to the opener's owner, and
// the server is told the tabs changed.
func (e *Extension) OpenByPage(opener int, url string) (int, error) {
	e.mu.Lock()
	o := e.tabs[opener]
	if o == nil {
		e.mu.Unlock()
		return 0, fmt.Errorf("no tab %d", opener)
	}
	id := e.next
	e.next++
	e.tabs[id] = &Tab{TabID: id, URL: url, Title: "Page " + url, Owner: o.Owner, OpenedAt: time.Now().UnixMilli()}
	e.mu.Unlock()
	return id, e.sendTabs()
}

// Answer is the server's answer to a request of the extension: its result, or its error.
type Answer struct {
	Result json.RawMessage
	Error  string
}

// Request sends a request as the popup makes the extension send one (agents, hand_over) and waits for the answer.
func (e *Extension) Request(method string, params any) (Answer, error) {
	e.mu.Lock()
	e.asked++
	id := e.asked
	ch := make(chan Answer, 1)
	e.answers[id] = ch
	e.mu.Unlock()
	if err := e.send(map[string]any{"type": "request", "id": id, "method": method, "params": params}); err != nil {
		return Answer{}, err
	}
	select {
	case a := <-ch:
		return a, nil
	case <-e.done:
		return Answer{}, fmt.Errorf("disconnected")
	case <-time.After(5 * time.Second):
		return Answer{}, fmt.Errorf("no answer to %s", method)
	}
}

// HandOver hands one of the person's tabs over to an Agent, as the popup does: on success the tab joins the table,
// owned by the instance the server names, and the server is told the tabs changed.
func (e *Extension) HandOver(tabID int, agentID, url, title string) (Answer, error) {
	a, err := e.Request("hand_over", map[string]any{"tabId": tabID, "agentId": agentID, "url": url, "title": title})
	if err != nil || a.Error != "" {
		return a, err
	}
	var r struct {
		Owner string `json:"owner"`
	}
	if err := json.Unmarshal(a.Result, &r); err != nil {
		return a, err
	}
	e.mu.Lock()
	e.tabs[tabID] = &Tab{TabID: tabID, URL: url, Title: title, Owner: r.Owner, OpenedAt: time.Now().UnixMilli(), Handed: true}
	e.mu.Unlock()
	return a, e.sendTabs()
}

// TakeBackByHand takes a handed tab back in the popup: it is no Agent's any more, and the server is told.
func (e *Extension) TakeBackByHand(id int) error {
	e.mu.Lock()
	delete(e.tabs, id)
	e.released = append(e.released, id)
	e.mu.Unlock()
	return e.sendTabs()
}

// Released returns the tabs given back to the person, in order.
func (e *Extension) Released() []int {
	e.mu.Lock()
	defer e.mu.Unlock()
	return append([]int(nil), e.released...)
}

// CloseByHand closes an Agent tab as the person would, and tells the server.
func (e *Extension) CloseByHand(id int) error {
	e.mu.Lock()
	delete(e.tabs, id)
	e.mu.Unlock()
	return e.sendTabs()
}

func (e *Extension) list() []Tab {
	out := []Tab{}
	for _, t := range e.tabs {
		out = append(out, *t)
	}
	return out
}

// ReportTabs tells the server the Agent tabs now, as the extension does after a change.
func (e *Extension) ReportTabs() error { return e.sendTabs() }

// sendTabs tells the server the Agent tabs. The table stays as listed until the list is sent, so lists go out in the
// order the table changed, as from the real extension (one thread lists and sends): a list made before a call's change
// never follows that call's result.
func (e *Extension) sendTabs() error {
	e.mu.Lock()
	defer e.mu.Unlock()
	if e.busy {
		e.putOff = true
		return nil
	}
	return e.send(map[string]any{"type": "tabs", "tabs": e.list()})
}

func (e *Extension) loop() {
	defer close(e.done)
	for {
		b, err := e.c.Read()
		if err != nil {
			return
		}
		var m struct {
			Type   string          `json:"type"`
			ID     int64           `json:"id"`
			Method string          `json:"method"`
			Params map[string]any  `json:"params"`
			Result json.RawMessage `json:"result"`
			Error  string          `json:"error"`
		}
		if json.Unmarshal(b, &m) != nil {
			continue
		}
		switch m.Type {
		case "response":
			e.mu.Lock()
			ch := e.answers[m.ID]
			delete(e.answers, m.ID)
			e.mu.Unlock()
			if ch != nil {
				ch <- Answer{Result: m.Result, Error: m.Error}
			}
		case "pong":
			e.mu.Lock()
			e.pongs++
			e.mu.Unlock()
		case "call":
			e.mu.Lock()
			hold, holdResult := e.hold[m.Method], e.holdResult[m.Method]
			e.mu.Unlock()
			var result any
			var errText string
			var changed, acted bool
			if holdResult != nil {
				// It acts at once; only its answer waits.
				result, errText, changed = e.answer(m.Method, m.Params)
				acted = true
			}
			e.mu.Lock()
			e.calls = append(e.calls, Call{Method: m.Method, Params: m.Params})
			e.mu.Unlock()
			go func() {
				if acted {
					<-holdResult
				} else {
					if hold != nil {
						<-hold
					}
					result, errText, changed = e.answer(m.Method, m.Params)
				}
				if m.Method == "close_all" && errText == "" && !e.oldAnswers {
					result = e.answerTabs()
				}
				msg := map[string]any{"type": "result", "id": m.ID}
				if errText == "no window" {
					msg["error"], msg["code"] = "Chrome has no window open.", "no_window"
				} else if errText != "" {
					msg["error"] = errText
				} else {
					msg["result"] = result
				}
				if e.send(msg) == nil {
					e.mu.Lock()
					e.answered[m.Method]++
					e.mu.Unlock()
				}
				if changed {
					e.mu.Lock()
					held := e.hold[HeldTabs]
					e.mu.Unlock()
					if held != nil {
						<-held
					}
					_ = e.sendTabs()
				}
			}()
		}
	}
}

// answerTabs is close_all's answer: the Agent tabs left, as the extension has them when it sends the answer (after its
// work, so a tab handed over meanwhile is on it).
func (e *Extension) answerTabs() map[string]any {
	e.mu.Lock()
	defer e.mu.Unlock()
	return map[string]any{"tabs": e.list()}
}

func num(v any) int {
	f, _ := v.(float64)
	return int(f)
}

func str(v any) string {
	s, _ := v.(string)
	return s
}

// answer does what the real extension does, on the table: it refuses a tab of another owner.
func (e *Extension) answer(method string, p map[string]any) (any, string, bool) {
	e.mu.Lock()
	defer e.mu.Unlock()
	owner := str(p["owner"])
	var t *Tab
	if id, ok := p["tabId"]; ok {
		t = e.tabs[num(id)]
		if t == nil || (owner != "" && t.Owner != owner) {
			return nil, fmt.Sprintf("Tab %d is not one of your tabs.", num(id)), false
		}
	}
	switch method {
	case "tabs_create":
		if e.noWindow {
			return nil, "no window", false
		}
		id := e.next
		e.next++
		nt := &Tab{TabID: id, URL: str(p["url"]), Title: "Page " + str(p["url"]), Owner: owner, OpenedAt: time.Now().UnixMilli()}
		e.tabs[id] = nt
		return map[string]any{"text": fmt.Sprintf("Opened tab %d: %s", id, nt.URL), "tab": *nt}, "", true
	case "navigate":
		t.URL, t.Title = str(p["url"]), "Page "+str(p["url"])
		return map[string]any{"text": "Went to " + t.URL, "tab": *t}, "", true
	case "describe":
		ref := str(p["ref"])
		name, ok := e.element[ref]
		if ref != "" && !ok {
			return nil, "There is no element " + ref + " on the page; read_page again.", false
		}
		return map[string]any{"url": t.URL, "title": t.Title, "element": map[string]string{"role": "button", "name": name}}, "", false
	case "read_page", "get_page_text", "find":
		return map[string]any{"text": method + " of " + t.URL}, "", false
	case "screenshot":
		return map[string]any{"text": "Screenshot of tab", "image": map[string]any{"data": base64.StdEncoding.EncodeToString([]byte("jpeg")), "mimeType": "image/jpeg", "width": 2, "height": 3}}, "", false
	case "click", "type", "press_key", "upload_file", "scroll", "wait":
		return map[string]any{"text": strings.ReplaceAll(method, "_", " ") + " done"}, "", false
	case "tabs_close":
		delete(e.tabs, t.TabID)
		return map[string]any{"text": "Closed", "tab": *t}, "", true
	case "close_tabs":
		ids, _ := p["tabIds"].([]any)
		for _, id := range ids {
			delete(e.tabs, num(id))
		}
		return map[string]any{}, "", true
	case "release_tabs":
		ids, _ := p["tabIds"].([]any)
		for _, id := range ids {
			if e.tabs[num(id)] != nil {
				delete(e.tabs, num(id))
				e.released = append(e.released, num(id))
			}
		}
		return map[string]any{}, "", true
	case "close_all":
		// Tabs the Agents opened close; tabs the person handed over go back to them. The answer says which are left
		// (see answerTabs).
		for id, t := range e.tabs {
			if t.Handed {
				e.released = append(e.released, id)
			}
		}
		e.tabs = map[int]*Tab{}
		return map[string]any{}, "", true
	}
	return nil, "unknown method " + method, false
}
