package browser

import "encoding/json"

// The messages between the server and Loop Now's Chrome extension: JSON text messages on one WebSocket
// (GET /browser-extension/v1/connect on the console port, loopback only).
//
//	extension -> server  hello    {key, version, chrome, tabs}                   first message, within helloTimeout
//	server -> extension  welcome  {bundledVersion, close}                        close: tabs whose owner is gone
//	server -> extension  refused  {error}                                         then the server closes
//	extension -> server  ping                                                     every 20 s (keeps the worker alive)
//	server -> extension  pong
//	server -> extension  call     {id, method, params}
//	extension -> server  result   {id, result} or {id, error}
//	extension -> server  tabs     {tabs}                                          every change of the Agent tabs
//	extension -> server  stop                                                     "Stop all" in its popup
//
// A call's method is a browser tool's name (browsertools) or one of the methods below; its params are the tool's
// input plus owner (the calling instance), which the extension checks against the tab's owner again.
const (
	msgHello   = "hello"
	msgWelcome = "welcome"
	msgRefused = "refused"
	msgPing    = "ping"
	msgPong    = "pong"
	msgCall    = "call"
	msgResult  = "result"
	msgTabs    = "tabs"
	msgStop    = "stop"
)

// Methods besides the tools.
const (
	// methodDescribe names what an action would act on, for the approval card: {tabId, ref | x, y} -> describeResult.
	methodDescribe = "describe"
	// methodCloseTabs closes Agent tabs: {tabIds} (any owner) -> {}.
	methodCloseTabs = "close_tabs"
	// methodCloseAll closes every Agent tab and lets go of the debugger -> {}.
	methodCloseAll = "close_all"
)

type message struct {
	Type   string          `json:"type"`
	ID     int64           `json:"id,omitempty"`
	Method string          `json:"method,omitempty"`
	Params any             `json:"params,omitempty"`
	Result json.RawMessage `json:"result,omitempty"`
	Error  string          `json:"error,omitempty"`

	Key            string   `json:"key,omitempty"`
	Version        string   `json:"version,omitempty"`
	Chrome         string   `json:"chrome,omitempty"`
	Tabs           []extTab `json:"tabs,omitempty"`
	BundledVersion string   `json:"bundledVersion,omitempty"`
	Close          []int    `json:"close,omitempty"`
}

// extTab is an Agent tab as the extension keeps it.
type extTab struct {
	TabID    int    `json:"tabId"`
	URL      string `json:"url"`
	Title    string `json:"title"`
	Owner    string `json:"owner"`    // the instance that opened it (or opened the tab that opened it)
	OpenedAt int64  `json:"openedAt"` // Unix milliseconds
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
