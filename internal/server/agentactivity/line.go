package agentactivity

import (
	"html"
	"regexp"
	"strings"
	"unicode"
)

// MaxChars is the most characters (Unicode code points) a line has.
const MaxChars = 160

// maxSource is how much of one source line is looked at: a line is cut to MaxChars anyway, and its links and signs take
// some room.
const maxSource = 2000

var (
	listMark    = regexp.MustCompile(`^(?:[-*+]|[0-9]{1,3}[.)])\s+(?:\[[ xX]\]\s+)?`)
	headingMark = regexp.MustCompile(`^#{1,6}(?:\s+|$)`)
	headingEnd  = regexp.MustCompile(`\s+#+$`)
	tableRule   = regexp.MustCompile(`^\|?\s*:?-+:?\s*(?:\|\s*:?-+:?\s*)+\|?$`)

	comment  = regexp.MustCompile(`<!--.*?(?:-->|$)`)
	image    = regexp.MustCompile(`!\[([^\[\]]*)\]\((?:[^()]|\([^()]*\))*\)`)
	link     = regexp.MustCompile(`\[([^\[\]]*)\]\((?:[^()]|\([^()]*\))*\)`)
	refLink  = regexp.MustCompile(`\[([^\[\]]+)\]\[[^\[\]]*\]`)
	autolink = regexp.MustCompile(`<((?:https?|mailto):[^<>\s]+)>`)
	brTag    = regexp.MustCompile(`(?i)<br\s*/?>`)
	tag      = regexp.MustCompile(`</?[A-Za-z][A-Za-z0-9-]*(?:\s[^<>]*)?/?>`)

	// Emphasis, the longer signs first. A star or an underscore counts only at the edge of a word, so sums and names
	// such as left_side_menu keep theirs.
	emphasis = []*regexp.Regexp{
		regexp.MustCompile(`()\*\*\*([^\s*](?:.*?[^\s*])?)\*\*\*()`),
		regexp.MustCompile(`()\*\*([^\s*](?:.*?[^\s*])?)\*\*()`),
		regexp.MustCompile(`(^|\W)__([^\s_](?:.*?[^\s_])?)__($|\W)`),
		regexp.MustCompile(`()~~([^\s~](?:.*?[^\s~])?)~~()`),
		regexp.MustCompile(`(^|[^\w*])\*([^\s*](?:[^*]*[^\s*])?)\*()`),
		regexp.MustCompile(`(^|\W)_([^\s_](?:.*?[^\s_])?)_($|\W)`),
	}
)

// ReplyLine is the first line of a reply that says something, without its Markdown and at most MaxChars characters;
// empty when there is none. Text in backquotes and code blocks keeps its signs.
func ReplyLine(reply string) string {
	fence := ""
	for line := range strings.Lines(reply) {
		line = strings.TrimSpace(clipRunes(line, maxSource))
		if line == "" {
			continue
		}
		if fence != "" {
			if strings.HasPrefix(line, fence) && strings.Trim(line, fence[:1]) == "" {
				fence = ""
			} else if said := tidy(line); said != "" {
				return said
			}
			continue
		}
		if fence = fenceOf(line); fence != "" {
			continue
		}
		if said := tidy(withoutMarkdown(line)); said != "" {
			return said
		}
	}
	return ""
}

// PlainLine is the first line of text that says something, as it is and at most MaxChars characters.
func PlainLine(text string) string {
	for line := range strings.Lines(text) {
		if said := tidy(clipRunes(line, maxSource)); said != "" {
			return said
		}
	}
	return ""
}

// tidy makes one line for display: control characters become spaces, runs of space one, and it is cut to MaxChars.
func tidy(line string) string {
	line = strings.Join(strings.Fields(strings.Map(func(r rune) rune {
		if unicode.IsControl(r) {
			return ' '
		}
		return r
	}, line)), " ")
	if cut := clipRunes(line, MaxChars); cut != line {
		return strings.TrimSpace(clipRunes(line, MaxChars-1)) + "…"
	}
	return line
}

func clipRunes(s string, n int) string {
	for i := range s {
		if n == 0 {
			return s[:i]
		}
		n--
	}
	return s
}

// fenceOf is the sign that ends the code block this line begins; empty when it begins none.
func fenceOf(line string) string {
	for _, sign := range []string{"`", "~"} {
		rest := strings.TrimLeft(line, sign)
		if n := len(line) - len(rest); n >= 3 && !(sign == "`" && strings.Contains(rest, sign)) {
			return strings.Repeat(sign, n)
		}
	}
	return ""
}

