package modelcatalog_test

import (
	"errors"
	"slices"
	"testing"

	"loop-now/internal/server/agentruntime"
	"loop-now/internal/server/modelcatalog"
	"loop-now/internal/testutil/claudemodels"
)

func claudeRows(t *testing.T, rows []claudemodels.Row) []modelcatalog.ClaudeCodeModel {
	t.Helper()
	var out []modelcatalog.ClaudeCodeModel
	for _, r := range rows {
		out = append(out, modelcatalog.ClaudeCodeModel{ID: r.Text("value"), Resolved: r.Text("resolvedModel"), Name: r.Text("displayName"), Efforts: r.Efforts()})
	}
	return out
}

// shown is a model as the pickers tell it apart: its id, its name and, for a name that follows the latest, the version
// it stands for now ("?" when that is not known).
func shown(p modelcatalog.Provider) []string {
	var out []string
	for _, m := range p.Models {
		s := m.ID + " | " + m.Name
		if f := m.FollowsLatest; f != nil && f.Now != nil {
			s += " | now " + f.Now.ID + " " + f.Now.Name
		} else if f != nil {
			s += " | now ?"
		}
		out = append(out, s)
	}
	return out
}

func wantShown(t *testing.T, p modelcatalog.Provider, want ...string) {
	t.Helper()
	if got := shown(p); !slices.Equal(got, want) {
		t.Fatalf("got:\n%q\nwant:\n%q", got, want)
	}
}

func modelOf(t *testing.T, p modelcatalog.Provider, id string) modelcatalog.Model {
	t.Helper()
	i := slices.IndexFunc(p.Models, func(m modelcatalog.Model) bool { return m.ID == id })
	if i < 0 {
		t.Fatalf("no model %s in %q", id, shown(p))
	}
	return p.Models[i]
}

// Claude Code's own list (2.1.356): the four names that follow the latest first, each with the version it stands for
// now, then every version by its own id, also the newest ones the CLI lists only under their names; families in the
// same order, newest first. Its row "default" is left out.
func TestClaudeCodeListOfTheCLI(t *testing.T) {
	p := modelcatalog.ClaudeCodeProvider(claudeRows(t, claudemodels.Recorded(t)))
	wantShown(t, p,
		"fable | Claude Fable (latest) | now claude-fable-5-2 Claude Fable 5.2",
		"opus | Claude Opus (latest) | now claude-opus-5-6 Claude Opus 5.6",
		"sonnet | Claude Sonnet (latest) | now claude-sonnet-5-6 Claude Sonnet 5.6",
		"haiku | Claude Haiku (latest) | now claude-haiku-5-5 Claude Haiku 5.5",
		"claude-fable-5-2 | Claude Fable 5.2",
		"claude-fable-5-1 | Claude Fable 5.1",
		"claude-fable-5 | Claude Fable 5",
		"claude-opus-5-6 | Claude Opus 5.6",
		"claude-opus-5-5 | Claude Opus 5.5",
		"claude-opus-5 | Claude Opus 5",
		"claude-opus-4-8 | Claude Opus 4.8",
		"claude-opus-4-7 | Claude Opus 4.7",
		"claude-opus-4-6 | Claude Opus 4.6",
		"claude-sonnet-5-6 | Claude Sonnet 5.6",
		"claude-sonnet-5-5 | Claude Sonnet 5.5",
		"claude-sonnet-5 | Claude Sonnet 5",
		"claude-haiku-5-5 | Claude Haiku 5.5",
		"claude-haiku-4-5-20251001 | Claude Haiku 4.5",
	)
	all := []string{"low", "medium", "high", "xhigh", "max"}
	for id, levels := range map[string][]string{"opus": all, "claude-opus-5-6": all, "claude-opus-4-6": {"low", "medium", "high", "max"}, "claude-haiku-4-5-20251001": {"off"}} {
		if m := modelOf(t, p, id); !slices.Equal(m.ThinkingLevels, levels) || m.Reasoning != (levels[0] != "off") {
			t.Errorf("levels of %s: %v (reasoning %v)", id, m.ThinkingLevels, m.Reasoning)
		}
	}
	if m := modelOf(t, p, "claude-opus-4-6"); m.DefaultThinkingLevel != "medium" {
		t.Errorf("default level: %q", m.DefaultThinkingLevel)
	}
	for _, m := range p.Models {
		if !slices.Equal(m.Input, []string{"text", "image"}) {
			t.Errorf("%s takes images: %v", m.ID, m.Input)
		}
		if m.ContextWindow != 0 || m.MaxTokens != 0 {
			t.Errorf("%s: the list says no size, so none is claimed: %d %d", m.ID, m.ContextWindow, m.MaxTokens)
		}
	}
}

