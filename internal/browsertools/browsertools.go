// Package browsertools defines Loop Now's browser tools: their names, what the model is told about them, their input
// schemas, which of them act (and so may be asked about), and how their input is read. loopctl's MCP server lists them
// and the server checks and runs them, so both always agree.
package browsertools

import (
	"bytes"
	"encoding/json"
	"fmt"
	"math"
	"net/url"
	"path/filepath"
	"strings"
)

// ServerName is the MCP server's name in the CLIs' configuration; Claude Code calls its tools mcp__<name>__<tool>.
const ServerName = "loop-now-browser"

// Tool names.
const (
	TabsList    = "tabs_list"
	TabsCreate  = "tabs_create"
	Navigate    = "navigate"
	ReadPage    = "read_page"
	GetPageText = "get_page_text"
	Find        = "find"
	Screenshot  = "screenshot"
	Click       = "click"
	Type        = "type"
	PressKey    = "press_key"
	UploadFile  = "upload_file"
	Scroll      = "scroll"
	TabsClose   = "tabs_close"
	Wait        = "wait"
)

// Tool is one browser tool.
type Tool struct {
	Name        string
	Description string
	InputSchema json.RawMessage
	// Acts: it opens, changes or closes something, so Loop Now asks the person first in every permission mode but
	// full, unless they allowed the Agent on the site. Reading tools never ask.
	Acts bool
	// NeedsTab: tabId is required.
	NeedsTab bool
}

const tabProp = `"tabId": {"type": "integer", "minimum": 0, "description": "One of your tab ids (tabs_list)"}`

func schema(props string, required ...string) json.RawMessage {
	req, _ := json.Marshal(required)
	if required == nil {
		req = []byte("[]")
	}
	s := `{"type": "object", "properties": {` + props + `}, "required": ` + string(req) + `, "additionalProperties": false}`
	var buf bytes.Buffer
	if err := json.Compact(&buf, []byte(s)); err != nil {
		panic("browsertools: bad schema: " + err.Error())
	}
	return buf.Bytes()
}

