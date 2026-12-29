package local

import (
	"strings"

	"github.com/google/uuid"

	"loop-now/internal/browsertools"
	"loop-now/internal/server/agentconfig"
	"loop-now/internal/server/browser"
)

// browserPrompt is the platform prompt's Browser section for an Agent given the browser tools ("" for any other): that
// it has the person's Chrome and its own tabs, the tools by name (some CLIs find an MCP server's tools only when told
// their names), and when to ask the person to hand a tab over.
func (e *Executor) browserPrompt(snap agentconfig.Snapshot) string {
	if !e.hasToolServer(snap, browsertools.ServerName) {
		return ""
	}
	names := make([]string, 0, len(browsertools.List()))
	for _, t := range browsertools.List() {
		names = append(names, t.Name)
	}
	return "## Browser\n\n" +
		"- You can use the person's own Chrome, where they are signed in to their sites, through Loop Now's browser tools (the MCP server " + browsertools.ServerName + ": " +
		strings.Join(names, ", ") + "; your CLI may show them with the server's name in front). Use them for anything on the web instead of saying you cannot browse; " +
		"the person may be asked to allow opening a site, clicking, typing, pressing keys, uploading files and closing a tab. " +
		"To upload files to a page, use upload_file; never click an upload button to pick files (no system window opens for you).\n" +
		"- You work only in the tabs you open, which sit in the shared \"Loop Now\" tab group; close them when you are done. You cannot see the person's other tabs: " +
		"when you need a page they already have open (one behind their sign-in, or in the middle of something), ask them to hand that tab over to you with the Loop Now button in Chrome's toolbar, then find it with tabs_list.\n"
}

// BrowserCaller implements browser.Callers: what the live process of an instance runs as.
func (e *Executor) BrowserCaller(instance uuid.UUID) (browser.Caller, bool) {
	e.mu.Lock()
	p, r := e.procs[instance], e.runs[instance]
	e.mu.Unlock()
	if p == nil {
		return browser.Caller{}, false
	}
	c := browser.Caller{Mode: p.mode, Runtime: p.drv.runtime(), Chrome: serverIn(p.toolServers, browsertools.ServerName),
		OpenToolCall: func(tool string) string { return p.openTools.find(browsertools.ServerName, tool) }}
	if cur := p.curRun.Load(); cur != nil {
		c.RunID = *cur
		if r != nil && r.id == *cur {
			c.Done = r.done
		}
	}
	return c, true
}
