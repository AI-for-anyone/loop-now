// Package browser is the bridge between Agents' browser tools and Loop Now's Chrome extension: the extension's
// connection, which running instance owns which tab of the shared "Loop Now" tab group (tabs the instance opened, and
// tabs the person handed over to an Agent's chat from the extension's popup), the approvals of acting tools (one card
// per action, in every mode but full, unless the person allowed the Agent on the site), and closing tabs when their task
// ends, their Agent is deleted, or the person stops everything (a handed tab is given back instead: it stays open).
package browser

import (
	"context"
	"crypto/subtle"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"log/slog"
	"net/http"
	"slices"
	"strings"
	"sync"
	"time"

	"github.com/google/uuid"

	"loop-now/internal/browsertools"
	"loop-now/internal/server/agentruntime"
	"loop-now/internal/server/apitypes"
	"loop-now/internal/server/apperr"
	"loop-now/internal/server/browser/ws"
	"loop-now/internal/server/executor"
	"loop-now/internal/server/store"
)

// Caller is the running process a browser tool call comes from, as the executor knows it.
type Caller struct {
	Mode    string    // its permission mode (executor.Mode*)
	Runtime string    // its runtime id
	RunID   uuid.UUID // the run, or the task turn, it is replying in
	Chrome  bool      // the Agent's chromeAccess is on and the runtime can use Chrome
	// Done is closed when that reply ends; a call still waiting then (for an answer, or for the browser) ends with it,
	// whether or not the CLI cancels its tool call. nil: not known.
	Done <-chan struct{}
	// OpenToolCall is the id of the reply's one open call of a browser tool, for a CLI that gives the MCP server no id
	// of its own (Antigravity, Grok); "" when there is none or more than one. nil: not known.
	OpenToolCall func(tool string) string
}

// Callers finds the live process of a running instance (an Agent's chat, or a task step instance).
type Callers interface {
	BrowserCaller(instance uuid.UUID) (Caller, bool)
}

// Who is the identity of a call: the instance (the Agent itself for its chat, the task instance for a task step) and
// the Agent it runs.
type Who struct {
	Instance uuid.UUID
	Agent    uuid.UUID
	// ToolCallID is the CLI's id of this call when it gave one; a screenshot is kept with it in the run record.
	ToolCallID string
}

// Service is the bridge. Set the fields before use; Store, Callers and Asker are required.
type Service struct {
	Store   *store.Store
	Callers Callers
	Asker   executor.PermissionAsker
	Log     *slog.Logger
	// Folder is the development copy of the extension (empty when this build has none), Key the key the extension
	// connects with, Bundled the version in Folder.
	Folder, Key, Bundled string
	// Server is this server's address on this computer, given with a pairing code.
	Server string
	// StoreURL is the extension's page in the Chrome Web Store; "" when none is known.
	StoreURL string
	// NativeHost says whether the native messaging helper is registered and answers with this server; nil: never.
	NativeHost func() apitypes.BrowserNativeHost
	// Now is the clock for pairing codes (time.Now when nil).
	Now func() time.Time
	// Reveal shows a folder in this computer's file manager; nil cannot.
	Reveal func(path string) error
	// CallTimeout is how long the extension may take for one call (0 is one minute; waits get theirs on top).
	CallTimeout time.Duration
	// HelloTimeout is how long a new connection may take to say hello (0 is 10 s).
	HelloTimeout time.Duration
	// ListWait is how long Stop waits for an extension older than 0.3.1 to list its tabs after closing them (0 is 5 s).
	ListWait time.Duration

	mu       sync.Mutex
	conn     *extConn
	tabs     map[int]*tab
	inflight map[*flight]struct{}
	pairing  *pairingCode
	// lists counts the extension's lists of tabs taken in (tabsChanged); listed is closed and replaced at each.
	lists  uint64
	listed chan struct{}
}

// tab is an Agent tab in the Loop Now group.
type tab struct {
	ID       int
	Instance uuid.UUID
	Owner    store.BrowserOwner
	URL      string
	Title    string
	OpenedAt time.Time
	// Handed: the person handed it over from the extension's popup (one of their own tabs): it is given back to them,
	// never closed, when the Agent closes it, the person stops everything or the Agent is deleted.
	Handed bool
}

// flight is a tool call in progress; stopping cancels it.
type flight struct {
	instance, agent uuid.UUID
	tool            string
	tab             int // the tab it acts on, when onTab
	onTab           bool
	cancel          context.CancelCauseFunc
}

// errStopped is why a call ends when the person stops all browser use or the instance's tabs are closed.
var errStopped = errors.New("browser use was stopped")

// errTakenBack is why a call on a handed tab ends when the person takes the tab back.
var errTakenBack = errors.New("the person took the tab back")

// errTabClosed is why a call on a tab ends when the tab was closed outside Loop Now (the person closed it in Chrome).
var errTabClosed = errors.New("the tab was closed")

func (s *Service) log() *slog.Logger {
	if s.Log != nil {
		return s.Log
	}
	return slog.New(slog.DiscardHandler)
}

func (s *Service) callTimeout() time.Duration {
	if s.CallTimeout > 0 {
		return s.CallTimeout
	}
	return time.Minute
}

// Folder copy text the model reads when the extension is not there.
const notConnected = "Loop Now's Chrome extension is not connected, so you cannot use the browser now. Tell the person: Chrome must be open with the Loop Now extension loaded and on (Loop Now › Settings › Browser shows how to install it)."