var tools = []Tool{
	{Name: TabsList, Description: "List your tabs in the person's Chrome: the tabs you opened, which sit in the shared \"Loop Now\" tab group, with their tab ids, titles and addresses. You cannot see or use any other tab.",
		InputSchema: schema(``)},
	{Name: TabsCreate, Acts: true, Description: "Open a web page (http or https) in a new tab of the person's Chrome, in the \"Loop Now\" tab group. The person is signed in to their sites there, so you act as them. Returns the new tab's id. The person may be asked to allow it first.",
		InputSchema: schema(`"url": {"type": "string", "minLength": 1, "description": "The address to open, http or https"}`, "url")},
	{Name: Navigate, Acts: true, NeedsTab: true, Description: "Go to another address in one of your tabs, or \"back\" or \"forward\" in its history. Going to another site may be asked about first.",
		InputSchema: schema(tabProp+`, "url": {"type": "string", "minLength": 1, "description": "An http or https address, or back or forward"}`, "tabId", "url")},
	{Name: ReadPage, NeedsTab: true, Description: "Read one of your tabs as an accessibility tree: headings, links, buttons, fields and text, each element with a ref (such as e12) that click, type, scroll and find use. filter interactive keeps only what can be clicked or typed into.",
		InputSchema: schema(tabProp+`, "filter": {"type": "string", "enum": ["all", "interactive"], "description": "all (the default) or interactive"}`, "tabId")},
	{Name: GetPageText, NeedsTab: true, Description: "The readable text of one of your tabs, for reading an article or results.",
		InputSchema: schema(tabProp, "tabId")},
	{Name: Find, NeedsTab: true, Description: "Find elements in one of your tabs whose name or text contains the words given (not case sensitive); returns them with their refs.",
		InputSchema: schema(tabProp+`, "text": {"type": "string", "minLength": 1, "description": "The words to look for"}`, "tabId", "text")},
	{Name: Screenshot, NeedsTab: true, Description: "Take a screenshot of the visible part of one of your tabs as it is now, without bringing it to the front (the person keeps seeing their own tab). The image is in the page's CSS pixels: its x and y are what click takes.",
		InputSchema: schema(tabProp, "tabId")},
	{Name: Click, Acts: true, NeedsTab: true, Description: "Click an element of one of your tabs by its ref (from read_page or find), or at x and y (from a screenshot). A click that makes the page ask for a file opens no window: the result says so, and upload_file puts the files in. The person may be asked to allow it first.",
		InputSchema: schema(tabProp+`, "ref": {"type": "string", "description": "The element's ref, such as e12"}, "x": {"type": "number", "description": "With y instead of ref: the point to click, in CSS pixels"}, "y": {"type": "number"}, "button": {"type": "string", "enum": ["left", "right", "middle"], "description": "left by default"}, "double": {"type": "boolean", "description": "A double click"}`, "tabId")},
	{Name: Type, Acts: true, NeedsTab: true, Description: "Type text into the element with ref (it is clicked first) or into what has the focus in one of your tabs. clear replaces what the field holds. The person may be asked to allow it first.",
		InputSchema: schema(tabProp+`, "text": {"type": "string", "description": "The text to type"}, "ref": {"type": "string", "description": "The field's ref; the focused element when left out"}, "clear": {"type": "boolean", "description": "Select what the field holds first, so the text replaces it"}`, "tabId", "text")},
	{Name: PressKey, Acts: true, NeedsTab: true, Description: "Press a key or a combination in one of your tabs, such as Enter, Tab, Escape, Backspace, ArrowDown, PageDown, Control+a or Meta+Enter (Meta is Cmd on a Mac). The person may be asked to allow it first.",
		InputSchema: schema(tabProp+`, "key": {"type": "string", "minLength": 1, "description": "The key, with modifiers joined by +"}`, "tabId", "key")},
	{Name: UploadFile, Acts: true, NeedsTab: true, Description: "Put files of this computer into a page's file field (an upload) in one of your tabs: ref (or x and y) is the field (an input of type file) or the button or area that opens the page's file chooser, which then gets the files; the page sees them as if the person had picked them. This is the only way to upload: never click an upload button to pick files (no system window opens for you, and you could not use one). The person may be asked to allow it first, with the files and the site named.",
		InputSchema: schema(tabProp+`, "ref": {"type": "string", "minLength": 1, "description": "The file field's ref, or the ref of the button or area that opens the file chooser"}, "x": {"type": "number", "description": "With y instead of ref: the point to click to open the file chooser, in CSS pixels"}, "y": {"type": "number"}, "paths": {"type": "array", "minItems": 1, "maxItems": 100, "items": {"type": "string", "minLength": 1}, "description": "Absolute paths of the files on this computer, one or more (more only when the field takes several)"}`, "tabId", "paths")},
	{Name: Scroll, NeedsTab: true, Description: "Scroll one of your tabs up, down, left or right (by amount CSS pixels; most of a screen by default), or scroll the element with ref into view.",
		InputSchema: schema(tabProp+`, "direction": {"type": "string", "enum": ["up", "down", "left", "right"]}, "amount": {"type": "number", "exclusiveMinimum": 0, "description": "CSS pixels"}, "ref": {"type": "string", "description": "Scroll this element into view instead"}`, "tabId")},
	{Name: TabsClose, Acts: true, NeedsTab: true, Description: "Close one of your tabs. Close the tabs you no longer need when you are done.",
		InputSchema: schema(tabProp, "tabId")},
	{Name: Wait, Description: "Wait: for seconds (at most 30), or until the text appears in one of your tabs (checking for at most seconds, 10 by default).",
		InputSchema: schema(`"seconds": {"type": "number", "exclusiveMinimum": 0, "maximum": 30}, "text": {"type": "string", "minLength": 1, "description": "With tabId: wait until this text is on the page"}, ` + tabProp)},
}

// List returns every tool, in the order they are listed to the model.
func List() []Tool { return append([]Tool(nil), tools...) }

