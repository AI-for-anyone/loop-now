// Package guide generates the built-in Skills the server writes: loopctl for every Agent (instructions for using
// loopctl), loop-now-manager for a project's Manager (how to plan tasks and check them), and the Inbox reminder
// commands.
// The content is generated from embedded templates and the command registry; it depends only on code and is
// byte-for-byte identical within a version.
package guide

import (
	"bytes"
	_ "embed"
	"fmt"
	"strings"
	"sync"
	"text/template"

	"loop-now/internal/buildinfo"
	"loop-now/internal/loopctl/cli"
	"loop-now/internal/loopctl/commands"
	"loop-now/internal/loopctl/output"
)

// SkillName is the name of the built-in Skill every Agent gets; the template library and an Agent's Skill copies may
// not use this name.
const SkillName = "loopctl"

// ManagerSkillName is the name of the built-in Skill only a project's current Manager gets; like SkillName, it is
// reserved.
const ManagerSkillName = "loop-now-manager"

// BuiltinSkill reports whether name is the name of a built-in Skill, which the template library and an Agent's Skill
// copies may not use.
func BuiltinSkill(name string) bool {
	return name == SkillName || name == ManagerSkillName
}

//go:embed skill.md.tmpl
var skillTemplate string

//go:embed manager.md.tmpl
var managerTemplate string

var files = sync.OnceValue(func() map[string][]byte {
	md, err := Render(buildinfo.Version())
	if err != nil {
		panic(err) // the content depends only on code; tests make sure generation succeeds
	}
	return map[string][]byte{"SKILL.md": md}
})

var managerFiles = sync.OnceValue(func() map[string][]byte {
	md, err := RenderManager()
	if err != nil {
		panic(err) // the content depends only on code; tests make sure generation succeeds
	}
	return map[string][]byte{"SKILL.md": md}
})

// Files returns the files of the built-in Skill loopctl: relative path -> content. The first version only has
// SKILL.md. Each call returns its own copy.
func Files() map[string][]byte { return copyFiles(files()) }

// ManagerFiles returns the files of the built-in Skill loop-now-manager: relative path -> content (only SKILL.md).
// Each call returns its own copy.
func ManagerFiles() map[string][]byte { return copyFiles(managerFiles()) }

func copyFiles(in map[string][]byte) map[string][]byte {
	out := map[string][]byte{}
	for k, v := range in {
		out[k] = append([]byte(nil), v...)
	}
	return out
}

// InboxReminderCommand returns the command the Inbox reminder text asks the Agent to run.
func InboxReminderCommand() string {
	c := commands.Registry().Find("inbox", "list")
	if c == nil {
		panic("command inbox list does not exist")
	}
	return "loopctl " + c.Name() + " --unread"
}

// InboxReadCommand returns the command the Agent is asked to use to read messages one by one when a platform
// reminder names specific messages (followed by the message ID).
func InboxReadCommand() string {
	c := commands.Registry().Find("inbox", "read")
	if c == nil {
		panic("command inbox read does not exist")
	}
	return "loopctl " + c.Name()
}

// Render generates the SKILL.md of loopctl for the given version.
func Render(version string) ([]byte, error) {
	r := commands.Registry()
	return execute(skillTemplate, template.FuncMap{
		"skillName":        func() string { return SkillName },
		"managerSkillName": func() string { return ManagerSkillName },
		"version":          func() string { return version },
		"reminder":         InboxReminderCommand,
		"cmd":              cmdFunc(r),
		"exitCodes":        exitCodes,
		"reference":        func() string { return reference(r) },
	})
}

// RenderManager generates the SKILL.md of loop-now-manager; the loopctl commands it names come from the registry of
// the same version.
func RenderManager() ([]byte, error) {
	return execute(managerTemplate, template.FuncMap{
		"skillName":    func() string { return ManagerSkillName },
		"loopctlSkill": func() string { return SkillName },
		"cmd":          cmdFunc(commands.Registry()),
	})
}

