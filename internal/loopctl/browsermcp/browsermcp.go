// Package browsermcp is `loopctl browser mcp`: the stdio MCP server that gives an Agent's CLI Loop Now's browser tools
// (internal/browsertools). Each call goes through the Agent API (POST /browser/actions) with the Agent's own identity,
// so the server checks the Agent's tabs and asks the person.
package browsermcp

import (
	"context"
	"io"

	"loop-now/internal/browsertools"
	"loop-now/internal/loopctl/toolmcp"
)

const instructions = "Loop Now's browser tools act in the person's own Chrome, where they are signed in to their sites, so you act as them. " +
	"You can use only the tabs you open (tabs_create); they sit in the shared \"Loop Now\" tab group. Read a page with read_page to get element refs, " +
	"then click or type with them. To upload files, use upload_file: never click an upload button to pick files (no system window opens for you). " +
	"The person may be asked to allow opening a site, clicking, typing, pressing keys, uploading files and closing a tab. " +
	"Close your tabs when you are done."

// Tools are the browser tools.
func Tools() toolmcp.Tools {
	return toolmcp.Tools{Name: browsertools.ServerName, Title: "Loop Now browser", Instructions: instructions, List: browsertools.MCPList(),
		Has:  func(name string) bool { _, ok := browsertools.Lookup(name); return ok },
		Path: []string{"browser", "actions"}, Noun: "browser", Subject: "the browser"}
}

// Main runs `loopctl browser mcp` and returns its exit code.
func Main(ctx context.Context, in io.Reader, out, errOut io.Writer, getenv func(string) string, version, goos, goarch string) int {
	return toolmcp.Main(ctx, in, out, errOut, getenv, version, goos, goarch, Tools())
}