// MCPTool is a tool as an MCP server lists it (tools/list).
type MCPTool struct {
	Name        string          `json:"name"`
	Description string          `json:"description"`
	InputSchema json.RawMessage `json:"inputSchema"`
	Annotations MCPAnnotations  `json:"annotations"`
}

// MCPAnnotations are a tool's MCP hints: reading tools are read-only; every tool acts on the open web.
type MCPAnnotations struct {
	ReadOnly  bool `json:"readOnlyHint"`
	OpenWorld bool `json:"openWorldHint"`
}

// MCPList returns every tool as loopctl's browser MCP server lists it.
func MCPList() []MCPTool {
	out := make([]MCPTool, 0, len(tools))
	for _, t := range tools {
		out = append(out, MCPTool{Name: t.Name, Description: t.Description, InputSchema: t.InputSchema, Annotations: MCPAnnotations{ReadOnly: !t.Acts, OpenWorld: true}})
	}
	return out
}

// Lookup returns the tool with this name.
func Lookup(name string) (Tool, bool) {
	for _, t := range tools {
		if t.Name == name {
			return t, true
		}
	}
	return Tool{}, false
}

// Input is a tool's arguments, read and checked.
type Input struct {
	TabID     *int     `json:"tabId,omitempty"`
	URL       string   `json:"url,omitempty"`
	Filter    string   `json:"filter,omitempty"`
	Text      string   `json:"text,omitempty"`
	Ref       string   `json:"ref,omitempty"`
	X         *float64 `json:"x,omitempty"`
	Y         *float64 `json:"y,omitempty"`
	Button    string   `json:"button,omitempty"`
	Double    bool     `json:"double,omitempty"`
	Clear     bool     `json:"clear,omitempty"`
	Key       string   `json:"key,omitempty"`
	Direction string   `json:"direction,omitempty"`
	Amount    *float64 `json:"amount,omitempty"`
	Seconds   *float64 `json:"seconds,omitempty"`
	Paths     []string `json:"paths,omitempty"`
}

// Tab is the tab the input names (0 and false when it names none).
func (in Input) Tab() (int, bool) {
	if in.TabID == nil {
		return 0, false
	}
	return *in.TabID, true
}

// History reports whether a navigate url is back or forward rather than an address.
func History(u string) bool { return u == "back" || u == "forward" }

// MaxWait is the longest wait.
const MaxWait = 30.0

// maxUpload is the most files one upload_file takes.
const maxUpload = 100

// InputError says what is wrong with a tool's input.
type InputError struct{ Msg string }

func (e *InputError) Error() string { return e.Msg }

func bad(format string, a ...any) error { return &InputError{Msg: fmt.Sprintf(format, a...)} }

