package main

import (
	"fmt"
	"io"

	"loop-now/internal/server/admincli"
	"loop-now/internal/server/config"
)

// Exit codes of route: 0 for help, 2 for an argument loop-server does not know (the same usage-error code as the
// admin subcommands).
const (
	exitHelp  = 0
	exitUsage = 2
)

// route decides what loop-server does with its arguments (os.Args without the program name), before anything reads
// the configuration or opens a file, a port or the data folder. start is true only for no arguments: the caller then
// starts the server. Otherwise loop-server exits with code: a help request prints the usage, an admin subcommand
// runs through admin, and anything else is a usage error.
func route(args []string, stdout, stderr io.Writer, admin func([]string) int) (code int, start bool) {
	if len(args) == 0 {
		return 0, true
	}
	switch arg := args[0]; {
	case arg == "-h" || arg == "--help" || arg == "-help" || arg == "help":
		writeUsage(stdout)
		return exitHelp, false
	case admincli.IsCommand(arg):
		return admin(args), false
	default:
		fmt.Fprintf(stderr, "loop-server: unknown argument %q; the server takes no flags (configure it with environment variables).\n\n", arg)
		writeUsage(stderr)
		return exitUsage, false
	}
}

func writeUsage(w io.Writer) {
	fmt.Fprint(w, `loop-server is the Loop Now server. With no arguments it starts the server (the API and the console);
the admin subcommands below work on the data folder without starting it.

Usage:
  loop-server                      Start the server
  loop-server help                 Print this help (also -h, -help, --help)
`+admincli.CommandUsage+`
Configuration comes from environment variables, see internal/server/config. The ones most people need:
`)
	for _, v := range [][2]string{
		{config.EnvDataDir, "Data folder with the databases (default: .loop_now under HOME)"},
		{config.EnvWorkRoot, "Work root for Agent folders, task worktrees and tools (default: " + config.DefaultWorkRoot() + ")"},
		{config.EnvListenAddr, "host:port to listen on (default: " + config.DefaultListenAddr + ")"},
	} {
		fmt.Fprintf(w, "  %-22s %s\n", v[0], v[1])
	}
}
