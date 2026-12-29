package progress

import (
	_ "embed"
	"encoding/json"
	"slices"
	"strconv"
	"strings"
	"sync"
	"unicode"
)

// The editor's handwriting, measured (drawing-helper/scripts/letter-widths.mjs): characters by their width in thousandths
// of the font's size, without those that are as wide as usualWidth says.
//
//go:embed widths.json
var widthsFile []byte

type letters struct {
	from, to rune
	width    float64 // of the font's size
}

var letterWidths = sync.OnceValue(func() []letters {
	var table map[string]string
	if err := json.Unmarshal(widthsFile, &table); err != nil {
		panic(err) // a file of this package
	}
	var out []letters
	for width, ranges := range table {
		w, _ := strconv.Atoi(width)
		for _, r := range strings.Fields(ranges) {
			first, last, some := strings.Cut(r, "-")
			if !some {
				last = first
			}
			from, _ := strconv.ParseInt(first, 16, 32)
			to, _ := strconv.ParseInt(last, 16, 32)
			out = append(out, letters{rune(from), rune(to), float64(w) / 1000})
		}
	}
	slices.SortFunc(out, func(a, b letters) int { return int(a.from - b.from) })
	return out
})

var wide = []*unicode.RangeTable{unicode.Han, unicode.Hiragana, unicode.Katakana, unicode.Hangul, unicode.Bopomofo, unicode.Yi}

func usualWidth(r rune) float64 {
	switch {
	case unicode.In(r, wide...), r >= 0x3000 && r <= 0x303f, r >= 0xff00 && r <= 0xff60, r >= 0xffe0 && r <= 0xffe6:
		return 1
	case r >= 0x1f000 && r < 0x20000:
		return 1.1
	}
	return 0.6
}

// joined reports whether a character is drawn with the one before it: an accent, the parts that make one emoji of
// several.
func joined(r rune) bool {
	return unicode.In(r, unicode.M, unicode.Cf) || (r >= 0x1f3fb && r <= 0x1f3ff)
}

func letterWidth(r rune) float64 {
	if joined(r) || unicode.IsControl(r) {
		return 0
	}
	table := letterWidths()
	at, found := slices.BinarySearchFunc(table, r, func(l letters, r rune) int {
		switch {
		case l.to < r:
			return -1
		case l.from > r:
			return 1
		}
		return 0
	})
	if found {
		return table[at].width
	}
	return usualWidth(r)
}

// textWidth is how wide the editor draws a line of handwriting of a size, but for what it moves some letters together. An
// emoji made of several counts as all of them, which is more.
func textWidth(line string, size float64) float64 {
	sum := 0.0
	for _, r := range line {
		sum += letterWidth(r)
	}
	return sum * size
}

func widest(lines []string, size float64) float64 {
	most := 0.0
	for _, line := range lines {
		most = max(most, textWidth(line, size))
	}
	return most
}

// What no line begins with, and what none ends with. check-english: zh (Chinese signs)
const (
	closing = "，。、；：？！）》」』】〉”’…·,.;:?!)]}%"
	opening = "（《「『【〈“‘([{"
)

// pieces are the parts of a text between which a line can end: words of Latin letters stay whole, a sign that no line
// begins with belongs to what is before it.
func pieces(text string) []string {
	var out []string
	latin := func(r rune) bool { return r < 0x3000 && !unicode.IsSpace(r) && !unicode.In(r, wide...) }
	var last rune
	for _, r := range text {
		if len(out) > 0 {
			space, before := unicode.IsSpace(r), unicode.IsSpace(last)
			if joined(r) || last == 0x200d || space == before && (space || latin(r) && latin(last) || strings.ContainsRune(closing, r) || strings.ContainsRune(opening, last)) {
				out[len(out)-1] += string(r)
				last = r
				continue
			}
		}
		out = append(out, string(r))
		last = r
	}
	return out
}

// wrap breaks a text into lines of at most width; what does not fit into most lines (0: any number) ends with "…".
func wrap(text string, size, width float64, most int) []string {
	var lines []string
	for _, paragraph := range strings.Split(text, "\n") {
		line, used := "", 0.0
		next := func() {
			lines = append(lines, strings.TrimRight(line, " \t"))
			line, used = "", 0
		}
		for _, piece := range pieces(strings.TrimSpace(paragraph)) {
			w := textWidth(piece, size)
			if used+w > width && line != "" && strings.TrimSpace(piece) != "" {
				next()
			}
			if line == "" && strings.TrimSpace(piece) == "" {
				continue
			}
			for w > width && strings.TrimSpace(piece) != "" { // longer than a line of its own
				head := fitting(piece, size, width)
				line = head
				next()
				piece = piece[len(head):]
				w = textWidth(piece, size)
			}
			line, used = line+piece, used+w
		}
		next()
	}
	if most == 0 || len(lines) <= most {
		return lines
	}
	lines = lines[:most]
	lines[most-1] = cut(lines[most-1], size, width)
	return lines
}

// fitting is as much of the beginning of a text as fits into a width, at least one character.
func fitting(text string, size, width float64) string {
	used := 0.0
	for at, r := range text {
		used += letterWidth(r) * size
		if used > width && at > 0 {
			return text[:at]
		}
	}
	return text
}

// cut ends a line that goes on with "…", within a width.
func cut(line string, size, width float64) string {
	const more = "…"
	head := fitting(line, size, width-textWidth(more, size))
	return strings.TrimRight(head, " \t"+closing) + more
}
