package httpapi_test

import (
	"context"
	"encoding/json"
	"fmt"
	"regexp"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"

	"loop-now/internal/server/apitypes"
	"loop-now/internal/server/executor"
	"loop-now/internal/server/modelcatalog"
	"loop-now/internal/server/store"
)

type commandList struct {
	Runtime    string     `json:"runtime"`
	CapturedAt *time.Time `json:"capturedAt"`
	Commands   []struct {
		Name              string          `json:"name"`
		Group             string          `json:"group"`
		Invocation        string          `json:"invocation"`
		ArgumentHint      *string         `json:"argumentHint"`
		Origin            *string         `json:"origin"`
		Description       json.RawMessage `json:"description"`
		Available         bool            `json:"available"`
		UnavailableReason *string         `json:"unavailableReason"`
	} `json:"commands"`
}

// platformAvailability writes the platform commands in the list as name=available or name:reason.
func platformAvailability(l commandList) []string {
	var out []string
	for _, c := range l.Commands {
		if c.Group != "platform" {
			continue
		}
		if c.Available {
			out = append(out, c.Name)
		} else {
			out = append(out, c.Name+":"+*c.UnavailableReason)
		}
	}
	return out
}

// Loop Now's own commands come first, marked as usable right now or not by runtime and session state.
func TestListAgentCommandsPlatform(t *testing.T) {
	e := newEnv(t)
	ctx := context.Background()
	agent, path := e.newAgent("Command list")
	get := func() commandList { return decode[commandList](t, e.expect(200, "GET", path+"/commands", nil)) }
	l := get()
	if l.Runtime != "pi" {
		t.Fatalf("Pi Agent: %s", l.Runtime)
	}
	if got := strings.Join(platformAvailability(l), " "); got != "session new compact:session_none reload copy export:session_none resume" {
		t.Fatalf("no session yet: %s", got)
	}
	if c := l.Commands[2]; c.ArgumentHint == nil || *c.ArgumentHint != "[instructions]" || c.Invocation != "/compact" || c.Origin == nil || *c.Origin != "loop_now" {
		t.Fatalf("platform command fields: %+v", c)
	}
	if c := l.Commands[0]; c.ArgumentHint != nil {
		t.Fatalf("/session takes nothing: %+v", c)
	}
	// Every platform command has both a Chinese and an English description, and the placeholder words in brackets in
	// the argument hint appear in both descriptions.
	for _, c := range l.Commands {
		var desc struct {
			Zh string `json:"zh-CN"`
			En string `json:"en-US"`
		}
		if err := json.Unmarshal(c.Description, &desc); err != nil || desc.Zh == "" || desc.En == "" {
			t.Fatalf("%s should have Chinese and English descriptions: %s %v", c.Name, c.Description, err)
		}
		if c.ArgumentHint == nil {
			continue
		}
		for _, m := range regexp.MustCompile(`\[([^\]]+)\]`).FindAllStringSubmatch(*c.ArgumentHint, -1) {
			for _, word := range strings.Split(m[1], "|") {
				if !strings.Contains(desc.Zh, word) || !strings.Contains(desc.En, word) {
					t.Fatalf("the descriptions of %s do not mention %s from the hint: %+v", c.Name, word, desc)
				}
			}
		}
	}
	if c := l.Commands[6]; *c.ArgumentHint != "[session-id]" {
		t.Fatalf("hint of /resume: %s", *c.ArgumentHint)
	}
	if err := e.st.RecordSessionFile(ctx, agent.ID, "/managed/s.jsonl"); err != nil {
		t.Fatal(err)
	}
	if got := strings.Join(platformAvailability(get()), " "); got != "session new compact reload copy export resume" {
		t.Fatalf("all usable with a session: %s", got)
	}
	if err := e.st.MarkSessionMissing(ctx, agent.ID, nil); err != nil {
		t.Fatal(err)
	}
	// A lost session starts over: until the next message there is no session to compact or export.
	if got := strings.Join(platformAvailability(get()), " "); got != "session new compact:session_none reload copy export:session_none resume" {
		t.Fatalf("session lost: %s", got)
	}
	reg := modelcatalog.NewRegistry(e.api.Models.Snapshot())
	e.api.Models, e.api.Config.Models = reg, reg
	e.expect(200, "PATCH", path, map[string]any{"model": map[string]string{"provider": "claude-code", "modelId": "sonnet"}})
	if got := strings.Join(platformAvailability(get()), " "); got != "session new compact:session_none reload copy export:runtime_unsupported resume:runtime_unsupported" {
		t.Fatalf("Claude Code: %s", got)
	}
	// After switching to Claude Code, the commands cached from the earlier Pi start are no longer listed, capturedAt is
	// null, and runtime states that it is not Pi.
	e.ex.list(agent.ID, "pi", executor.RuntimeCommand{Name: "stale", Source: "extension"})
	if l := get(); l.Runtime != "claude-code" || l.CapturedAt != nil || len(l.Commands) != 7 {
		t.Fatalf("Claude Code should not list Pi commands: %+v", l)
	}
}

