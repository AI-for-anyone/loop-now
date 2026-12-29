package modelcatalog

import (
	"cmp"
	"regexp"
	"slices"
	"strconv"
	"strings"

	"loop-now/internal/server/agentruntime"
)

// claudeCodeEfforts are Claude Code's --effort values, used directly as the thinking levels of its models (there is no
// off or minimal).
var claudeCodeEfforts = []string{"low", "medium", "high", "xhigh", "max"}

// claudeCodeNames are the names of Claude Code's model families that follow Claude Code to the newest version of each,
// in the order they are shown.
var claudeCodeNames = []string{"fable", "opus", "sonnet", "haiku"}

// claudeCodeDefault is Claude Code's row for "no model named"; the platform always names one.
const claudeCodeDefault = "default"

// longContext ends the id of a version listed once more with its 1M context.
const longContext = "[1m]"

// ClaudeCodeModel is one row of the list Claude Code gives of the models it offers its login.
type ClaudeCodeModel struct {
	// ID is what --model takes: a name that follows the newest version (opus) or the id of a version.
	ID string
	// Resolved is the id of the version ID stands for; empty when Claude Code does not say.
	Resolved string
	// Name is Claude Code's display name, such as Opus 5.5 (for some logins without the number: Opus).
	Name string
	// Efforts are the --effort values it takes; none when its effort cannot be chosen.
	Efforts []string
}

// ClaudeCodeProvider is the catalog of the Claude Code runtime, from the list the claude on this computer gives: first
// the names that follow the newest version (the four are always there, since Agents are set to them; others the CLI
// lists come after), each with the version it stands for now, then every version by its own id, families in the same
// order and newest first. The CLI lists a newest version only under its name, so the version a name stands for gets a
// row of its own, to be chosen for good. The list says no sizes: they stay 0.
//
// Without a list (nil: not read yet, not installed, signed out, or too old to say) it is the four names, with the levels
// and sizes of the Claude 5 family.
func ClaudeCodeProvider(models []ClaudeCodeModel) Provider {
	models = slices.DeleteFunc(slices.Clone(models), func(m ClaudeCodeModel) bool { return m.ID == "" || m.ID == claudeCodeDefault })
	if len(models) == 0 {
		p := claudeCodeRows(nil, nil)
		for i := range p.Models {
			p.Models[i].ContextWindow, p.Models[i].MaxTokens = 1000000, 128000
		}
		return p
	}
	// Every list says the efforts of at least the newest models, unless the CLI is too old to say any: then nothing is
	// known, and no level is taken away.
	if !slices.ContainsFunc(models, func(m ClaudeCodeModel) bool { return len(m.Efforts) > 0 }) {
		for i := range models {
			models[i].Efforts = claudeCodeEfforts
		}
	}
	var names, versions []ClaudeCodeModel
	for _, m := range models {
		if m.isName() {
			names = append(names, m)
		} else {
			versions = append(versions, m)
		}
	}
	for _, m := range names {
		if m.Resolved == "" || slices.ContainsFunc(versions, func(v ClaudeCodeModel) bool { return sameRow(v.ID, m.Resolved) }) {
			continue
		}
		m.ID = m.Resolved
		versions = append(versions, m)
	}
	return claudeCodeRows(names, versions)
}

func claudeCodeRows(names, versions []ClaudeCodeModel) Provider {
	for _, name := range slices.Backward(claudeCodeNames) {
		row := ClaudeCodeModel{ID: name, Efforts: claudeCodeEfforts}
		if i := slices.IndexFunc(names, func(m ClaudeCodeModel) bool { return m.ID == name }); i >= 0 {
			row = names[i]
			names = slices.Delete(names, i, i+1)
		}
		names = slices.Insert(names, 0, row)
	}
	families := slices.Clone(claudeCodeNames)
	rank := func(m ClaudeCodeModel) (int, claudeVersion) {
		v, ok := claudeVersionOf(m.ID)
		if !ok {
			return len(families) + len(versions), v
		}
		if !slices.Contains(families, v.family) {
			families = append(families, v.family)
		}
		return slices.Index(families, v.family), v
	}
	for _, m := range versions {
		rank(m) // new families go in the order the CLI lists them
	}
	slices.SortStableFunc(versions, func(a, b ClaudeCodeModel) int {
		fa, va := rank(a)
		fb, vb := rank(b)
		return cmp.Or(cmp.Compare(fa, fb), cmp.Compare(vb.major, va.major), cmp.Compare(vb.minor, va.minor))
	})
	rows := make([]LocalModel, 0, len(names)+len(versions))
	for _, m := range names {
		rows = append(rows, LocalModel{ID: m.ID, Name: followingName(m.ID), Efforts: m.Efforts, Images: true})
	}
	for _, m := range versions {
		rows = append(rows, LocalModel{ID: m.ID, Name: versionName(m.ID, m.Name), Efforts: m.Efforts, Images: true})
	}
	p := LocalCLIProvider(agentruntime.ClaudeCodeProvider, "Claude Code", rows)
	for i, m := range names {
		follows := &FollowsLatest{}
		if m.Resolved != "" {
			follows.Now = &ModelVersion{ID: m.Resolved, Name: versionName(m.Resolved, m.Name)}
		}
		p.Models[i].FollowsLatest = follows
	}
	return p
}

