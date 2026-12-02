// loopctl is the Loop Now command line entry point, shared by Agents on the platform and external Agents; each call
// writes exactly one JSON object to standard output.
package main

import (
	"context"
	"os"
	"runtime"

	"loop-now/internal/buildinfo"
	"loop-now/internal/loopctl/browsermcp"
	"loop-now/internal/loopctl/cli"
	"loop-now/internal/loopctl/commands"
)

func main() {
	// `loopctl browser mcp` is the stdio MCP server a CLI starts for an Agent's browser tools: it speaks JSON-RPC on
	// standard output instead of writing one JSON object, so it is not a command of the table.
	if len(os.Args) == 3 && os.Args[1] == "browser" && os.Args[2] == "mcp" {
		os.Exit(browsermcp.Main(context.Background(), os.Stdin, os.Stdout, os.Stderr, os.Getenv, buildinfo.Version(), runtime.GOOS, runtime.GOARCH))
	}
	os.Exit(cli.Run(context.Background(), commands.Registry(), os.Args[1:], cli.OSSystem(buildinfo.Version())))
}
