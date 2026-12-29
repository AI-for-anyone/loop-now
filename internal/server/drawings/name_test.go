package drawings

import (
	"strings"
	"testing"
	"unicode/utf8"
)

// A name from the console is cut of the spaces around it and refused when it cannot be a file's name on some computer
// or leads elsewhere.
func TestNamesFromTheConsole(t *testing.T) {
	for in, want := range map[string]string{
		"Plan": "Plan", "  Plan  ": "Plan", "a..b": "a..b", "🎨": "🎨", "a b": "a b", "Console": "Console", "COM10": "COM10",
		"登录流程":                  "登录流程",                  // check-english: zh (a Chinese name)
		strings.Repeat("图", 80): strings.Repeat("图", 80), // check-english: zh (the longest Chinese name)
	} {
		if got, err := cleanName(in); err != nil || got != want {
			t.Errorf("cleanName(%q) = %q, %v; want %q", in, got, err, want)
		}
	}
	for _, in := range []string{"", "   ", "../x", "..", ".hidden", "a/b", `a\b`, "a:b", "a*b", "a?b", `a"b`, "a<b", "a>b", "a|b", "a\nb", "a\x00b", "a\u0085b",
		strings.Repeat("x", 81), strings.Repeat("x", 300), strings.Repeat("🎨", 80), "CON", "con", "nul", "COM1", "lpt9", "CON.txt", "aux.tar.gz"} {
		if got, err := cleanName(in); err == nil {
			t.Errorf("cleanName(%q) = %q, want an error", in, got)
		}
	}
}

// A taken name gets a number, and still follows the rules.
func TestNumberedNames(t *testing.T) {
	taken := func(names ...string) func(string) bool {
		return func(name string) bool {
			for _, n := range names {
				if strings.EqualFold(n, name) {
					return true
				}
			}
			return false
		}
	}
	long := strings.Repeat("x", 80)
	for _, c := range []struct {
		name, want string
		taken      []string
	}{
		{"Plan", "Plan", nil},
		{"Plan", "Plan 2", []string{"plan"}},
		{"Plan", "Plan 4", []string{"Plan", "Plan 2", "PLAN 3"}},
		{"Plan 2", "Plan 3", []string{"Plan", "Plan 2"}},
		{"Q3 2026", "Q3 2026 2", []string{"Q3 2026"}},
		{"Step 2", "Step 2 2", []string{"Step 2"}},
		{long, long[:78] + " 2", []string{long}},
	} {
		got := freeName(c.name, taken(c.taken...))
		if got != c.want {
			t.Errorf("freeName(%q) with %q taken = %q, want %q", c.name, c.taken, got, c.want)
		}
		if utf8.RuneCountInString(got) > maxNameRunes {
			t.Errorf("%q is too long", got)
		}
	}
}