// Run runs one browser tool for an instance. A call from an instance that cannot use Chrome is forbidden, a tool or
// input that is not a browser tool's is invalid; everything that happens in the browser is a result, with isError
// when it did not do what was asked.
func (s *Service) Run(ctx context.Context, who Who, name string, raw json.RawMessage) (apitypes.BrowserActionResult, error) {
	caller, ok := s.Callers.BrowserCaller(who.Instance)
	if !ok || !caller.Chrome {
		return apitypes.BrowserActionResult{}, apperr.Forbidden("This Agent cannot use Chrome: its \"can use Chrome\" switch is off, or its runtime cannot use the browser tools.")
	}
	tool, in, err := browsertools.Parse(name, raw)
	if err != nil {
		var ie *browsertools.InputError
		if errors.As(err, &ie) {
			return apitypes.BrowserActionResult{}, apperr.Invalid("input", ie.Msg)
		}
		return apitypes.BrowserActionResult{}, err
	}
	ctx, cancel := context.WithCancelCause(ctx)
	defer cancel(nil)
	if caller.Done != nil {
		go func() {
			select {
			case <-caller.Done:
				cancel(executor.CancelReplyEnded)
			case <-ctx.Done():
			}
		}()
	}
	f := &flight{instance: who.Instance, agent: who.Agent, tool: tool.Name, cancel: cancel}
	f.tab, f.onTab = in.Tab()
	s.mu.Lock()
	if s.inflight == nil {
		s.inflight = map[*flight]struct{}{}
	}
	s.inflight[f] = struct{}{}
	s.mu.Unlock()
	defer func() {
		s.mu.Lock()
		delete(s.inflight, f)
		s.mu.Unlock()
	}()
	res, err := s.run(ctx, who, caller, tool, in)
	if err != nil {
		if errors.Is(context.Cause(ctx), errStopped) {
			return failed("The person stopped all browser use (or your tabs were closed), so this did not finish."), nil
		}
		if errors.Is(context.Cause(ctx), errTakenBack) {
			return failed("The person took the tab back, so this did not finish; it is not yours any more."), nil
		}
		if errors.Is(context.Cause(ctx), errTabClosed) {
			return failed("The tab was closed, so this did not finish."), nil
		}
		var ended *executor.PermissionCancel
		if errors.As(context.Cause(ctx), &ended) {
			return failed("The reply ended, so this did not finish."), nil
		}
		if ctx.Err() != nil {
			return apitypes.BrowserActionResult{}, ctx.Err()
		}
		return failed(err.Error()), nil
	}
	return res, nil
}

func failed(text string) apitypes.BrowserActionResult {
	return apitypes.BrowserActionResult{Content: []apitypes.BrowserActionContent{{Type: "text", Text: text}}, IsError: true}
}

func textResult(text string) apitypes.BrowserActionResult {
	return apitypes.BrowserActionResult{Content: []apitypes.BrowserActionContent{{Type: "text", Text: text}}}
}

func (s *Service) run(ctx context.Context, who Who, caller Caller, tool browsertools.Tool, in browsertools.Input) (apitypes.BrowserActionResult, error) {
	if tool.Name == browsertools.Wait && in.TabID == nil {
		return s.sleep(ctx, *in.Seconds)
	}
	conn := s.current()
	if conn == nil {
		return failed(notConnected), nil
	}
	if tool.Name == browsertools.TabsList {
		return textResult(s.listText(who.Instance)), nil
	}
	var t *tab
	if id, ok := in.Tab(); ok {
		if t = s.ownTab(who.Instance, id); t == nil {
			return failed(fmt.Sprintf("Tab %d is not one of your tabs, so you cannot use it. %s", id, s.listText(who.Instance))), nil
		}
	}
	if tool.Name == browsertools.TabsClose && t.Handed {
		// The person's own tab goes back to them rather than closing; nothing to ask.
		if err := conn.call(ctx, s.callTimeout(), methodReleaseTabs, map[string]any{"tabIds": []int{t.ID}}, nil); err != nil {
			return apitypes.BrowserActionResult{}, err
		}
		s.forget(t.ID)
		return textResult(fmt.Sprintf("You gave tab %d back to the person: it was theirs, so it stays open, out of the Loop Now group.", t.ID)), nil
	}
	var files []upload
	if tool.Name == browsertools.UploadFile {
		// Before anyone is asked: an extension that cannot do it, and files that are not there, are said at once.
		if !atLeast(conn.version, uploadSince) {
			return failed(s.tooOldToUpload(conn.version)), nil
		}
		var err error
		if files, err = checkFiles(in.Paths); err != nil {
			return failed(err.Error()), nil
		}
	}
	if tool.Acts && caller.Mode != executor.ModeFull {
		ask, err := s.approval(ctx, conn, tool, in, t, files)
		if err != nil {
			return apitypes.BrowserActionResult{}, err
		}
		if ask != nil {
			granted, err := s.Store.HasBrowserSiteGrant(ctx, who.Agent, ask.Browser.Site)
			if err != nil {
				return apitypes.BrowserActionResult{}, err
			}
			if !granted {
				ask.AgentID, ask.RunID, ask.Runtime, ask.Kind = who.Instance, caller.RunID, caller.Runtime, executor.PermissionTool
				answer := s.Asker.AskPermission(ctx, *ask)
				if err := context.Cause(ctx); err != nil {
					return apitypes.BrowserActionResult{}, err
				}
				if !answer.Approved {
					msg := "The person did not allow this. Do not try it another way; say what you needed it for."
					if r := strings.TrimSpace(answer.Reason); r != "" {
						msg = "The person did not allow this: " + r
					}
					return failed(msg), nil
				}
			}
		}
	}
	params := map[string]any{}
	b, _ := json.Marshal(in)
	_ = json.Unmarshal(b, &params)
	params["owner"] = who.Instance.String()
	if tool.Name == browsertools.TabsCreate {
		owner, err := s.Store.BrowserOwner(ctx, who.Instance)
		if err != nil {
			return apitypes.BrowserActionResult{}, err
		}
		params["label"] = ownerLabel{Agent: owner.AgentName, Task: owner.TaskNumber}
	}
	timeout := s.callTimeout()
	if in.Seconds != nil {
		timeout += time.Duration(*in.Seconds * float64(time.Second))
	}
	var out callResult
	if err := conn.call(ctx, timeout, tool.Name, params, &out); err != nil {
		if ee, ok := errors.AsType[*extError](err); ok && ee.code == codeNoWindow {
			res := failed(noWindow)
			res.Code = apitypes.BrowserNoWindow
			return res, nil
		}
		return apitypes.BrowserActionResult{}, err
	}
	if out.Tab != nil {
		s.noteTab(ctx, *out.Tab, who.Instance, tool.Name == browsertools.TabsClose)
	} else if tool.Name == browsertools.TabsClose && t != nil {
		s.forget(t.ID)
	}
	res := apitypes.BrowserActionResult{}
	if out.Text != "" || out.Image == nil {
		text := out.Text
		if text == "" {
			text = "Done."
		}
		res.Content = append(res.Content, apitypes.BrowserActionContent{Type: "text", Text: text})
	}
	if out.Image != nil {
		res.Content = append(res.Content, apitypes.BrowserActionContent{Type: "image", Data: out.Image.Data, MimeType: out.Image.MimeType})
		s.keepImage(ctx, who, caller, *out.Image)
	}
	return res, nil
}