// A version that does not exist yet needs no new build: opus stands for it, it can be pinned, and it goes before the
// older ones. One the CLI leaves out is gone from its list.
func TestClaudeCodeListFollowsTheCLI(t *testing.T) {
	rows := claudemodels.Recorded(t)
	for _, r := range rows {
		if r.Text("value") == "opus" {
			r["resolvedModel"], r["displayName"] = "claude-opus-5-7", "Opus 5.7"
		}
	}
	rows = slices.DeleteFunc(rows, func(r claudemodels.Row) bool { return r.Text("value") == "claude-opus-4-6" })
	rows = append(rows, claudemodels.Row{"value": "saga", "resolvedModel": "claude-saga-1", "displayName": "Saga 1"})
	got := shown(modelcatalog.ClaudeCodeProvider(claudeRows(t, rows)))
	for _, want := range []string{"opus | Claude Opus (latest) | now claude-opus-5-7 Claude Opus 5.7", "saga | Claude Saga (latest) | now claude-saga-1 Claude Saga 1", "claude-saga-1 | Claude Saga 1"} {
		if !slices.Contains(got, want) {
			t.Errorf("no %q in %q", want, got)
		}
	}
	if slices.Index(got, "claude-opus-5-7 | Claude Opus 5.7")+1 != slices.Index(got, "claude-opus-5-5 | Claude Opus 5.5") {
		t.Errorf("the new version goes before the older ones: %q", got)
	}
	if slices.Contains(got, "claude-opus-4-6 | Claude Opus 4.6") {
		t.Errorf("a version the CLI left out: %q", got)
	}
	if slices.Index(got, "saga | Claude Saga (latest) | now claude-saga-1 Claude Saga 1") != 4 {
		t.Errorf("a name of a new family goes after the four: %q", got)
	}
}

// For an API key or a gateway Claude Code names the newest versions without their numbers and lists no older ones: the
// number comes from the id.
func TestClaudeCodeListWithoutNumbersInNames(t *testing.T) {
	p := modelcatalog.ClaudeCodeProvider([]modelcatalog.ClaudeCodeModel{
		{ID: "default", Resolved: "claude-opus-5-6", Name: "Default (recommended)", Efforts: []string{"low", "high"}},
		{ID: "opus", Resolved: "claude-opus-5-6", Name: "Opus", Efforts: []string{"low", "high"}},
		{ID: "haiku", Resolved: "claude-haiku-4-5-20251001", Name: "Haiku"},
	})
	wantShown(t, p,
		"fable | Claude Fable (latest) | now ?",
		"opus | Claude Opus (latest) | now claude-opus-5-6 Claude Opus 5.6",
		"sonnet | Claude Sonnet (latest) | now ?",
		"haiku | Claude Haiku (latest) | now claude-haiku-4-5-20251001 Claude Haiku 4.5",
		"claude-opus-5-6 | Claude Opus 5.6",
		"claude-haiku-4-5-20251001 | Claude Haiku 4.5",
	)
}

// Claude Code on Amazon Bedrock lists ids of another form, a version once more with its long context, and may list no
// short name at all; the four stay, since Agents are set to them.
func TestClaudeCodeListOnBedrock(t *testing.T) {
	effort := []string{"low", "medium", "high"}
	p := modelcatalog.ClaudeCodeProvider([]modelcatalog.ClaudeCodeModel{
		{ID: "us.anthropic.claude-sonnet-4-6", Resolved: "us.anthropic.claude-sonnet-4-6", Name: "Sonnet 4.6", Efforts: effort},
		{ID: "us.anthropic.claude-sonnet-4-6[1m]", Resolved: "us.anthropic.claude-sonnet-4-6[1m]", Name: "Sonnet 4.6 (1M context)", Efforts: effort},
		{ID: "us.anthropic.claude-opus-4-1-20250805-v1:0", Resolved: "us.anthropic.claude-opus-4-1-20250805-v1:0", Name: "Opus 4.1"},
		{ID: "us.anthropic.claude-opus-5-6", Resolved: "us.anthropic.claude-opus-5-6", Name: "Opus", Efforts: effort},
		{ID: "haiku", Resolved: "us.anthropic.claude-haiku-4-5-20251001-v1:0", Name: "Haiku"},
		{ID: "team/own-model", Name: "Our model", Efforts: effort},
	})
	wantShown(t, p,
		"fable | Claude Fable (latest) | now ?",
		"opus | Claude Opus (latest) | now ?",
		"sonnet | Claude Sonnet (latest) | now ?",
		"haiku | Claude Haiku (latest) | now us.anthropic.claude-haiku-4-5-20251001-v1:0 Claude Haiku 4.5",
		"us.anthropic.claude-opus-5-6 | Claude Opus 5.6",
		"us.anthropic.claude-opus-4-1-20250805-v1:0 | Claude Opus 4.1",
		"us.anthropic.claude-sonnet-4-6 | Claude Sonnet 4.6",
		"us.anthropic.claude-sonnet-4-6[1m] | Claude Sonnet 4.6 (1M context)",
		"us.anthropic.claude-haiku-4-5-20251001-v1:0 | Claude Haiku 4.5",
		"team/own-model | Our model",
	)
}