// Parse reads and checks a tool's input; an unknown tool or wrong input is an *InputError.
func Parse(name string, raw json.RawMessage) (Tool, Input, error) {
	t, ok := Lookup(name)
	if !ok {
		return t, Input{}, bad("There is no browser tool %q.", name)
	}
	var in Input
	if len(bytes.TrimSpace(raw)) > 0 && !bytes.Equal(bytes.TrimSpace(raw), []byte("null")) {
		dec := json.NewDecoder(bytes.NewReader(raw))
		dec.DisallowUnknownFields()
		if err := dec.Decode(&in); err != nil {
			return t, in, bad("The input of %s is not what it takes: %v.", name, err)
		}
	}
	if t.NeedsTab && in.TabID == nil {
		return t, in, bad("%s needs tabId, one of your tab ids (tabs_list).", name)
	}
	if in.TabID != nil && *in.TabID < 0 {
		return t, in, bad("tabId must not be negative.")
	}
	switch name {
	case TabsCreate:
		if err := WebAddress(in.URL); err != nil {
			return t, in, err
		}
	case Navigate:
		if !History(in.URL) {
			if err := WebAddress(in.URL); err != nil {
				return t, in, err
			}
		}
	case ReadPage:
		if in.Filter != "" && in.Filter != "all" && in.Filter != "interactive" {
			return t, in, bad("filter must be all or interactive.")
		}
	case Find:
		if strings.TrimSpace(in.Text) == "" {
			return t, in, bad("find needs the text to look for.")
		}
	case Click:
		switch {
		case in.Ref != "" && (in.X != nil || in.Y != nil):
			return t, in, bad("click takes either ref or x and y, not both.")
		case in.Ref == "" && (in.X == nil || in.Y == nil):
			return t, in, bad("click needs ref, or both x and y.")
		case in.X != nil && (!finite(*in.X) || !finite(*in.Y) || *in.X < 0 || *in.Y < 0):
			return t, in, bad("x and y must be numbers of zero or more.")
		}
		if in.Button != "" && in.Button != "left" && in.Button != "right" && in.Button != "middle" {
			return t, in, bad("button must be left, right or middle.")
		}
	case Type:
		if in.Text == "" && !in.Clear {
			return t, in, bad("type needs the text to type.")
		}
	case PressKey:
		if strings.TrimSpace(in.Key) == "" {
			return t, in, bad("press_key needs the key.")
		}
	case UploadFile:
		switch {
		case in.Ref != "" && (in.X != nil || in.Y != nil):
			return t, in, bad("upload_file takes either ref or x and y, not both.")
		case in.Ref == "" && (in.X == nil || in.Y == nil):
			return t, in, bad("upload_file needs ref (the file field, or the button that opens the file chooser), or both x and y.")
		case in.X != nil && (!finite(*in.X) || !finite(*in.Y) || *in.X < 0 || *in.Y < 0):
			return t, in, bad("x and y must be numbers of zero or more.")
		case len(in.Paths) == 0:
			return t, in, bad("upload_file needs paths: the absolute paths of the files to upload.")
		case len(in.Paths) > maxUpload:
			return t, in, bad("upload_file takes at most %d files at once.", maxUpload)
		}
		for _, p := range in.Paths {
			if !filepath.IsAbs(p) {
				return t, in, bad("%q is not an absolute path: give each file's full path on this computer (no ~, no relative path).", p)
			}
		}
	case Scroll:
		if in.Ref == "" && in.Direction == "" {
			return t, in, bad("scroll needs direction, or ref to scroll into view.")
		}
		if in.Direction != "" && in.Direction != "up" && in.Direction != "down" && in.Direction != "left" && in.Direction != "right" {
			return t, in, bad("direction must be up, down, left or right.")
		}
		if in.Amount != nil && (!finite(*in.Amount) || *in.Amount <= 0) {
			return t, in, bad("amount must be more than zero.")
		}
	case Wait:
		if in.Seconds != nil && (!finite(*in.Seconds) || *in.Seconds <= 0 || *in.Seconds > MaxWait) {
			return t, in, bad("seconds must be more than 0 and at most %v.", MaxWait)
		}
		if in.Text != "" && in.TabID == nil {
			return t, in, bad("Waiting for text needs tabId.")
		}
		if in.Text == "" && in.Seconds == nil {
			return t, in, bad("wait needs seconds, or text and tabId.")
		}
	}
	return t, in, nil
}

func finite(f float64) bool { return !math.IsNaN(f) && !math.IsInf(f, 0) }

// WebAddress checks that u is an http or https address with a host.
func WebAddress(u string) error {
	p, err := url.Parse(strings.TrimSpace(u))
	if err != nil || (p.Scheme != "http" && p.Scheme != "https") || p.Host == "" {
		return bad("%q is not an http or https address. Only web pages can be opened.", u)
	}
	return nil
}

// Site is the site an address is on: its host in lower case, with the port when it is not the scheme's default (such
// as example.com or 127.0.0.1:5198); empty when it is not an http or https address.
func Site(u string) string {
	p, err := url.Parse(strings.TrimSpace(u))
	if err != nil || (p.Scheme != "http" && p.Scheme != "https") || p.Hostname() == "" {
		return ""
	}
	host, port := strings.ToLower(p.Hostname()), p.Port()
	if strings.Contains(host, ":") {
		host = "[" + host + "]"
	}
	if port == "" || (p.Scheme == "http" && port == "80") || (p.Scheme == "https" && port == "443") {
		return host
	}
	return host + ":" + port
}
