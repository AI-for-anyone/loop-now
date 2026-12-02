package local

import (
	"context"
	"strings"
	"testing"

	"github.com/google/uuid"

	"loop-now/internal/server/executor"
)

// commandNames writes a list as its invocations, Skills marked with a leading "skill:".
func commandNames(c *executor.RuntimeCommands) string {
	var out []string
	for _, cmd := range c.Commands {
		name := cmd.Invocation()
		if cmd.Skill {
			name = "skill:" + name
		}
		out = append(out, name)
	}
	return strings.Join(out, " ")
}

// An ACP agent's list is what it advertises when the session opens ($ names are its Skills, and the flavor's hidden
// commands are left out), and a later advertisement replaces it.
func TestACPCommandsListed(t *testing.T) {
	for flavor, want := range map[string]string{"agy": "/goal /compact /plan skill:$helper", "grok": "/compact /context"} {
		t.Run(flavor, func(t *testing.T) {
			h := newACPHarness(t, flavor, func(o *Options) { o.Passthrough = append(o.Passthrough, "FAKEACP_NO_COMMANDS") })
			id := h.acpAgent(nil)
			if res, _ := h.exec(id, "hi"); res.Outcome != executor.OutcomeCompleted {
				t.Fatalf("reply: %+v", res)
			}
			c := waitCommands(t, h.e, id, nil)
			if got := commandNames(c); got != want || c.Runtime != map[string]string{"agy": "antigravity", "grok": "grok"}[flavor] {
				t.Fatalf("listed %q (%s), want %q", got, c.Runtime, want)
			}
			if res, _ := h.exec(id, "fake:commands review plan"); res.Text != "listed" {
				t.Fatalf("reply: %+v", res)
			}
			waitCommands(t, h.e, id, func(c *executor.RuntimeCommands) bool { return commandNames(c) == "/review /plan" })
		})
	}
}

// A command goes to the agent as typed: the platform prompt block is held back for the next message, which still
// carries it. /compact is sent as the agent's own command when it advertised one, and refused when it did not.
func TestACPCommandAsTypedAndCompact(t *testing.T) {
	h := newACPHarness(t, "agy", func(o *Options) { o.Passthrough = append(o.Passthrough, "FAKEACP_NO_COMMANDS") })
	id := h.acpAgent(nil)
	cmd := executor.RuntimeCommand{Name: "plan"}
	res, err := h.e.Execute(context.Background(), executor.Request{AgentID: id, RunID: uuid.Must(uuid.NewV7()), Message: "/plan the work", Command: &cmd}, newSink())
	if err != nil || res.Outcome != executor.OutcomeCompleted || res.Text != "echo: /plan the work" {
		t.Fatalf("command: %+v %v", res, err)
	}
	if res, _ := h.exec(id, "hello"); !strings.HasPrefix(res.Text, "echo: <loop-now-instructions>") || !strings.HasSuffix(res.Text, "hello") {
		t.Fatalf("the next message carries the platform prompt: %q", res.Text)
	}
	res, err = h.e.Execute(context.Background(), executor.Request{AgentID: id, RunID: uuid.Must(uuid.NewV7()), Origin: executor.OriginConsoleCompact, Message: "keep it short"}, newSink())
	if err != nil || res.Outcome != executor.OutcomeCompleted || res.Compaction == nil || !res.Compaction.NoCounts {
		t.Fatalf("compaction: %+v %v", res, err)
	}
	if res, _ := h.exec(id, "fake:history"); res.Text != "history=3" {
		t.Fatalf("the compaction went to the agent as a prompt: %+v", res)
	}

	h.env["FAKEACP_NO_COMMANDS"] = "1"
	quiet := h.acpAgent(nil)
	if res, _ := h.exec(quiet, "hi"); res.Outcome != executor.OutcomeCompleted {
		t.Fatalf("reply: %+v", res)
	}
	if c := waitCommands(t, h.e, quiet, nil); len(c.Commands) != 0 {
		t.Fatalf("nothing advertised: %+v", c)
	}
	res, err = h.e.Execute(context.Background(), executor.Request{AgentID: quiet, RunID: uuid.Must(uuid.NewV7()), Origin: executor.OriginConsoleCompact}, newSink())
	if err != nil || res.Outcome != executor.OutcomeFailed || !strings.Contains(res.ErrorMessage, "does not offer /compact") {
		t.Fatalf("compaction without /compact: %+v %v", res, err)
	}
}

// A compaction can be the first thing a new process does (the conversation offers /compact before the agent's list
// from its current settings is known): it waits a little for the agent to advertise its commands, which comes just
// after the session opens.
func TestACPCompactWaitsForTheFirstAdvertisement(t *testing.T) {
	h := newACPHarness(t, "agy", func(o *Options) { o.Passthrough = append(o.Passthrough, "FAKEACP_COMMANDS_DELAY") })
	id := h.acpAgent(nil)
	if res, _ := h.exec(id, "hi"); res.Outcome != executor.OutcomeCompleted {
		t.Fatalf("reply: %+v", res)
	}
	if _, err := h.e.StopIdle(context.Background(), id, "console_reload"); err != nil {
		t.Fatal(err)
	}
	h.env["FAKEACP_COMMANDS_DELAY"] = "500ms"
	res, err := h.e.Execute(context.Background(), executor.Request{AgentID: id, RunID: uuid.Must(uuid.NewV7()), Origin: executor.OriginConsoleCompact}, newSink())
	if err != nil || res.Outcome != executor.OutcomeCompleted || res.Compaction == nil {
		t.Fatalf("compaction in a new process: %+v %v", res, err)
	}
}