// An older Claude Code that lists models without their versions or efforts keeps the four names with the levels they
// always had: nobody's saved level is taken away because the CLI says nothing about levels.
func TestClaudeCodeListOfAnOlderCLI(t *testing.T) {
	p := modelcatalog.ClaudeCodeProvider([]modelcatalog.ClaudeCodeModel{{ID: "default", Name: "Default"}, {ID: "sonnet", Name: "Sonnet"}, {ID: "sonnet[1m]", Name: "Sonnet (1M context)"}, {ID: "haiku", Name: "Haiku"}})
	wantShown(t, p, "fable | Claude Fable (latest) | now ?", "opus | Claude Opus (latest) | now ?", "sonnet | Claude Sonnet (latest) | now ?", "haiku | Claude Haiku (latest) | now ?",
		"sonnet[1m] | Claude Sonnet (latest, 1M context) | now ?")
	for _, m := range p.Models {
		if !slices.Equal(m.ThinkingLevels, []string{"low", "medium", "high", "xhigh", "max"}) {
			t.Errorf("levels of %s: %v", m.ID, m.ThinkingLevels)
		}
	}
}

// Without a list (not installed, signed out, too old to say) the four names are as they always were.
func TestClaudeCodeWithoutAList(t *testing.T) {
	p := modelcatalog.ClaudeCodeProvider(nil)
	wantShown(t, p, "fable | Claude Fable (latest) | now ?", "opus | Claude Opus (latest) | now ?", "sonnet | Claude Sonnet (latest) | now ?", "haiku | Claude Haiku (latest) | now ?")
	for _, m := range p.Models {
		if m.ContextWindow != 1000000 || m.DefaultThinkingLevel != "medium" || !slices.Equal(m.ThinkingLevels, []string{"low", "medium", "high", "xhigh", "max"}) {
			t.Errorf("%+v", m)
		}
	}
}

// A name that follows the latest can come to stand for a version without the level an Agent saved: the Agent goes on, at
// the closest lower level the version has. A version's own row, and a level being chosen now, stay strict.
func TestSavedLevelOfANameThatFollowsTheLatest(t *testing.T) {
	r := modelcatalog.NewRegistry(nil)
	r.SetLocalProviders(agentruntime.ClaudeCode, []modelcatalog.Provider{modelcatalog.ClaudeCodeProvider([]modelcatalog.ClaudeCodeModel{
		{ID: "opus", Resolved: "claude-opus-4-6", Name: "Opus 4.6", Efforts: []string{"low", "medium", "high", "max"}},
		{ID: "haiku", Resolved: "claude-haiku-4-5", Name: "Haiku 4.5"},
	})})
	for _, c := range []struct{ model, saved, want string }{
		{"opus", "xhigh", "high"}, {"opus", "max", "max"}, {"opus", "", "medium"}, {"opus", "off", "medium"}, {"haiku", "high", "off"}, {"haiku", "", "off"},
	} {
		var saved *string
		if c.saved != "" {
			saved = &c.saved
		}
		if got, err := r.Snapshot().RunThinking(agentruntime.ClaudeCodeProvider, c.model, saved); err != nil || got != c.want {
			t.Errorf("%s saved at %q runs at %q (%v), want %q", c.model, c.saved, got, err, c.want)
		}
	}
	xhigh := "xhigh"
	var notListed *modelcatalog.NotListedError
	if _, err := r.Snapshot().RunThinking(agentruntime.ClaudeCodeProvider, "claude-opus-4-6", &xhigh); !errors.As(err, &notListed) {
		t.Errorf("a version's own row: %v", err)
	}
	if _, err := r.Snapshot().RunThinking(agentruntime.ClaudeCodeProvider, "claude-opus-4-1", nil); !errors.As(err, &notListed) {
		t.Errorf("a version not listed: %v", err)
	}
	if _, err := r.ResolveThinking(agentruntime.ClaudeCodeProvider, "opus", &xhigh); !errors.As(err, &notListed) {
		t.Errorf("a level chosen now: %v", err)
	}
}

// Claude Code answers under another version for a name it retired; ids that carry no version cannot be compared.
func TestSameClaudeVersion(t *testing.T) {
	for _, c := range []struct {
		asked, got string
		same       bool
	}{
		{"claude-opus-5-5", "claude-opus-5-5", true},
		{"claude-opus-4-1", "claude-opus-5-6", false},
		{"claude-opus-5", "claude-opus-5-6", false},
		{"claude-haiku-4-5", "claude-haiku-4-5-20251001", true},
		{"claude-opus-4-20250514", "claude-opus-4-0", true},
		{"us.anthropic.claude-opus-4-6-v1[1m]", "claude-opus-4-6", true},
		{"claude-haiku-5-5", "claude-opus-5-5", false},
		{"opus", "claude-opus-5-6", true},
		{"claude-opus-5-5", "arn:aws:bedrock:us-east-1:1:profile/x", true},
		{"claude-opus-5-5", "", true},
	} {
		if got := modelcatalog.SameClaudeVersion(c.asked, c.got); got != c.same {
			t.Errorf("%s asked, %s run: same %v", c.asked, c.got, got)
		}
	}
}