// keepImage keeps a screenshot with its tool call in the run record (TimelineTool.images): the call the CLI said, else
// the reply's one open call of the screenshot tool; a failure is only logged, the Agent still gets the image.
func (s *Service) keepImage(ctx context.Context, who Who, caller Caller, img extImage) {
	if who.ToolCallID == "" && caller.OpenToolCall != nil {
		who.ToolCallID = caller.OpenToolCall(browsertools.Screenshot)
	}
	if who.ToolCallID == "" || caller.RunID == uuid.Nil {
		return
	}
	data, err := base64.StdEncoding.DecodeString(img.Data)
	if err != nil || len(data) == 0 || len(data) > store.MaxToolImage || (img.MimeType != "image/jpeg" && img.MimeType != "image/png") {
		s.log().Warn("did not keep a screenshot that is not a JPEG or PNG of a fitting size", "instance", who.Instance, "bytes", len(data), "mimeType", img.MimeType)
		return
	}
	if _, err := s.Store.SaveToolImage(context.WithoutCancel(ctx), caller.RunID, who.ToolCallID, img.MimeType, img.Width, img.Height, data); err != nil {
		s.log().Warn("could not keep a screenshot in the run record", "instance", who.Instance, "run", caller.RunID, "err", err)
	}
}

func (s *Service) sleep(ctx context.Context, seconds float64) (apitypes.BrowserActionResult, error) {
	t := time.NewTimer(time.Duration(seconds * float64(time.Second)))
	defer t.Stop()
	select {
	case <-ctx.Done():
		return apitypes.BrowserActionResult{}, ctx.Err()
	case <-t.C:
		return textResult(fmt.Sprintf("Waited %g seconds.", seconds)), nil
	}
}

// approval is what to ask the person before an acting tool, or nil when it needs no asking (going to another page of
// the same site).
func (s *Service) approval(ctx context.Context, conn *extConn, tool browsertools.Tool, in browsertools.Input, t *tab, files []upload) (*executor.PermissionAsk, error) {
	b := &executor.PermissionBrowser{}
	var title, detail string
	page := ""
	if t != nil {
		b.Site, b.PageTitle, page = browsertools.Site(t.URL), t.Title, t.URL
	}
	switch tool.Name {
	case browsertools.TabsCreate:
		b.Action, b.Target, b.Site, b.PageTitle = "open", in.URL, browsertools.Site(in.URL), ""
		title, detail = "Chrome: open "+in.URL, "tabs_create "+in.URL
	case browsertools.Navigate:
		if browsertools.History(in.URL) {
			b.Action, b.Target = "navigate", in.URL
			title = "Chrome: go " + in.URL + " in " + tabName(t)
		} else {
			if site := browsertools.Site(in.URL); site != "" && site == b.Site {
				return nil, nil
			}
			b.Action, b.Target, b.Site = "navigate", in.URL, browsertools.Site(in.URL)
			title = "Chrome: go to " + in.URL
		}
		detail = fmt.Sprintf("navigate tab %d to %s\nfrom %s", t.ID, in.URL, page)
	case browsertools.Click, browsertools.Type, browsertools.UploadFile:
		var d describeResult
		p := map[string]any{"tabId": t.ID, "owner": t.Instance.String()}
		if in.Ref != "" {
			p["ref"] = in.Ref
		} else if in.X != nil {
			p["x"], p["y"] = *in.X, *in.Y
		}
		if err := conn.call(ctx, s.callTimeout(), methodDescribe, p, &d); err != nil {
			return nil, err
		}
		if d.URL != "" {
			b.Site, page = browsertools.Site(d.URL), d.URL
		}
		if d.Title != "" {
			b.PageTitle = d.Title
		}
		what, element := "the page", ""
		if d.Element != nil {
			element = strings.TrimSpace(d.Element.Role + " " + quote(d.Element.Name))
			what = element
			b.Target = d.Element.Name
			if b.Target == "" {
				b.Target = d.Element.Role
			}
		}
		where := in.Ref
		if where == "" && in.X != nil {
			where = fmt.Sprintf("x=%g y=%g", *in.X, *in.Y)
		} else if where != "" {
			where = "ref=" + where
		}
		switch tool.Name {
		case browsertools.UploadFile:
			// Which files go to which site: their names and sizes in the title and target, their full paths in the detail.
			b.Action, b.Target = "upload", uploadNames(files)
			title = "Chrome: upload " + uploadSummary(files) + " to " + b.Site
			into := strings.TrimSpace(element)
			if into == "" {
				into = "the page"
			}
			detail = fmt.Sprintf("upload_file into %s (%s)\nfiles:", into, where)
			for _, f := range files {
				detail += fmt.Sprintf("\n%s (%s)", f.Path, size(f.Size))
			}
			detail += "\nto " + b.Site + ", on " + page
		case browsertools.Click:
			b.Action = "click"
			title = "Chrome: click " + what + " on " + b.Site
			detail = strings.TrimSpace(fmt.Sprintf("click %s %s", where, element))
		default:
			b.Action = "type"
			if in.Ref == "" {
				what = "the focused field"
			}
			title = "Chrome: type into " + what + " on " + b.Site
			detail = strings.TrimSpace(fmt.Sprintf("type %s %s", where, element)) + "\ntext: " + quote(in.Text)
			if in.Clear {
				detail += "\n(replaces what the field holds)"
			}
		}
		if tool.Name != browsertools.UploadFile {
			detail += "\non " + page
		}
	case browsertools.PressKey:
		b.Action, b.Target = "press_key", in.Key
		title = "Chrome: press " + in.Key + " on " + b.Site
		detail = "press_key " + in.Key + "\non " + page
	case browsertools.TabsClose:
		b.Action, b.Target = "close", t.Title
		title = "Chrome: close " + tabName(t)
		detail = fmt.Sprintf("tabs_close %d\n%s", t.ID, page)
	default:
		return nil, nil
	}
	if b.Site == "" {
		b.Site = "(no site)"
	}
	return &executor.PermissionAsk{Title: title, Detail: detail, Browser: b}, nil
}

