package conversation_test

import (
	"context"
	"slices"
	"strings"
	"testing"
	"time"

	"loop-now/internal/server/conversation"
	"loop-now/internal/server/executor"
	"loop-now/internal/server/store"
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
	// Before an ACP agent has advertised anything (it does once a session opens), /compact is not said to be
	// unsupported: it waits for a session like on the other runtimes, and the agent decides when it runs.
	e.switchModel("antigravity-cli", "gemini")
	if c := compact(); c.UnavailableReason != "session_none" {
		t.Fatalf("nothing advertised yet: %+v", c)
	}
	if err := e.st.RecordSessionFile(ctx, e.agent, "agy-session"); err != nil {
		t.Fatal(err)
	}
	if c := compact(); !c.Available {
		t.Fatalf("nothing advertised yet, with a session: %+v", c)
	}
	if err := e.svc.RequireCommand(ctx, e.agent, "compact"); err != nil {
		t.Fatalf("compact allowed before a list: %v", err)
	}
	// Once it has advertised, its list decides.
	e.ex.list(e.agent, "antigravity", executor.RuntimeCommand{Name: "plan"})
	if c := compact(); c.UnavailableReason != "runtime_unsupported" {
		t.Fatalf("advertised without compact: %+v", c)
	}
	if err := e.svc.RequireCommand(ctx, e.agent, "compact"); err == nil || !strings.Contains(err.Error(), "does not offer /compact") {
		t.Fatalf("compact refused: %v", err)
	}
	e.ex.list(e.agent, "antigravity", executor.RuntimeCommand{Name: "compact"}, executor.RuntimeCommand{Name: "plan"})
	if c := compact(); !c.Available {
		t.Fatalf("advertised: %+v", c)
	}
	if err := e.svc.RequireCommand(ctx, e.agent, "compact"); err != nil {
		t.Fatalf("compact allowed: %v", err)
	}
	// A list from before a change that restarts the agent is not its list any more: as before a list.
	on := true
	if _, err := e.st.UpdateAgent(ctx, e.agent, store.AgentPatch{UseLocalConfig: &on}); err != nil {
		t.Fatal(err)
	}
	e.ex.list(e.agent, "antigravity", executor.RuntimeCommand{Name: "plan"})
	if _, err := e.st.UpdateAgent(ctx, e.agent, store.AgentPatch{UseLocalConfig: new(bool)}); err != nil {
		t.Fatal(err)
	}
	if c := compact(); !c.Available {
		t.Fatalf("list from earlier settings: %+v", c)
	}
}

// After a change of the Agent's settings that restarts its CLI (here: its own CLI configuration turned on), the list
// the CLI reported before is from earlier settings: the menu leaves it out (until the CLI reports again), and a /name
// typed then goes to the CLI as typed for it to run, also one the old list does not have (the CLI's new list comes with
// that run). Words that are not a name (a path) stay messages, and so do the names Loop Now's own commands take.
func TestCLICommandAfterSettingsChange(t *testing.T) {
	e := newEnv(t)
	ctx := context.Background()
	e.switchModel("claude-code", "sonnet")
	e.ex.list(e.agent, "claude-code", claudeList()...)
	on := true
	if _, err := e.st.UpdateAgent(ctx, e.agent, store.AgentPatch{UseLocalConfig: &on}); err != nil {
		t.Fatal(err)
	}
	m, err := e.svc.Menu(ctx, e.agent)
	if err != nil {
		t.Fatal(err)
	}
	if m.CapturedAt != nil || len(m.Commands) != 7 {
		t.Fatalf("the menu leaves out a list from earlier settings: %+v", m)
	}
	for _, text := range []string{"/greet Ann", "/review x", "/tmp/notes.md what is in it", "/tmp/"} {
		e.mustSend(text, "")
		e.waitStarted(text)
		e.waitIdle()
	}
	if got := strings.Join(e.ex.commandsSent, " "); got != "greet review" {
		t.Fatalf("commands sent: %s", got)
	}
	h := e.history()
	if h[1].Run.PiCommand == nil || h[1].Run.PiCommand.Name != "greet" || h[1].Text != "Reply: /greet Ann" || h[5].Run.PiCommand != nil || h[7].Run.PiCommand != nil {
		t.Fatalf("history: %+v %+v %+v", h[1].Run, h[5].Run, h[7].Run)
	}
	// The CLI reports its list again with the new settings: the menu shows it, and it decides again.
	e.ex.list(e.agent, "claude-code", append(claudeList(), executor.RuntimeCommand{Name: "greet", Origin: "user"})...)
	if m, err := e.svc.Menu(ctx, e.agent); err != nil || m.CapturedAt == nil || len(m.Commands) != 10 {
		t.Fatalf("the new list: %+v %v", m, err)
	}
	e.mustSend("/unlisted x", "")
	e.waitStarted("/unlisted x")
	e.waitIdle()
	if got := strings.Join(e.ex.commandsSent, " "); got != "greet review" {
		t.Fatalf("a name the current list does not have is a message: %s", got)
	}
}

