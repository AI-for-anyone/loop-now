package local

import (
	"context"
	"encoding/json"
	"fmt"
	"strings"

	"github.com/google/uuid"

	authhelper "loop-now/auth-helper"

	"loop-now/internal/server/executor"
	"loop-now/internal/server/executor/local/pirpc"
)

// Pi has no permission prompts of its own: in the modes other than Full access the platform loads its permission gate
// (auth-helper/pi-permission-gate.mjs) with -e, which asks before Pi runs a tool through an RPC extension dialog that
// becomes a permission request here. The gate is loaded with the person's own configuration too; their extensions load
// after it and are not bound by its answers (the console says so).

// piGate is what a Pi start in mode adds for the gate: its -e argument, its environment and the dialog title it uses;
// all empty in Full access.
type piGate struct {
	args   []string
	env    []string
	marker string
}

// piPermissionGate checks the installed gate and makes the settings of one start: the mode and a new nonce, so the
// gate's dialogs cannot be mistaken for another extension's.
func (e *Executor) piPermissionGate(mode string) (piGate, error) {
	if mode == executor.ModeFull {
		return piGate{}, nil
	}
	if !authhelper.ValidatePermissionGateEntry(e.o.PiPermissionGateExtension) {
		return piGate{}, fail(executor.ErrPiStartFailed, "Loop Now's permission extension for Pi is not available, so Pi cannot ask before acting. Use Full access, or reinstall Loop Now.")
	}
	nonce := uuid.NewString()
	return piGate{
		args:   []string{"-e", e.o.PiPermissionGateExtension},
		env:    []string{"LOOP_NOW_PERMISSION_MODE=" + mode, "LOOP_NOW_PERMISSION_NONCE=" + nonce},
		marker: pirpc.PermissionMarkerPrefix + nonce,
	}, nil
}

// piRejected is what Pi's model is told when the person rejects without a reason.
const piRejected = "The person did not allow this. Do not try it another way; say what you needed it for."

// piPermissions answers the gate of p's Pi: each request is a permission request of the run p is replying to; a
// model review in auto is logged and its usage counted in the run.
func (pd piDriver) piPermissions(p *proc) pirpc.Permissions {
	return pirpc.Permissions{
		Ask: func(ctx context.Context, r pirpc.PermissionRequest) pirpc.PermissionAnswer {
			kind, title, detail := piToolRequest(r)
			p.log.Info("Pi asks for permission", "tool", r.ToolName, "why", r.Why, "detail", r.Detail)
			a := pd.e.askPermission(ctx, p, kind, title, detail, commandOf(kind, detail))
			if a.Approved {
				return pirpc.PermissionAnswer{Approved: true}
			}
			msg := strings.TrimSpace(a.Reason)
			if msg == "" {
				msg = piRejected
			}
			return pirpc.PermissionAnswer{Reason: msg}
		},
		Reviewed: func(r pirpc.Review, inTurn bool) {
			p.log.Info("Pi permission review", "verdict", r.Verdict, "provider", r.Provider, "model", r.Model)
			piObserver{e: pd.e, p: p}.Usage(r.Usage, inTurn)
		},
	}
}

// piToolRequest is how a gate request is shown: bash and powershell are a command (its command line), edit and write a
// file change (the file, and the change as lines removed and added), anything else a tool (its input, as indented
// JSON).
func piToolRequest(r pirpc.PermissionRequest) (kind, title, detail string) {
	var in struct {
		Command string  `json:"command"`
		Path    string  `json:"path"`
		Content *string `json:"content"`
		Edits   []struct {
			OldText *string `json:"oldText"`
			NewText *string `json:"newText"`
		} `json:"edits"`
	}
	_ = json.Unmarshal(r.Input, &in)
	pretty := executor.PrettyJSON(r.Input)
	switch r.ToolName {
	case "bash", "powershell":
		return executor.PermissionCommand, "Run " + firstLine(in.Command), in.Command
	case "write":
		if in.Content == nil {
			return executor.PermissionFileChange, "Write " + in.Path, pretty
		}
		var d executor.ChangeDetail
		d.File(in.Path)
		if *in.Content == "" {
			d.Note("Empty file")
		}
		d.Added(*in.Content)
		return executor.PermissionFileChange, "Write " + in.Path, d.String()
	case "edit":
		var d executor.ChangeDetail
		d.File(in.Path)
		for i, e := range in.Edits {
			if e.OldText == nil || e.NewText == nil {
				return executor.PermissionFileChange, "Edit " + in.Path, pretty
			}
			if len(in.Edits) > 1 {
				d.Part(fmt.Sprintf("Edit %d of %d", i+1, len(in.Edits)))
			}
			d.Diff(*e.OldText, *e.NewText)
		}
		if len(in.Edits) == 0 {
			return executor.PermissionFileChange, "Edit " + in.Path, pretty
		}
		return executor.PermissionFileChange, "Edit " + in.Path, d.String()
	case "read", "grep", "find", "ls":
		if in.Path != "" {
			return executor.PermissionTool, strings.ToUpper(r.ToolName[:1]) + r.ToolName[1:] + " " + in.Path, pretty
		}
	}
	return executor.PermissionTool, r.ToolName, pretty
}