func tabName(t *tab) string {
	if t == nil {
		return "the tab"
	}
	if t.Title != "" {
		return "the tab " + quote(t.Title)
	}
	return fmt.Sprintf("tab %d", t.ID)
}

func quote(s string) string {
	if s == "" {
		return ""
	}
	r := []rune(s)
	if len(r) > 80 {
		s = string(r[:80]) + "…"
	}
	return `"` + s + `"`
}

// listText lists an instance's tabs for the model.
func (s *Service) listText(instance uuid.UUID) string {
	s.mu.Lock()
	var mine []*tab
	for _, t := range s.tabs {
		if t.Instance == instance {
			mine = append(mine, t)
		}
	}
	s.mu.Unlock()
	if len(mine) == 0 {
		return "You have no tabs. Open one with tabs_create."
	}
	slices.SortFunc(mine, func(a, b *tab) int { return a.OpenedAt.Compare(b.OpenedAt) })
	var b strings.Builder
	b.WriteString("Your tabs:")
	for _, t := range mine {
		fmt.Fprintf(&b, "\n- tabId %d: %s — %s", t.ID, t.Title, t.URL)
		if t.Handed {
			b.WriteString(" (the person's own tab: they handed it to you; tabs_close gives it back)")
		}
	}
	return b.String()
}

func (s *Service) ownTab(instance uuid.UUID, id int) *tab {
	s.mu.Lock()
	defer s.mu.Unlock()
	t := s.tabs[id]
	if t == nil || t.Instance != instance {
		return nil
	}
	c := *t
	return &c
}

func (s *Service) forget(ids ...int) {
	s.mu.Lock()
	for _, id := range ids {
		delete(s.tabs, id)
	}
	s.mu.Unlock()
}

// noteTab records what a call reports of a tab: a new one is the instance's; a closed one is forgotten.
func (s *Service) noteTab(ctx context.Context, et extTab, instance uuid.UUID, closed bool) {
	if closed {
		s.forget(et.TabID)
		return
	}
	s.mu.Lock()
	t := s.tabs[et.TabID]
	if t != nil {
		t.URL, t.Title = et.URL, et.Title
		s.mu.Unlock()
		return
	}
	s.mu.Unlock()
	owner, err := s.Store.BrowserOwner(ctx, instance)
	if err != nil {
		s.log().Warn("could not read who opened a browser tab", "instance", instance, "err", err)
		return
	}
	s.mu.Lock()
	if s.tabs == nil {
		s.tabs = map[int]*tab{}
	}
	if s.tabs[et.TabID] == nil {
		s.tabs[et.TabID] = &tab{ID: et.TabID, Instance: instance, Owner: owner, URL: et.URL, Title: et.Title, OpenedAt: openedAt(et), Handed: et.Handed}
	}
	s.mu.Unlock()
}

func openedAt(et extTab) time.Time {
	if et.OpenedAt > 0 {
		return time.UnixMilli(et.OpenedAt).UTC()
	}
	return time.Now().UTC()
}

func (s *Service) current() *extConn {
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.conn
}

// ---- The extension's connection ----

// ConnectPath is where the extension connects, on the console port.
const ConnectPath = "/browser-extension/v1/connect"

// maxMessage is the longest message the extension may send (a screenshot is the largest).
const maxMessage = 32 << 20

// ServeExtension is the extension's WebSocket: only an extension page (Origin chrome-extension://…) with the key may
// connect; a new connection replaces the one before.
func (s *Service) ServeExtension(w http.ResponseWriter, r *http.Request) {
	if s.Key == "" {
		http.Error(w, "This server has no browser extension.", http.StatusNotFound)
		return
	}
	if !strings.HasPrefix(r.Header.Get("Origin"), "chrome-extension://") {
		http.Error(w, "Only Loop Now's Chrome extension connects here.", http.StatusForbidden)
		return
	}
	c, err := ws.Upgrade(w, r, maxMessage)
	if err != nil {
		return
	}
	hello, err := readHello(c, s.HelloTimeout)
	if err != nil || subtle.ConstantTimeCompare([]byte(hello.Key), []byte(s.Key)) != 1 {
		why := "The extension's key does not match this Loop Now. Pair it again with a code from Loop Now › Settings › Browser."
		if err != nil {
			why = "The extension did not say hello."
		}
		b, _ := json.Marshal(message{Type: msgRefused, Error: why})
		_ = c.WriteText(b)
		c.Close()
		s.log().Warn("refused a browser extension connection", "origin", r.Header.Get("Origin"), "err", err)
		return
	}
	conn := &extConn{c: c, version: hello.Version, chrome: hello.Chrome, source: knownSource(hello.Source), connectedAt: time.Now().UTC(), pending: map[int64]pendingCall{}, done: make(chan struct{})}
	closeTabs, releaseTabs := s.adopt(r.Context(), hello.Tabs)
	b, _ := json.Marshal(message{Type: msgWelcome, BundledVersion: s.Bundled, Close: closeTabs, Release: releaseTabs})
	if err := c.WriteText(b); err != nil {
		c.Close()
		return
	}
	s.mu.Lock()
	old := s.conn
	s.conn = conn
	s.mu.Unlock()
	if old != nil {
		old.close()
	}
	s.log().Info("the browser extension connected", "version", hello.Version, "chrome", hello.Chrome, "origin", r.Header.Get("Origin"), "source", hello.Source, "tabs", len(hello.Tabs))
	// Reading starts only now that calls go to conn, so a ping answered on it shows that (tests wait on it).
	conn.readLoop(s)
	s.mu.Lock()
	if s.conn == conn {
		s.conn = nil
	}
	s.mu.Unlock()
	conn.close()
	s.log().Info("the browser extension disconnected")
}