// cmdFunc renders a command path as the command an Agent runs; a command that does not exist or that the Agent
// identity cannot use fails the rendering.
func cmdFunc(r *cli.Registry) func(string) (string, error) {
	return func(path string) (string, error) {
		c := r.Find(strings.Fields(path)...)
		if c == nil {
			return "", fmt.Errorf("guide template refers to unknown command %q", path)
		}
		if !c.AllowedFor(cli.IdentityAgent) {
			return "", fmt.Errorf("guide template refers to command %q, which the Agent identity cannot use", path)
		}
		return "loopctl " + c.Name(), nil
	}
}

func execute(text string, funcs template.FuncMap) ([]byte, error) {
	t, err := template.New("SKILL.md").Option("missingkey=error").Funcs(funcs).Parse(text)
	if err != nil {
		return nil, err
	}
	var buf bytes.Buffer
	if err := t.Execute(&buf, nil); err != nil {
		return nil, err
	}
	return buf.Bytes(), nil
}

func exitCodes() string {
	var b strings.Builder
	b.WriteString("| Exit code | Category | Meaning |\n|---|---|---|\n")
	for _, e := range output.ExitTable() {
		cat := "—"
		if e.Category != "" {
			cat = "`" + string(e.Category) + "`"
		}
		fmt.Fprintf(&b, "| %d | %s | %s |\n", e.Code, cat, e.Description)
	}
	return strings.TrimSuffix(b.String(), "\n")
}

// reference lists every command available to the Agent identity: summary, arguments, options and a usage example
// that parses as is.
func reference(r *cli.Registry) string {
	var sections []string
	for _, c := range r.Commands() {
		if !c.AllowedFor(cli.IdentityAgent) {
			continue
		}
		var items []string
		for _, a := range c.Args {
			items = append(items, fmt.Sprintf("- `<%s>`: %s", a.Name, a.Description))
		}
		for _, f := range c.Flags {
			name := "--" + f.Name
			if f.Type != cli.TypeBool {
				name += " <" + string(f.Type) + ">"
			}
			item := fmt.Sprintf("- `%s`: %s", name, f.Description)
			if f.Repeatable {
				item += " (repeatable, in the order given)"
			}
			if len(f.Values) > 0 {
				item += fmt.Sprintf(" (values: %s)", strings.Join(f.Values, ", "))
			}
			items = append(items, item)
		}
		for _, k := range c.Constraints {
			items = append(items, fmt.Sprintf("- %s: --%s", constraintText(k.Kind), strings.Join(k.Flags, ", --")))
		}
		s := fmt.Sprintf("### loopctl %s\n\n%s\n\nUsage: `%s`", c.Name(), c.Summary, usage(c))
		if len(items) > 0 {
			s += "\n\n" + strings.Join(items, "\n")
		}
		sections = append(sections, s)
	}
	return strings.Join(sections, "\n\n")
}

func constraintText(k cli.ConstraintKind) string {
	switch k {
	case cli.ExactlyOne:
		return "Exactly one of these is required"
	case cli.AtMostOne:
		return "At most one of these"
	case cli.AtLeastOne:
		return "At least one of these is required"
	default:
		return "These must be given together"
	}
}

// usage builds the simplest usage that parses: positional arguments and required options get placeholders, and for
// options where one of two must be given, the first is used.
func usage(c *cli.Command) string {
	parts := []string{"loopctl", c.Name()}
	for _, a := range c.Args {
		if !a.Variadic {
			parts = append(parts, "<"+a.Name+">")
		}
	}
	need := map[string]bool{}
	for _, f := range c.Flags {
		need[f.Name] = f.Required
	}
	for _, k := range c.Constraints {
		if k.Kind == cli.ExactlyOne || k.Kind == cli.AtLeastOne {
			need[k.Flags[0]] = true
		}
	}
	for _, f := range c.Flags {
		if !need[f.Name] {
			continue
		}
		switch {
		case f.Type == cli.TypeBool:
			parts = append(parts, "--"+f.Name)
		case f.Type == cli.TypeInt && f.Required && f.Min != nil:
			parts = append(parts, "--"+f.Name, fmt.Sprint(*f.Min))
		case len(f.Values) > 0:
			parts = append(parts, "--"+f.Name, f.Values[0])
		default:
			parts = append(parts, "--"+f.Name, "<"+f.Name+">")
		}
	}
	return strings.Join(parts, " ")
}
