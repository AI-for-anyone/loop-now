package conversation_test

import (
	"context"
	"slices"
	"strings"
	"testing"

	"loop-now/internal/server/conversation"
	"loop-now/internal/server/executor"
)

func ptr(s string) *string { return &s }

// claudeList is a Claude Code list: a command with a hint, a Skill, and names Loop Now's own commands take.
func claudeList() []executor.RuntimeCommand {
	return []executor.RuntimeCommand{
		{Name: "review", Hint: "[target]", Origin: "builtin", Description: ptr("Review a change")},
		{Name: "probe-skill", Skill: true, Origin: "project"},
		{Name: "compact", Origin: "builtin"},
		{Name: "new", Origin: "project"},
	}
}

// A command or Skill the Agent's CLI listed goes to it exactly as typed, without the run ID line, and the run records
// its name; a /word it did not list is an ordinary message, and /pi: is Pi's alone.
func TestCLICommandSentAsTyped(t *testing.T) {
	e := newEnv(t)
	e.switchModel("claude-code", "sonnet")
	e.ex.list(e.agent, "claude-code", claudeList()...)
	e.mustSend("/review src/a.go", "")
	e.waitStarted("/review src/a.go")
	e.waitIdle()
	e.mustSend("  /probe-skill now", "")
	e.waitStarted("/probe-skill now")
	e.waitIdle()
	e.mustSend("/unlisted x", "")
	e.waitStarted("/unlisted x")
	e.waitIdle()
	e.mustSend("/pi:review x", "")
	e.waitStarted("/pi:review x")
	e.waitIdle()
	h := e.history()
	if len(h) != 8 {
		t.Fatalf("history: %+v", h)
	}
	if h[0].Text != "/review src/a.go" || h[1].Run.PiCommand == nil || h[1].Run.PiCommand.Name != "review" || h[1].Text != "Reply: /review src/a.go" {
		t.Fatalf("command: %+v %+v", h[0], h[1].Run)
	}
	if h[2].Text != "  /probe-skill now" || h[3].Run.PiCommand == nil || h[3].Run.PiCommand.Name != "probe-skill" {
		t.Fatalf("Skill: %+v %+v", h[2], h[3].Run)
	}
	if h[5].Run.PiCommand != nil || h[7].Run.PiCommand != nil {
		t.Fatalf("not commands: %+v %+v", h[5].Run, h[7].Run)
	}
	if got := strings.Join(e.ex.commandsSent, " "); got != "review probe-skill" {
		t.Fatalf("commands sent: %s", got)
	}
}

// A list another runtime reported is not the Agent's any more: after a change of runtime nothing in it is a command.
// Codex takes its Skills with a dollar sign, and gets the Skill's path with it.
func TestCLICommandOfCurrentRuntimeOnly(t *testing.T) {
	e := newEnv(t)
	e.switchModel("codex-cli", "gpt")
	e.ex.list(e.agent, "claude-code", claudeList()...)
	e.mustSend("/review x", "")
	e.waitStarted("/review x")
	e.waitIdle()
	e.ex.list(e.agent, "codex", executor.RuntimeCommand{Name: "imagegen", Skill: true, Dollar: true, Path: "/skills/imagegen/SKILL.md"})
	e.mustSend("$imagegen a cat", "")
	e.waitStarted("$imagegen a cat")
	e.waitIdle()
	e.mustSend("/imagegen a cat", "")
	e.waitStarted("/imagegen a cat")
	e.waitIdle()
	if got := strings.Join(e.ex.commandsSent, " "); got != "imagegen" {
		t.Fatalf("commands sent: %s", got)
	}
}

// After a change of runtime the saved conversation goes with the next ordinary message: a command sent first goes
// without it, and the message after it carries it.
func TestCLICommandLeavesTheHandoffForTheNextMessage(t *testing.T) {
	e := newEnv(t)
	e.ex.sessions = e.st
	e.turnTo("remember the word apple")
	e.switchModel("claude-code", "sonnet")
	e.ex.list(e.agent, "claude-code", claudeList()...)
	e.mustSend("/review", "")
	e.waitStarted("/review")
	e.waitIdle()
	if got := e.turnTo("what was the word?"); !strings.Contains(got, "<conversation-handoff>") || !strings.Contains(got, "remember the word apple") {
		t.Fatalf("the next message carries the conversation: %q", got)
	}
}

// The menu: Loop Now's commands first, then the CLI's commands and Skills in their groups, without the names Loop Now's
// own take; /compact on an ACP agent works only when it advertised its own.
func TestMenuGroups(t *testing.T) {
	e := newEnv(t)
	ctx := context.Background()
	e.switchModel("claude-code", "sonnet")
	e.ex.list(e.agent, "claude-code", claudeList()...)
	m, err := e.svc.Menu(ctx, e.agent)
	if err != nil {
		t.Fatal(err)
	}
	var got []string
	for _, c := range m.Commands {
		got = append(got, c.Group+":"+c.Invocation+":"+c.Hint+":"+c.Origin)
	}
	want := []string{"platform:/session::loop_now", "platform:/new::loop_now", "platform:/compact:[instructions]:loop_now", "platform:/reload::loop_now",
		"platform:/copy::loop_now", "platform:/export:[html|jsonl]:loop_now", "platform:/resume:[session-id]:loop_now",
		"runtime:/review:[target]:builtin", "skill:/probe-skill::project"}
	if !slices.Equal(got, want) || m.CapturedAt == nil || m.Runtime != "claude-code" {
		t.Fatalf("menu:\n%v\nwant\n%v", got, want)
	}
	if c := m.Commands[7]; c.Text == nil || *c.Text != "Review a change" || c.Description != nil || !c.Available {
		t.Fatalf("CLI command: %+v", c)
	}
	compact := func() conversation.MenuCommand {
		m, err := e.svc.Menu(ctx, e.agent)
		if err != nil {
			t.Fatal(err)
		}
		return m.Commands[2]
	}
	if c := compact(); c.UnavailableReason != "session_none" {
		t.Fatalf("Claude Code compacts once there is a session: %+v", c)
	}
	e.switchModel("antigravity-cli", "gemini")
	if c := compact(); c.UnavailableReason != "runtime_unsupported" {
		t.Fatalf("nothing advertised: %+v", c)
	}
	if err := e.svc.RequireCommand(ctx, e.agent, "compact"); err == nil || !strings.Contains(err.Error(), "does not offer /compact") {
		t.Fatalf("compact refused: %v", err)
	}
	e.ex.list(e.agent, "antigravity", executor.RuntimeCommand{Name: "compact"}, executor.RuntimeCommand{Name: "plan"})
	if c := compact(); c.UnavailableReason != "session_none" {
		t.Fatalf("advertised: %+v", c)
	}
	if err := e.svc.RequireCommand(ctx, e.agent, "compact"); err != nil {
		t.Fatalf("compact allowed: %v", err)
	}
}