func readHello(c *ws.Conn, timeout time.Duration) (message, error) {
	if timeout <= 0 {
		timeout = 10 * time.Second
	}
	type got struct {
		m   message
		err error
	}
	ch := make(chan got, 1)
	go func() {
		b, err := c.Read()
		var m message
		if err == nil {
			err = json.Unmarshal(b, &m)
		}
		if err == nil && m.Type != msgHello {
			err = fmt.Errorf("the first message is %q, not hello", m.Type)
		}
		ch <- got{m, err}
	}()
	select {
	case g := <-ch:
		return g.m, g.err
	case <-time.After(timeout):
		c.Close()
		return message{}, errors.New("no hello in time")
	}
}

// adopt takes the tabs a (re)connecting extension reports: tabs of a live owner are kept; of the rest, the ones the
// person handed over are returned to give back, the others to close.
func (s *Service) adopt(ctx context.Context, tabs []extTab) (closeTabs, releaseTabs []int) {
	next := map[int]*tab{}
	closeTabs, releaseTabs = []int{}, []int{}
	for _, et := range tabs {
		instance, err := uuid.Parse(et.Owner)
		var owner store.BrowserOwner
		if err == nil {
			owner, err = s.Store.BrowserOwner(ctx, instance)
		}
		if err != nil || !owner.Live {
			if et.Handed {
				releaseTabs = append(releaseTabs, et.TabID)
			} else {
				closeTabs = append(closeTabs, et.TabID)
			}
			continue
		}
		next[et.TabID] = &tab{ID: et.TabID, Instance: instance, Owner: owner, URL: et.URL, Title: et.Title, OpenedAt: openedAt(et), Handed: et.Handed}
	}
	s.mu.Lock()
	s.tabs = next
	s.mu.Unlock()
	slices.Sort(closeTabs)
	slices.Sort(releaseTabs)
	return closeTabs, releaseTabs
}

// tabsChanged takes the extension's list of Agent tabs after a change. A tab missing from it is no Agent's any more:
// the person closed it in Chrome, or took a handed tab back in the popup; the calls on it in progress end (one waiting
// for the person's answer ends its card).
func (s *Service) tabsChanged(tabs []extTab) {
	seen := map[int]bool{}
	var unknown []extTab
	s.mu.Lock()
	for _, et := range tabs {
		seen[et.TabID] = true
		if t := s.tabs[et.TabID]; t != nil {
			t.URL, t.Title = et.URL, et.Title
		} else {
			unknown = append(unknown, et)
		}
	}
	for id, t := range s.tabs {
		if !seen[id] {
			delete(s.tabs, id)
			cause := errTabClosed
			if t.Handed {
				cause = errTakenBack
			}
			for f := range s.inflight {
				// The Agent's own tabs_close is what took it away.
				if f.onTab && f.tab == id && f.instance == t.Instance && f.tool != browsertools.TabsClose {
					f.cancel(cause)
				}
			}
		}
	}
	s.mu.Unlock()
	for _, et := range unknown {
		// A tab an Agent's page opened (a link to a new tab): it belongs to the opener's owner.
		if instance, err := uuid.Parse(et.Owner); err == nil {
			s.noteTab(context.Background(), et, instance, false)
		}
	}
	s.mu.Lock()
	s.lists++
	if s.listed != nil {
		close(s.listed)
	}
	s.listed = make(chan struct{})
	s.mu.Unlock()
}

// listWait bounds how long Stop waits for an older extension's list of tabs after it closed them (it sends one 200 ms
// after its last change, later while a page keeps changing).
func (s *Service) listWait() time.Duration {
	if s.ListWait > 0 {
		return s.ListWait
	}
	return 5 * time.Second
}

// awaitList waits until the extension's connection conn has sent a list of tabs after the lists counted in after
// (its list after an answer): nil then; errGone when the connection ended first, ctx's cause when ctx ended, and
// errNoList after listWait.
func (s *Service) awaitList(ctx context.Context, conn *extConn, after uint64) error {
	t := time.NewTimer(s.listWait())
	defer t.Stop()
	for {
		s.mu.Lock()
		if s.listed == nil {
			s.listed = make(chan struct{})
		}
		n, ch := s.lists, s.listed
		s.mu.Unlock()
		if n > after {
			return nil
		}
		select {
		case <-ch:
		case <-conn.done:
			return errGone
		case <-ctx.Done():
			return context.Cause(ctx)
		case <-t.C:
			return errNoList
		}
	}
}

// errNoList is why Stop could not confirm the tabs left when an older extension sent no list in time.
var errNoList = errors.New("no list of its tabs came")

type reply struct {
	result json.RawMessage
	err    string
	code   string // names err (codeNoWindow), when the extension did
	// lists is how many lists of tabs had been taken in when the answer came (the read loop takes them in order).
	lists uint64
	// listed: the answer listed the Agent tabs the extension has left, and they were taken in.
	listed bool
}

// pendingCall is a call waiting for its answer.
type pendingCall struct {
	ch     chan reply
	method string
}