func withoutMarkdown(line string) string {
	for {
		was := line
		line = strings.TrimSpace(strings.TrimPrefix(line, ">"))
		if isRule(line) || tableRule.MatchString(line) {
			return ""
		}
		line = listMark.ReplaceAllString(line, "")
		if mark := headingMark.FindString(line); mark != "" {
			line = headingEnd.ReplaceAllString(line[len(mark):], "")
		}
		if line == was {
			break
		}
	}
	line, held := holdLiterals(line)
	if len(line) > 1 && strings.HasPrefix(line, "|") && strings.HasSuffix(line, "|") {
		cells := []string{}
		for cell := range strings.SplitSeq(strings.Trim(line, "|"), "|") {
			if cell = strings.TrimSpace(cell); cell != "" {
				cells = append(cells, cell)
			}
		}
		line = strings.Join(cells, " · ")
	}
	line = comment.ReplaceAllString(line, "")
	line = image.ReplaceAllString(line, "$1")
	line = link.ReplaceAllString(line, "$1")
	line = refLink.ReplaceAllString(line, "$1")
	line = autolink.ReplaceAllStringFunc(line, func(s string) string { return held.hold(s[1 : len(s)-1]) })
	line = brTag.ReplaceAllString(line, " ")
	line = tag.ReplaceAllString(line, "")
	for _, sign := range emphasis {
		// Again for neighbours: a match takes the character between them.
		for range 3 {
			next := sign.ReplaceAllString(line, "${1}${2}${3}")
			if next == line {
				break
			}
			line = next
		}
	}
	return held.back(html.UnescapeString(line))
}

// isRule reports a line that only draws: a rule, or the underline of a heading.
func isRule(line string) bool {
	line = strings.ReplaceAll(line, " ", "")
	return len(line) >= 3 && strings.Contains("-*_=", line[:1]) && strings.Trim(line, line[:1]) == ""
}

// literals are parts of a line that are no Markdown (code, escaped signs, addresses); each is held as one character of
// a private range while the rest is worked on.
type literals struct{ parts []string }

const (
	firstLiteral = 0xF0000
	lastLiteral  = 0xFFFFD
)

func (l *literals) hold(s string) string {
	l.parts = append(l.parts, s)
	return string(rune(firstLiteral + len(l.parts) - 1))
}

func (l *literals) back(s string) string {
	if len(l.parts) == 0 {
		return s
	}
	var b strings.Builder
	for _, r := range s {
		if i := int(r) - firstLiteral; i >= 0 && i < len(l.parts) {
			b.WriteString(l.parts[i])
		} else {
			b.WriteRune(r)
		}
	}
	return b.String()
}

// holdLiterals takes code in backquotes and escaped signs out of the line.
func holdLiterals(line string) (string, *literals) {
	held := &literals{}
	line = strings.Map(func(r rune) rune {
		if r >= firstLiteral && r <= lastLiteral {
			return -1
		}
		return r
	}, line)
	var b strings.Builder
	for i := 0; i < len(line); {
		switch c := line[i]; {
		case c == '\\' && i+1 < len(line) && line[i+1] < 0x80 && unicode.In(rune(line[i+1]), unicode.P, unicode.S):
			b.WriteString(held.hold(line[i+1 : i+2]))
			i += 2
		case c == '`':
			n := len(line[i:]) - len(strings.TrimLeft(line[i:], "`"))
			body, after, ok := cutTicks(line[i+n:], n)
			if !ok {
				b.WriteString(line[i : i+n])
				i += n
				continue
			}
			if t := strings.TrimSpace(body); t != "" {
				body = t
			}
			b.WriteString(held.hold(body))
			i = len(line) - len(after)
		default:
			b.WriteByte(c)
			i++
		}
	}
	return b.String(), held
}

// cutTicks cuts s at the first run of exactly n backquotes.
func cutTicks(s string, n int) (before, after string, ok bool) {
	for i := 0; i < len(s); {
		if s[i] != '`' {
			i++
			continue
		}
		run := len(s[i:]) - len(strings.TrimLeft(s[i:], "`"))
		if run == n {
			return s[:i], s[i+run:], true
		}
		i += run
	}
	return "", "", false
}
