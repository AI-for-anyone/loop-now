package agentactivity

import (
	"strings"
	"testing"
	"unicode/utf8"
)

func TestReplyLine(t *testing.T) {
	for name, c := range map[string]struct{ in, want string }{
		"empty":                          {"", ""},
		"only space":                     {" \n\t\n", ""},
		"plain":                          {"Two pages moved over.\nThe rest later.", "Two pages moved over."},
		"blank lines first":              {"\n\n  Done.  \n", "Done."},
		"heading":                        {"## Result\n\nAll good", "Result"},
		"closed heading":                 {"# Result #", "Result"},
		"no heading without a space":     {"#7 is merged", "#7 is merged"},
		"list":                           {"- first\n- second", "first"},
		"numbered":                       {"1. first\n2. second", "first"},
		"a year is no list":              {"2026. It was a good year", "2026. It was a good year"},
		"task list":                      {"- [x] built", "built"},
		"quote with a list":              {"> * said", "said"},
		"rule first":                     {"---\nAfter the rule", "After the rule"},
		"bold, italic, struck":           {"**Done**: _three_ of *four* and ~~five~~", "Done: three of four and five"},
		"bold around code":               {"**Ran `npm test`** twice", "Ran npm test twice"},
		"both":                           {"***Done***", "Done"},
		"code keeps its signs":           {"Set `a_b_c` and `**kw**`", "Set a_b_c and **kw**"},
		"double backquotes":              {"Use ``a`b`` here", "Use a`b here"},
		"names keep their underscores":   {"left_side_menu and a__b__c", "left_side_menu and a__b__c"},
		"sums keep their stars":          {"2 * 3 * 4 = 24", "2 * 3 * 4 = 24"},
		"link":                           {"See [the plan](docs/PLAN.md \"title\") now", "See the plan now"},
		"link with brackets in its path": {"See [it](a_(b).md).", "See it."},
		"reference link":                 {"See [the plan][1]", "See the plan"},
		"plain brackets":                 {"[note] fine", "[note] fine"},
		"image":                          {"![the chart](a.png)", "the chart"},
		"image without words":            {"![](a.png)\nThe chart", "The chart"},
		"autolink":                       {"At <https://loop-now.app/a_b_c>", "At https://loop-now.app/a_b_c"},
		"tags":                           {"<details><summary>More</summary>", "More"},
		"comment":                        {"<!-- hidden -->\nSeen", "Seen"},
		"less than":                      {"a < b and c > d", "a < b and c > d"},
		"escapes":                        {`\*not bold\* \[x\]`, "*not bold* [x]"},
		"entities":                       {"a &amp; b", "a & b"},
		"table":                          {"| Page | State |\n|---|---|\n| a | b |", "Page · State"},
		"table rule first":               {"|:--|--:|\n| a | b |", "a · b"},
		"code block":                     {"```go\n// a_b *c*\nx()\n```", "// a_b *c*"},
		"tilde block":                    {"~~~\nnpm test\n~~~", "npm test"},
		"empty code block":               {"```\n```\nDone", "Done"},
		"control signs":                  {"a\tb\x00c\u0085d", "a b c d"},
		"many spaces":                    {"a    b", "a b"},
		"windows line ends":              {"one\r\ntwo", "one"},
		"other languages":                {"**两个页面**已经改好。\n剩下的明天", "两个页面已经改好。"}, // check-english: zh (a reply in the person's language)
	} {
		if got := ReplyLine(c.in); got != c.want {
			t.Errorf("%s: ReplyLine(%q) = %q, want %q", name, c.in, got, c.want)
		}
	}
}

// A line has at most 160 characters, whatever they are; a cut one ends with an ellipsis.
func TestLinesAreCut(t *testing.T) {
	for name, line := range map[string]func(string) string{"reply": ReplyLine, "plain": PlainLine} {
		exact := strings.Repeat("字", MaxChars) // check-english: zh (characters of several bytes)
		if got := line(exact); got != exact {
			t.Errorf("%s: %d characters were cut", name, MaxChars)
		}
		got := line(exact + "x")
		if utf8.RuneCountInString(got) != MaxChars || !strings.HasSuffix(got, "…") {
			t.Errorf("%s: %d characters ending %q", name, utf8.RuneCountInString(got), got[len(got)-6:])
		}
	}
}

// PlainLine takes a line as it is: an error's names keep their signs.
func TestPlainLine(t *testing.T) {
	for in, want := range map[string]string{
		"\n  exec: __main__.py *failed*\nTraceback": "exec: __main__.py *failed*",
		"a\tb\r\nc": "a b",
		" ":         "",
	} {
		if got := PlainLine(in); got != want {
			t.Errorf("PlainLine(%q) = %q, want %q", in, got, want)
		}
	}
}