type extConn struct {
	c               *ws.Conn
	version, chrome string
	// source is how the extension found this server (knownSource of its hello).
	source      string
	connectedAt time.Time
	mu          sync.Mutex
	next        int64
	pending     map[int64]pendingCall
	done        chan struct{}
	closeOnce   sync.Once
}

func (c *extConn) close() {
	c.closeOnce.Do(func() {
		close(c.done)
		c.c.Close()
	})
}

func (c *extConn) readLoop(s *Service) {
	for {
		b, err := c.c.Read()
		if err != nil {
			return
		}
		var m message
		if json.Unmarshal(b, &m) != nil {
			continue
		}
		switch m.Type {
		case msgPing:
			pong, _ := json.Marshal(message{Type: msgPong})
			_ = c.c.WriteText(pong)
		case msgResult:
			c.mu.Lock()
			p, ok := c.pending[m.ID]
			delete(c.pending, m.ID)
			c.mu.Unlock()
			if ok {
				listed := false
				if p.method == methodCloseAll && m.Error == "" {
					// The extension answers close_all with the Agent tabs it has left (older ones with nothing): a list like
					// the others, taken in here, in the order it came.
					var out struct {
						Tabs *[]extTab `json:"tabs"`
					}
					if json.Unmarshal(m.Result, &out) == nil && out.Tabs != nil {
						s.tabsChanged(*out.Tabs)
						listed = true
					}
				}
				s.mu.Lock()
				lists := s.lists
				s.mu.Unlock()
				p.ch <- reply{result: m.Result, err: m.Error, code: m.Code, lists: lists, listed: listed}
			}
		case msgTabs:
			s.tabsChanged(m.Tabs)
		case msgStop:
			// "Stop all" in the extension's popup: it closed the tabs; the calls in progress end too.
			go func() { _ = s.Stop(context.Background()) }()
		case msgRequest:
			var req struct {
				Params json.RawMessage `json:"params"`
			}
			_ = json.Unmarshal(b, &req)
			go func(id int64, method string, params json.RawMessage) {
				result, err := s.answer(method, params)
				c.respond(id, result, err)
			}(m.ID, m.Method, req.Params)
		}
	}
}

// respond sends the answer to a request of the extension.
func (c *extConn) respond(id int64, result any, err error) {
	m := message{Type: msgResponse, ID: id}
	if err != nil {
		m.Error = err.Error()
	} else {
		m.Result, _ = json.Marshal(result)
	}
	b, _ := json.Marshal(m)
	_ = c.c.WriteText(b)
}

// extError is the error the extension answered a call with; code names it when the extension did.
type extError struct{ msg, code string }

func (e *extError) Error() string { return e.msg }

// noWindow is what the Agent is told when Chrome has no window to open its tab in.
const noWindow = "Chrome has no window open, and Loop Now never opens one itself (a new window would come over what the person is doing and take their keyboard). " +
	"Ask the person to open a Chrome window (Cmd+N in Chrome on a Mac, Ctrl+N elsewhere), then try again."

// errGone is a call's error when the extension went away before answering.
var errGone = errors.New("Loop Now's Chrome extension disconnected before it answered (Chrome closed, or the extension was turned off or reloaded); try again")

// call sends a call and waits for its result.
func (c *extConn) call(ctx context.Context, timeout time.Duration, method string, params any, out any) error {
	_, err := c.exchange(ctx, timeout, method, params, out)
	return err
}

// exchange is call, and also returns the answer (with the count of tab lists taken in before it).
func (c *extConn) exchange(ctx context.Context, timeout time.Duration, method string, params any, out any) (reply, error) {
	ch := make(chan reply, 1)
	c.mu.Lock()
	c.next++
	id := c.next
	c.pending[id] = pendingCall{ch: ch, method: method}
	c.mu.Unlock()
	defer func() {
		c.mu.Lock()
		delete(c.pending, id)
		c.mu.Unlock()
	}()
	b, err := json.Marshal(message{Type: msgCall, ID: id, Method: method, Params: params})
	if err != nil {
		return reply{}, err
	}
	if err := c.c.WriteText(b); err != nil {
		return reply{}, errGone
	}
	t := time.NewTimer(timeout)
	defer t.Stop()
	select {
	case r := <-ch:
		if r.err != "" {
			return r, &extError{msg: r.err, code: r.code}
		}
		if out != nil && len(r.result) > 0 {
			return r, json.Unmarshal(r.result, out)
		}
		return r, nil
	case <-c.done:
		return reply{}, errGone
	case <-t.C:
		return reply{}, fmt.Errorf("the browser did not finish %s within %s", method, timeout)
	case <-ctx.Done():
		return reply{}, context.Cause(ctx)
	}
}

// ---- The console ----