// GET /agents/{id}/commands: only Loop Now's commands while the CLI has reported none; once it has, its commands and
// Skills follow in their groups, with their hints and origins, without the ones Loop Now's own names take.
func TestListAgentCommands(t *testing.T) {
	e := newEnv(t)
	agent := decode[apitypes.Agent](t, e.expect(201, "POST", e.agents(), map[string]any{"name": "Assistant", "model": map[string]string{"provider": "anthropic", "modelId": "claude-x"}}))
	path := "/agents/" + agent.ID.String() + "/commands"
	const platform = 7
	if l := decode[commandList](t, e.expect(200, "GET", path, nil)); l.CapturedAt != nil || len(l.Commands) != platform {
		t.Fatalf("never started: %+v", l)
	}
	desc := "Manage accounts"
	e.ex.list(agent.ID, "pi",
		executor.RuntimeCommand{Name: "grok-cli-accounts", Description: &desc, Source: "extension", Path: "/opt/grokish/src/index.ts"},
		executor.RuntimeCommand{Name: "skill:loopctl", Source: "skill", Skill: true, Origin: "loop_now", Path: "/work/agents/x/skills/loopctl"},
		executor.RuntimeCommand{Name: "export", Source: "extension"},
	)
	all := decode[commandList](t, e.expect(200, "GET", path, nil))
	if all.CapturedAt == nil || len(all.Commands) != platform+2 {
		t.Fatalf("commands: %+v", all)
	}
	c := all.Commands[platform]
	if c.Name != "grok-cli-accounts" || c.Group != "runtime" || c.Invocation != "/grok-cli-accounts" || string(c.Description) != `"Manage accounts"` ||
		!c.Available || c.ArgumentHint != nil || c.Origin != nil || c.UnavailableReason != nil {
		t.Fatalf("Pi command: %+v", c)
	}
	if c := all.Commands[platform+1]; c.Group != "skill" || c.Invocation != "/skill:loopctl" || *c.Origin != "loop_now" || string(c.Description) != "null" {
		t.Fatalf("Pi Skill: %+v", c)
	}
	raw := string(e.expect(200, "GET", path, nil))
	if strings.Contains(raw, "pluginId") || strings.Contains(raw, "piSource") {
		t.Fatalf("commands carry no plugin: %s", raw)
	}
	e.expect(404, "GET", "/agents/"+uuid.NewString()+"/commands", nil)
}

// Codex's Skills are taken with a dollar sign; an ACP agent's /compact is Loop Now's /compact: before the agent has
// advertised its commands the agent decides, once it has the list does (refused when it lacks compact).
func TestListAgentCommandsCLIs(t *testing.T) {
	e := newEnv(t)
	agent, path := e.newAgent("CLI commands")
	ctx := context.Background()
	switchTo := func(provider, model string) {
		if _, err := e.st.UpdateAgent(ctx, agent.ID, store.AgentPatch{ModelProvider: &provider, ModelID: &model}); err != nil {
			t.Fatal(err)
		}
	}
	switchTo("codex-cli", "gpt-5.5")
	e.ex.list(agent.ID, "codex", executor.RuntimeCommand{Name: "imagegen", Skill: true, Dollar: true, Origin: "builtin", Path: "/s/SKILL.md"})
	l := decode[commandList](t, e.expect(200, "GET", path+"/commands", nil))
	if c := l.Commands[len(l.Commands)-1]; c.Group != "skill" || c.Invocation != "$imagegen" || c.Name != "imagegen" || *c.Origin != "builtin" {
		t.Fatalf("Codex Skill: %+v", c)
	}
	switchTo("antigravity-cli", "gemini-4-neon")
	if err := e.st.RecordSessionFile(ctx, agent.ID, "agy-session"); err != nil {
		t.Fatal(err)
	}
	if got := strings.Join(platformAvailability(decode[commandList](t, e.expect(200, "GET", path+"/commands", nil))), " "); !strings.Contains(got, "compact reload") {
		t.Fatalf("nothing advertised yet: %s", got)
	}
	e.ex.list(agent.ID, "antigravity", executor.RuntimeCommand{Name: "goal"})
	if got := strings.Join(platformAvailability(decode[commandList](t, e.expect(200, "GET", path+"/commands", nil))), " "); !strings.Contains(got, "compact:runtime_unsupported") {
		t.Fatalf("advertised without compact: %s", got)
	}
	e.expect(409, "POST", path+"/messages", map[string]any{"text": "/compact", "whenBusy": "queue"})
	hint := "on|off"
	e.ex.list(agent.ID, "antigravity", executor.RuntimeCommand{Name: "compact"}, executor.RuntimeCommand{Name: "goal", Hint: hint}, executor.RuntimeCommand{Name: "helper", Skill: true, Dollar: true})
	l = decode[commandList](t, e.expect(200, "GET", path+"/commands", nil))
	if got := strings.Join(platformAvailability(l), " "); !strings.Contains(got, "compact reload") {
		t.Fatalf("advertised: %s", got)
	}
	var cli []string
	for _, c := range l.Commands[7:] {
		cli = append(cli, c.Group+":"+c.Invocation)
	}
	if strings.Join(cli, " ") != "runtime:/goal skill:$helper" {
		t.Fatalf("ACP commands: %v", cli)
	}
}

