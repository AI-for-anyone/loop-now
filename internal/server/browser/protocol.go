package browser

import "encoding/json"

// The messages between the server and Loop Now's Chrome extension: JSON text messages on one WebSocket
// (GET /browser-extension/v1/connect on the console port, loopback only).
//
//	extension -> server  hello    {key, version, chrome, tabs, source}           first message, within helloTimeout;
//	                                                                             source: how it found the server
//	server -> extension  welcome  {bundledVersion, close, release}               tabs whose owner is gone: close the
//	                                                                             Agents' own, give back (release) the
//	                                                                             ones the person handed over
//	server -> extension  refused  {error}                                         then the server closes
//	extension -> server  ping                                                     every 20 s (keeps the worker alive)
//	server -> extension  pong
//	server -> extension  call     {id, method, params}
//	extension -> server  result   {id, result} or {id, error[, code]}                code names an error (codeNoWindow)
//	extension -> server  tabs     {tabs}                                          every change of the Agent tabs
//	extension -> server  stop                                                     "Stop all" in its popup
//	extension -> server  request  {id, method, params}                           for its popup (requests below)
//	server -> extension  response {id, result} or {id, error}
//
// Before it has a key, the extension trades a pairing code for it (POST /browser-extension/v1/pair, loopback only, from
// an extension page): {code} -> 200 {key}, or 403 {error} when the code is wrong, used or out of date.
//
// A call's method is a browser tool's name (browsertools) or one of the methods below; its params are the tool's
// input plus owner (the calling instance), which the extension checks against the tab's owner again.
const (
	msgHello    = "hello"
	msgWelcome  = "welcome"
	msgRefused  = "refused"
	msgPing     = "ping"
	msgPong     = "pong"
	msgCall     = "call"
	msgResult   = "result"
	msgTabs     = "tabs"
	msgStop     = "stop"
	msgRequest  = "request"
	msgResponse = "response"
)

// Methods besides the tools.
const (
	// methodDescribe names what an action would act on, for the approval card: {tabId, ref | x, y} -> describeResult.
	methodDescribe = "describe"
	// methodCloseTabs closes Agent tabs: {tabIds} (any owner) -> {}.
	methodCloseTabs = "close_tabs"
	// methodCloseAll closes every tab an Agent opened, gives back every tab the person handed over and lets go of the
	// debugger -> {}.
	methodCloseAll = "close_all"
	// methodReleaseTabs gives tabs the person handed over back to them: no Agent's any more, out of the group, still
	// open: {tabIds} -> {}.
	methodReleaseTabs = "release_tabs"
)

// codeNoWindow is a result's error code when Chrome has no window to open a tab in (the extension opens none).
const codeNoWindow = "no_window"

// Requests the extension makes for its popup.
const (
	// reqAgents lists the Agents a tab can be handed to -> {agents: [handAgent]}.
	reqAgents = "agents"
	// reqHandOver hands one of the person's tabs over to an Agent's chat: {tabId, agentId, url, title} ->
	// {owner, label}; the extension then adds it to the group, owned by owner.
	reqHandOver = "hand_over"
)

// handAgent is an Agent the popup offers to hand a tab to.
type handAgent struct {
	AgentID string `json:"agentId"`
	Name    string `json:"name"`
	Project string `json:"project"`
	Runtime string `json:"runtime"` // the runtime's product name
}

type message struct {
	Type   string          `json:"type"`
	ID     int64           `json:"id,omitempty"`
	Method string          `json:"method,omitempty"`
	Params any             `json:"params,omitempty"`
	Result json.RawMessage `json:"result,omitempty"`
	Error  string          `json:"error,omitempty"`
	// Code names an error of a result (codeNoWindow); older extensions send none.
	Code string `json:"code,omitempty"`

	Key            string   `json:"key,omitempty"`
	Version        string   `json:"version,omitempty"`
	Chrome         string   `json:"chrome,omitempty"`
	Source         string   `json:"source,omitempty"`
	Tabs           []extTab `json:"tabs,omitempty"`
	BundledVersion string   `json:"bundledVersion,omitempty"`
	Close          []int    `json:"close,omitempty"`
	Release        []int    `json:"release,omitempty"`
}

// extTab is an Agent tab as the extension keeps it.
type extTab struct {
	TabID    int    `json:"tabId"`
	URL      string `json:"url"`
	Title    string `json:"title"`
	Owner    string `json:"owner"`    // the instance that opened it (or opened the tab that opened it, or got it handed)
	OpenedAt int64  `json:"openedAt"` // Unix milliseconds
	// Handed: the person handed it over (one of their own tabs); it is given back, not closed.
	Handed bool `json:"handed,omitempty"`
}

// ownerLabel is how the extension's popup names a tab's owner: the Agent, and the task number for a task step.
type ownerLabel struct {
	Agent string `json:"agent"`
	Task  *int64 `json:"task,omitempty"`
}

// callResult is what a call returns.
type callResult struct {
	Text  string    `json:"text,omitempty"`
	Image *extImage `json:"image,omitempty"`
	Tab   *extTab   `json:"tab,omitempty"`
}

type extImage struct {
	Data     string `json:"data"`
	MimeType string `json:"mimeType"`
	Width    int    `json:"width,omitempty"`
	Height   int    `json:"height,omitempty"`
}

// describeR is what an action would act on.
type describeR struct {
	Role string `json:"role"`
	Name string `json:"name"`
}

// describeResult is the result of methodDescribe.
type describeResult struct {
	URL     string     `json:"url"`
	Title   string     `json:"title"`
	Element *describeR `json:"element"`
}