// State is what GET /browser returns.
func (s *Service) State(ctx context.Context) (apitypes.BrowserState, error) {
	out := apitypes.BrowserState{Agents: []apitypes.BrowserAgent{}, Tabs: []apitypes.BrowserTab{}, SiteGrants: []apitypes.BrowserSiteGrant{},
		NativeHost: apitypes.BrowserNativeHost{Browsers: []string{}}}
	if s.StoreURL != "" {
		u := s.StoreURL
		out.StoreURL = &u
	}
	if s.NativeHost != nil {
		out.NativeHost = s.NativeHost()
		if out.NativeHost.Browsers == nil {
			out.NativeHost.Browsers = []string{}
		}
	}
	if s.Folder != "" {
		f := s.Folder
		out.Folder = &f
	}
	if s.Bundled != "" {
		v := s.Bundled
		out.Extension.BundledVersion = &v
	}
	s.mu.Lock()
	if c := s.conn; c != nil {
		version, chrome, at := c.version, c.chrome, c.connectedAt
		out.Extension.Connected, out.Extension.ConnectedAt = true, &at
		if c.source != "" {
			src := c.source
			out.Extension.Source = &src
		}
		if version != "" {
			out.Extension.Version = &version
		}
		if chrome != "" {
			out.Extension.Chrome = &chrome
		}
	}
	for _, t := range s.tabs {
		out.Tabs = append(out.Tabs, apitypes.BrowserTab{TabID: t.ID, Title: t.Title, URL: t.URL, AgentID: t.Owner.AgentID, AgentName: t.Owner.AgentName,
			TaskID: t.Owner.TaskID, TaskNumber: t.Owner.TaskNumber, OpenedAt: t.OpenedAt, HandedOver: t.Handed})
	}
	s.mu.Unlock()
	slices.SortFunc(out.Tabs, func(a, b apitypes.BrowserTab) int {
		if c := b.OpenedAt.Compare(a.OpenedAt); c != 0 {
			return c
		}
		return b.TabID - a.TabID
	})
	agents, err := s.chromeAgents(ctx)
	if err != nil {
		return out, err
	}
	for _, a := range agents {
		out.Agents = append(out.Agents, apitypes.BrowserAgent{AgentID: a.ID, ProjectID: a.ProjectID, Name: a.Name, Runtime: a.runtime.ID})
	}
	grants, err := s.Store.BrowserSiteGrants(ctx)
	if err != nil {
		return out, err
	}
	for _, g := range grants {
		out.SiteGrants = append(out.SiteGrants, apitypes.BrowserSiteGrant{ID: g.ID, AgentID: g.AgentID, AgentName: g.AgentName, Site: g.Site, CreatedAt: g.CreatedAt})
	}
	return out, nil
}

// chromeAgent is an Agent that may use Chrome, with its runtime.
type chromeAgent struct {
	store.ChromeAgent
	runtime agentruntime.Runtime
}

// chromeAgents lists the Agents whose chromeAccess is on and whose runtime can use Chrome, by project then name.
func (s *Service) chromeAgents(ctx context.Context) ([]chromeAgent, error) {
	agents, err := s.Store.ChromeAgents(ctx)
	if err != nil {
		return nil, err
	}
	var out []chromeAgent
	for _, a := range agents {
		if rt := agentruntime.ForProvider(a.ModelProvider); rt.Capabilities.Chrome {
			out = append(out, chromeAgent{ChromeAgent: a, runtime: rt})
		}
	}
	return out, nil
}

// answer answers a request of the extension's popup.
func (s *Service) answer(method string, params json.RawMessage) (any, error) {
	ctx, cancel := context.WithTimeout(context.Background(), s.callTimeout())
	defer cancel()
	switch method {
	case reqAgents:
		agents, err := s.chromeAgents(ctx)
		if err != nil {
			return nil, err
		}
		out := []handAgent{}
		for _, a := range agents {
			out = append(out, handAgent{AgentID: a.ID.String(), Name: a.Name, Project: a.ProjectName, Runtime: a.runtime.Name})
		}
		return map[string]any{"agents": out}, nil
	case reqHandOver:
		var p struct {
			TabID   int    `json:"tabId"`
			AgentID string `json:"agentId"`
			URL     string `json:"url"`
			Title   string `json:"title"`
		}
		if err := json.Unmarshal(params, &p); err != nil {
			return nil, errors.New("The hand-over request cannot be read.")
		}
		return s.handOver(ctx, p.TabID, p.AgentID, p.URL, p.Title)
	}
	return nil, fmt.Errorf("Loop Now does not know the request %q; Loop Now and its extension may be different versions.", method)
}

