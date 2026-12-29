package commands

import (
	"context"
	"encoding/json"
	"net/http"
	"unicode/utf8"

	"loop-now/internal/loopctl/cli"
	"loop-now/internal/loopctl/conn"
	"loop-now/internal/loopctl/output"
)

func addProgress(r *cli.Registry) {
	r.Add(&cli.Command{
		Path: []string{"progress", "get"}, Identities: []cli.Identity{cli.IdentityAgent}, Network: true,
		Summary: "For the current project Manager: show what the project's progress drawing says, with the notes others wrote on it",
		Retry:   true, Output: "ProgressBoard",
		Run: func(ctx context.Context, inv *cli.Invocation) (any, error) {
			return get(ctx, inv, nil, "progress")
		},
	})
	r.Add(&cli.Command{
		Path: []string{"progress", "set"}, Identities: []cli.Identity{cli.IdentityAgent}, Network: true, Stdin: true,
		Summary: "For the current project Manager: change words, rows, columns and planned cards of the project's progress drawing; what is not named stays; one wrong field and nothing is changed",
		Flags:   []cli.Flag{{Name: "from-file", Type: cli.TypePathOrStdin, Required: true, Description: "ProgressChange JSON file; - reads standard input"}},
		Output:  "ProgressResult",
		Run: func(ctx context.Context, inv *cli.Invocation) (any, error) {
			b, err := readInput(inv, "from-file")
			if err != nil {
				return nil, err
			}
			var change map[string]json.RawMessage
			if !utf8.Valid(b) || json.Unmarshal(b, &change) != nil || change == nil {
				return nil, output.Errorf(output.CodeInvalidArgument, "--from-file must contain one UTF-8 JSON object.")
			}
			return call(ctx, inv, conn.Request{Method: http.MethodPatch, Path: []string{"progress"}, Body: b, ContentType: "application/json"})
		},
	})
}
