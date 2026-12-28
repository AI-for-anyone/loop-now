package agentactivity

import (
	"strings"

	"loop-now/internal/server/executor"
	"loop-now/internal/server/toolcommand"
)

// ApprovalLine is what a permission request asks for: the command itself, or the request's title. A command or an
// address with credentials is hidden, as in the run record; detail, the whole command, is looked at too, for a title
// that was cut inside one.
func ApprovalLine(kind, title, detail string) string {
	switch kind {
	case executor.PermissionCommand, executor.PermissionNetwork:
		if toolcommand.Display(detail) == toolcommand.Hidden || toolcommand.Display(title) == toolcommand.Hidden {
			return toolcommand.Hidden
		}
		if kind == executor.PermissionCommand {
			title = strings.TrimPrefix(title, "Run ")
		}
	case executor.PermissionTool, executor.PermissionOther:
		title = toolcommand.Query(title)
	}
	return PlainLine(title)
}