// handOver makes one of the person's tabs an Agent chat's, as they asked in the extension's popup: an Agent that may
// use Chrome, a web page, a tab no Agent has yet. The answer tells the extension the owner to keep with the tab.
func (s *Service) handOver(ctx context.Context, tabID int, agentID, url, title string) (any, error) {
	id, err := uuid.Parse(agentID)
	var agent *chromeAgent
	if err == nil {
		agents, err := s.chromeAgents(ctx)
		if err != nil {
			return nil, err
		}
		for i := range agents {
			if agents[i].ID == id {
				agent = &agents[i]
			}
		}
	}
	if agent == nil {
		return nil, errors.New("This Agent cannot use Chrome: its \"can use Chrome\" switch is off, or it was deleted.")
	}
	if !strings.HasPrefix(url, "https://") && !strings.HasPrefix(url, "http://") {
		return nil, errors.New("Only web pages (http and https) can be handed to an Agent.")
	}
	owner, err := s.Store.BrowserOwner(ctx, id)
	if err != nil {
		return nil, err
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	if t := s.tabs[tabID]; t != nil {
		return nil, fmt.Errorf("This tab is already %s's.", t.Owner.AgentName)
	}
	if s.tabs == nil {
		s.tabs = map[int]*tab{}
	}
	s.tabs[tabID] = &tab{ID: tabID, Instance: id, Owner: owner, URL: url, Title: title, OpenedAt: time.Now().UTC(), Handed: true}
	s.log().Info("the person handed a tab to an Agent", "agent", id, "tab", tabID)
	return map[string]any{"owner": id.String(), "label": ownerLabel{Agent: owner.AgentName}}, nil
}

// TakeBack gives a tab the person handed over back to them: no Agent's any more, out of the group, still open; the
// Agent's calls on it in progress end.
func (s *Service) TakeBack(ctx context.Context, id int) error {
	s.mu.Lock()
	t, conn := s.tabs[id], s.conn
	if t != nil && t.Handed && conn != nil {
		for f := range s.inflight {
			if f.onTab && f.tab == id && f.instance == t.Instance {
				f.cancel(errTakenBack)
			}
		}
	}
	s.mu.Unlock()
	if t == nil || !t.Handed {
		return apperr.NotFound("Handed-over tab")
	}
	if conn == nil {
		return apperr.Conflict(apperr.CodeBrowserNotConnected, "Loop Now's Chrome extension is not connected, so the tab cannot be taken back from here.")
	}
	if err := conn.call(ctx, s.callTimeout(), methodReleaseTabs, map[string]any{"tabIds": []int{id}}, nil); err != nil {
		return err
	}
	s.forget(id)
	return nil
}

// Stop closes every Agent tab and ends the browser calls in progress ("Stop all"). It returns once the extension has
// said which Agent tabs it has left, and never with a list from before: a browser_stop_unconfirmed error when it did
// not say.
func (s *Service) Stop(ctx context.Context) error {
	s.mu.Lock()
	for f := range s.inflight {
		f.cancel(errStopped)
	}
	conn := s.conn
	s.tabs = map[int]*tab{}
	s.mu.Unlock()
	s.log().Info("the person stopped all browser use")
	if conn == nil {
		return nil
	}
	r, err := conn.exchange(ctx, s.callTimeout(), methodCloseAll, map[string]any{}, nil)
	// Only the extension knows which tabs it closed (lists it sent before may have listed them again; a tab may have
	// been handed over or opened meanwhile), and its answer says which are left. An older extension's says nothing: it
	// sends its list of Agent tabs after every change, closing them too, and Stop answers once the first list after
	// its answer is in. While a page in one of its tabs keeps changing, that list does not come.
	if err == nil && !r.listed {
		err = s.awaitList(ctx, conn, r.lists)
	}
	switch {
	case err == nil:
		return nil
	case errors.Is(err, errGone):
		// It disconnected before saying which tabs it has left: not confirmed. Without the extension, the tabs Loop Now
		// remembered are forgotten (as when none was connected): a list it sent before closing may have listed them
		// again. A newer connection's tabs came with its hello and stay.
		s.mu.Lock()
		if s.conn == nil || s.conn == conn {
			s.tabs = map[int]*tab{}
		}
		s.mu.Unlock()
		s.log().Warn("the extension disconnected before it said which Agent tabs it has left")
		return &apperr.Error{Status: http.StatusBadGateway, Code: apperr.CodeBrowserStopUnconfirmed,
			Message: "Loop Now's Chrome extension disconnected before it said which Agent tabs it has left " +
				"(Chrome closed, or the extension was turned off or reloaded)."}
	case ctx.Err() != nil:
		return err
	case errors.Is(err, errNoList):
		s.log().Warn("the extension sent no list of its tabs after closing them", "waited", s.listWait())
		return &apperr.Error{Status: http.StatusBadGateway, Code: apperr.CodeBrowserStopUnconfirmed,
			Message: fmt.Sprintf("Loop Now's Chrome extension closed the Agent tabs but sent no list of the tabs it has left within %s: "+
				"this older version (before 0.3.1) sends it only once its tabs stop changing for a moment, and a page in one of them keeps changing. "+
				"The list of tabs follows when it does; update the extension to have Stop all answer at once.", s.listWait())}
	default:
		s.log().Warn("the extension did not close the Agent tabs", "err", err)
		return &apperr.Error{Status: http.StatusBadGateway, Code: apperr.CodeBrowserStopUnconfirmed,
			Message: "Loop Now's Chrome extension did not say it closed the Agent tabs: " + err.Error()}
	}
}

// CloseTab closes one Agent tab for the person.
func (s *Service) CloseTab(ctx context.Context, id int) error {
	s.mu.Lock()
	t, conn := s.tabs[id], s.conn
	s.mu.Unlock()
	if t == nil {
		return apperr.NotFound("Tab")
	}
	if conn == nil {
		return apperr.Conflict(apperr.CodeBrowserNotConnected, "Loop Now's Chrome extension is not connected, so the tab cannot be closed from here.")
	}
	if err := conn.call(ctx, s.callTimeout(), methodCloseTabs, map[string]any{"tabIds": []int{id}}, nil); err != nil {
		return err
	}
	s.forget(id)
	return nil
}

// RevokeGrant revokes "Allow on this site".
func (s *Service) RevokeGrant(ctx context.Context, id uuid.UUID) error {
	return s.Store.RevokeBrowserSiteGrant(ctx, id)
}

// RevealFolder shows the extension folder in the file manager.
func (s *Service) RevealFolder() error {
	if s.Folder == "" || s.Reveal == nil {
		return apperr.NotFound("Extension folder")
	}
	return s.Reveal(s.Folder)
}

// Release closes the tabs of an instance, or of every instance of an Agent, and ends their calls in progress: a
// task's instance is released when the task ends, an Agent when it is deleted. It returns at once.
func (s *Service) Release(id uuid.UUID) {
	s.mu.Lock()
	for f := range s.inflight {
		if f.instance == id || f.agent == id {
			f.cancel(errStopped)
		}
	}
	var ids, handed []int
	for tid, t := range s.tabs {
		if t.Instance == id || t.Owner.AgentID == id {
			if t.Handed {
				handed = append(handed, tid)
			} else {
				ids = append(ids, tid)
			}
			delete(s.tabs, tid)
		}
	}
	conn := s.conn
	s.mu.Unlock()
	if len(ids)+len(handed) == 0 || conn == nil {
		return
	}
	slices.Sort(ids)
	slices.Sort(handed)
	go func() {
		ctx, cancel := context.WithTimeout(context.Background(), s.callTimeout())
		defer cancel()
		// A list of tabs the extension sent before it closed them may list them again meanwhile: once it answered, they are
		// forgotten for good.
		if len(ids) > 0 {
			if err := conn.call(ctx, s.callTimeout(), methodCloseTabs, map[string]any{"tabIds": ids}, nil); err != nil {
				s.log().Warn("the extension did not close the tabs of an instance that ended", "instance", id, "err", err)
			} else {
				s.forget(ids...)
				s.log().Info("closed the browser tabs of an instance that ended", "instance", id, "tabs", ids)
			}
		}
		if len(handed) > 0 {
			if err := conn.call(ctx, s.callTimeout(), methodReleaseTabs, map[string]any{"tabIds": handed}, nil); err != nil {
				s.log().Warn("the extension did not give back the handed tabs of an Agent that was deleted", "agent", id, "err", err)
			} else {
				s.forget(handed...)
			}
		}
	}()
}