// Changing the model switched the runtime: the Agent's event stream has session.updated, and the console reloads the
// command list on it. The session number stays (the conversation is carried over, not started again), so the push
// comes from the change of runtime itself, also for an Agent that has not talked yet.
func TestRuntimeSwitchPushesSessionUpdated(t *testing.T) {
	e := newEnv(t)
	reg := modelcatalog.NewRegistry(e.api.Models.Snapshot())
	e.api.Models, e.api.Config.Models = reg, reg
	_, path := e.newAgent("Switch runtime")
	events, closeEvents := readSSE(t, e, path, "")
	defer closeEvents()
	_ = next(t, events) // snapshot
	// Let the pushes caused by creating the Agent arrive first: the session (none, epoch 1) has then been pushed, and
	// only the change of runtime can push it again.
	for quiet := false; !quiet; {
		select {
		case <-events:
		case <-time.After(time.Second):
			quiet = true
		}
	}
	e.expect(200, "PATCH", path, map[string]any{"model": map[string]string{"provider": "claude-code", "modelId": "sonnet"}})
	for range 20 {
		ev := next(t, events)
		if ev.event != "session.updated" {
			continue
		}
		var u apitypes.SseSessionUpdated
		if err := json.Unmarshal([]byte(ev.data), &u); err != nil {
			t.Fatal(err)
		}
		if u.Epoch == 1 && u.State == "none" {
			return
		}
	}
	t.Fatal("after switching runtime a session.updated with session epoch 1 should arrive")
}

// Turning on the person's own CLI configuration leaves the list the CLI reported behind: session.updated is pushed so
// the console reads the menu again, and the menu has no CLI list until the CLI reports one with the new settings.
func TestLocalConfigChangePushesSessionUpdated(t *testing.T) {
	e := newEnv(t)
	reg := modelcatalog.NewRegistry(e.api.Models.Snapshot())
	e.api.Models, e.api.Config.Models = reg, reg
	agent, path := e.newAgent("Local config")
	e.expect(200, "PATCH", path, map[string]any{"model": map[string]string{"provider": "claude-code", "modelId": "sonnet"}})
	e.ex.list(agent.ID, "claude-code", executor.RuntimeCommand{Name: "review"})
	if l := decode[commandList](t, e.expect(200, "GET", path+"/commands", nil)); l.CapturedAt == nil || len(l.Commands) != 8 {
		t.Fatalf("listed: %+v", l)
	}
	events, closeEvents := readSSE(t, e, path, "")
	defer closeEvents()
	_ = next(t, events) // snapshot
	for quiet := false; !quiet; {
		select {
		case <-events:
		case <-time.After(time.Second):
			quiet = true
		}
	}
	e.expect(200, "PATCH", path, map[string]any{"useLocalConfig": true})
	for range 20 {
		if ev := next(t, events); ev.event == "session.updated" {
			if l := decode[commandList](t, e.expect(200, "GET", path+"/commands", nil)); l.CapturedAt != nil || len(l.Commands) != 7 {
				t.Fatalf("the list from before is left out: %+v", l)
			}
			return
		}
	}
	t.Fatal("turning on the local configuration should push session.updated")
}

// After a Loop Now update the CLI's list on disk has no restart version: turning the person's own CLI configuration on
// or off still leaves it behind (the menu has no CLI list), while before the change it is shown.
func TestLocalConfigChangeLeavesAnOldListBehind(t *testing.T) {
	e := newEnv(t)
	reg := modelcatalog.NewRegistry(e.api.Models.Snapshot())
	e.api.Models, e.api.Config.Models = reg, reg
	for _, turnOn := range []bool{true, false} {
		agent, path := e.newAgent(fmt.Sprintf("Old list %v", turnOn))
		e.expect(200, "PATCH", path, map[string]any{"model": map[string]string{"provider": "claude-code", "modelId": "sonnet"}, "useLocalConfig": !turnOn})
		time.Sleep(5 * time.Millisecond)
		e.ex.listOld(agent.ID, "claude-code", time.Now(), executor.RuntimeCommand{Name: "greet", Origin: "user"})
		if l := decode[commandList](t, e.expect(200, "GET", path+"/commands", nil)); l.CapturedAt == nil || len(l.Commands) != 8 {
			t.Fatalf("turn on %v, before: %+v", turnOn, l)
		}
		time.Sleep(5 * time.Millisecond)
		e.expect(200, "PATCH", path, map[string]any{"useLocalConfig": turnOn})
		if l := decode[commandList](t, e.expect(200, "GET", path+"/commands", nil)); l.CapturedAt != nil || len(l.Commands) != 7 {
			t.Fatalf("turn on %v, after: %+v", turnOn, l)
		}
	}
}