// isName reports whether the row is a name that follows the newest version, not a version: it carries no version
// itself, and is one of the four names or stands for something else.
func (m ClaudeCodeModel) isName() bool {
	if _, ok := claudeVersionOf(m.ID); ok {
		return false
	}
	return slices.Contains(claudeCodeNames, strings.TrimSuffix(m.ID, longContext)) || m.Resolved != "" && m.Resolved != m.ID
}

// claudeVersion is the version in a Claude model id.
type claudeVersion struct {
	family       string
	major, minor int
}

// claudeVersionPattern finds it: claude-opus-5-5, claude-haiku-4-5-20251001, claude-opus-4-20250514 (4, with its date),
// us.anthropic.claude-opus-4-6-v1.
var claudeVersionPattern = regexp.MustCompile(`claude-([a-z]+)-(\d{1,2})(?:-(\d{1,2}))?(?:\D|$)`)

func claudeVersionOf(id string) (claudeVersion, bool) {
	m := claudeVersionPattern.FindStringSubmatch(strings.ToLower(id))
	if m == nil {
		return claudeVersion{}, false
	}
	v := claudeVersion{family: m[1]}
	v.major, _ = strconv.Atoi(m[2])
	v.minor, _ = strconv.Atoi(m[3]) // none is 0
	return v, true
}

func (v claudeVersion) number() string {
	if v.minor == 0 {
		return strconv.Itoa(v.major)
	}
	return strconv.Itoa(v.major) + "." + strconv.Itoa(v.minor)
}

// IsClaudeVersion reports whether id is a version's own id, not a name that follows the newest one.
func IsClaudeVersion(id string) bool {
	_, ok := claudeVersionOf(id)
	return ok
}

// SameClaudeVersion reports whether Claude Code, asked for the model asked, runs that version when it says it runs got.
// It answers for a retired version (claude-opus-4-1) under the newest one without a word. An id that carries no version
// (a name, an id of the person's own) cannot be compared and counts as the same.
func SameClaudeVersion(asked, got string) bool {
	a, okA := claudeVersionOf(asked)
	g, okG := claudeVersionOf(got)
	return !okA || !okG || a == g
}

// sameRow reports whether two ids are the same version with the same context, so that one row stands for both.
func sameRow(a, b string) bool {
	if a == b {
		return true
	}
	va, okA := claudeVersionOf(a)
	vb, okB := claudeVersionOf(b)
	return okA && okB && va == vb && strings.HasSuffix(a, longContext) == strings.HasSuffix(b, longContext)
}

// followingName is the display name of a name that follows the newest version: Claude Opus (latest).
func followingName(id string) string {
	base, long := strings.CutSuffix(id, longContext)
	if long {
		return "Claude " + capitalized(base) + " (latest, 1M context)"
	}
	return "Claude " + capitalized(base) + " (latest)"
}

// versionName is the display name of a version: the CLI's own when it has the version's number (Opus 5.5), else made
// from the id.
func versionName(id, name string) string {
	v, ok := claudeVersionOf(id)
	switch {
	case !ok && name == "":
		return id
	case !ok:
		return name
	case !slices.Contains(strings.Fields(name), v.number()):
		name = capitalized(v.family) + " " + v.number()
		if strings.HasSuffix(id, longContext) {
			name += " (1M context)"
		}
	}
	if strings.HasPrefix(name, "Claude ") {
		return name
	}
	return "Claude " + name
}

func capitalized(s string) string {
	if s == "" {
		return s
	}
	return strings.ToUpper(s[:1]) + s[1:]
}
