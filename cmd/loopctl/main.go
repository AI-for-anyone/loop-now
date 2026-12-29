// loopctl is the Loop Now command line entry point, shared by Agents on the platform and external Agents; each call
// writes exactly one JSON object to standard output.
package main

import (
	"context"
	"io"
	"os"
	"runtime"

	"loop-now/internal/buildinfo"
	"loop-now/internal/loopctl/browsermcp"
	"loop-now/internal/loopctl/cli"
	"loop-now/internal/loopctl/commands"
	"loop-now/internal/loopctl/drawingmcp"
)

func main() {
	// `loopctl browser mcp` and `loopctl drawing mcp` are the stdio MCP servers a CLI starts for an Agent's browser and
	// drawing tools: they speak JSON-RPC on standard output instead of writing one JSON object, so they are not commands
	// of the table.
	if len(os.Args) == 3 && os.Args[2] == "mcp" {
		serve := map[string]func(context.Context, io.Reader, io.Writer, io.Writer, func(string) string, string, string, string) int{
			"browser": browsermcp.Main, "drawing": drawingmcp.Main}[os.Args[1]]
		if serve != nil {
			os.Exit(serve(context.Background(), os.Stdin, os.Stdout, os.Stderr, os.Getenv, buildinfo.Version(), runtime.GOOS, runtime.GOARCH))
		}
	}
	os.Exit(cli.Run(context.Background(), commands.Registry(), os.Args[1:], cli.OSSystem(buildinfo.Version())))
}
