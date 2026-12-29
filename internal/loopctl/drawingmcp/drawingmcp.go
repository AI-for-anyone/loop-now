// Package drawingmcp is `loopctl drawing mcp`: the stdio MCP server that gives an Agent's CLI Loop Now's drawing tools
// (internal/drawingtools). Each call goes through the Agent API (POST /drawings/actions) with the Agent's own identity,
// so the server decides which drawings the Agent sees.
package drawingmcp

import (
	"context"
	"io"

	"loop-now/internal/drawingtools"
	"loop-now/internal/loopctl/toolmcp"
)

// Tools are the drawing tools. They have no instructions: the platform prompt says how to draw (its section
// "Drawings"), and an Agent would pay for the same words twice on every turn.
func Tools() toolmcp.Tools {
	return toolmcp.Tools{Name: drawingtools.ServerName, Title: "Loop Now drawings", List: drawingtools.MCPList(),
		Has:  func(name string) bool { _, ok := drawingtools.Lookup(name); return ok },
		Path: []string{"drawings", "actions"}, Noun: "drawing", Subject: "the drawings"}
}

// Main runs `loopctl drawing mcp` and returns its exit code.
func Main(ctx context.Context, in io.Reader, out, errOut io.Writer, getenv func(string) string, version, goos, goarch string) int {
	return toolmcp.Main(ctx, in, out, errOut, getenv, version, goos, goarch, Tools())
}