// Before the CLI has reported a list for the Agent, a /name goes to a CLI that runs typed commands as typed; Codex
// takes its Skills only from a list, so there it stays a message. A list from earlier settings still names Codex's
// Skills.
func TestCLICommandBeforeAList(t *testing.T) {
	e := newEnv(t)
	e.switchModel("claude-code", "sonnet")
	e.mustSend("/greet Ann", "")
	e.waitStarted("/greet Ann")
	e.waitIdle()
	if got := strings.Join(e.ex.commandsSent, " "); got != "greet" {
		t.Fatalf("Claude Code: %s", got)
	}
	c := newEnv(t)
	ctx := context.Background()
	c.switchModel("codex-cli", "gpt")
	c.mustSend("/greet Ann", "")
	c.waitStarted("/greet Ann")
	c.waitIdle()
	c.ex.list(c.agent, "codex", executor.RuntimeCommand{Name: "imagegen", Skill: true, Dollar: true, Path: "/skills/imagegen/SKILL.md"})
	on := true
	if _, err := c.st.UpdateAgent(ctx, c.agent, store.AgentPatch{UseLocalConfig: &on}); err != nil {
		t.Fatal(err)
	}
	c.mustSend("$imagegen a cat", "")
	c.waitStarted("$imagegen a cat")
	c.waitIdle()
	if got := strings.Join(c.ex.commandsSent, " "); got != "imagegen" {
		t.Fatalf("Codex: %s", got)
	}
}

// The console reads the menu again on session.updated: it is pushed when a change of the Agent's settings leaves the
// CLI's list behind, and again when the CLI reports its list with the new settings.
func TestSessionUpdatedWhenTheListChanges(t *testing.T) {
	e := newEnv(t)
	ctx := context.Background()
	e.switchModel("claude-code", "sonnet")
	e.ex.list(e.agent, "claude-code", claudeList()...)
	e.svc.EmitAgentStatus(e.agent)
	waitUpdates := func(n int, what string) {
		t.Helper()
		for deadline := time.Now().Add(5 * time.Second); len(e.sessionUpdates()) < n; time.Sleep(20 * time.Millisecond) {
			if time.Now().After(deadline) {
				t.Fatalf("%s: %+v", what, e.sessionUpdates())
			}
		}
	}
	waitUpdates(1, "first push")
	time.Sleep(200 * time.Millisecond)
	before := len(e.sessionUpdates())
	on := true
	if _, err := e.st.UpdateAgent(ctx, e.agent, store.AgentPatch{UseLocalConfig: &on}); err != nil {
		t.Fatal(err)
	}
	e.svc.EmitAgentStatus(e.agent) // as agentconfig does after a change
	waitUpdates(before+1, "after the settings change")
	e.ex.list(e.agent, "claude-code", claudeList()...)
	e.svc.EmitAgentStatus(e.agent)
	waitUpdates(before+2, "after the new list")
	time.Sleep(200 * time.Millisecond)
	e.svc.EmitAgentStatus(e.agent)
	time.Sleep(200 * time.Millisecond)
	if n := len(e.sessionUpdates()); n != before+2 {
		t.Fatalf("nothing more without a change: %+v", e.sessionUpdates()[before:])
	}
}

// A list saved before lists carried a restart version (a Loop Now update) counts until the Agent's settings change:
// after turning the person's own CLI configuration on, the menu leaves it out and /greet goes to the CLI as typed;
// after turning it off, the old list with the person's /greet is left out of the menu too. A list read after the last
// change still counts.
func TestCLICommandOldListAfterSettingsChange(t *testing.T) {
	ctx := context.Background()
	menuCLI := func(e *env) (bool, int) {
		t.Helper()
		m, err := e.svc.Menu(ctx, e.agent)
		if err != nil {
			t.Fatal(err)
		}
		return m.CapturedAt != nil, len(m.Commands)
	}
	setLocal := func(e *env, on bool) {
		t.Helper()
		time.Sleep(5 * time.Millisecond) // the change comes after the list was read
		if _, err := e.st.UpdateAgent(ctx, e.agent, store.AgentPatch{UseLocalConfig: &on}); err != nil {
			t.Fatal(err)
		}
	}

	on := newEnv(t)
	on.switchModel("claude-code", "sonnet")
	time.Sleep(5 * time.Millisecond)
	on.ex.listOld(on.agent, "claude-code", time.Now(), claudeList()...)
	if listed, n := menuCLI(on); !listed || n != 9 {
		t.Fatalf("an old list read after the last change counts: %v %d", listed, n)
	}
	setLocal(on, true)
	if listed, n := menuCLI(on); listed || n != 7 {
		t.Fatalf("turned on: the old list is left out: %v %d", listed, n)
	}
	on.mustSend("/greet Ann", "")
	on.waitStarted("/greet Ann")
	on.waitIdle()
	if got := strings.Join(on.ex.commandsSent, " "); got != "greet" {
		t.Fatalf("turned on: /greet goes as typed: %s", got)
	}

	off := newEnv(t)
	off.switchModel("claude-code", "sonnet")
	setLocal(off, true)
	time.Sleep(5 * time.Millisecond)
	off.ex.listOld(off.agent, "claude-code", time.Now(), append(claudeList(), executor.RuntimeCommand{Name: "greet", Origin: "user"})...)
	if listed, n := menuCLI(off); !listed || n != 10 {
		t.Fatalf("the old list with /greet: %v %d", listed, n)
	}
	setLocal(off, false)
	if listed, n := menuCLI(off); listed || n != 7 {
		t.Fatalf("turned off: the old list with /greet is left out: %v %d", listed, n)
	}
}
