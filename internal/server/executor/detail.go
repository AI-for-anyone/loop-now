package executor

import (
	"bytes"
	"encoding/json"
	"errors"
	"io"
	"strconv"
	"strings"
	"unicode/utf8"
)

// ChangeDetail builds the detail of a file change request (PermissionRequest.detail): one block per file, separated by
// an empty line; a block is the file's path, notes on what happens to it, then its lines, each marked "-" (removed),
// "+" (added) or " " (unchanged); a line starting with "@@" begins one part of the change.
type ChangeDetail struct{ lines []string }

// File begins the block of a file.
func (d *ChangeDetail) File(path string) {
	if len(d.lines) > 0 {
		d.lines = append(d.lines, "")
	}
	d.lines = append(d.lines, path)
}

// Note adds plain lines: what happens to the file when it is not a plain edit.
func (d *ChangeDetail) Note(text string) { d.lines = append(d.lines, splitLines(text)...) }

// Part begins one part of the change (one edit of several), labelled.
func (d *ChangeDetail) Part(label string) {
	d.lines = append(d.lines, strings.TrimRight("@@ "+label, " "))
}

// Added adds every line of text as added: a new file's content.
func (d *ChangeDetail) Added(text string) { d.mark("+", splitLines(text)) }

// Removed adds every line of text as removed: a deleted file's content.
func (d *ChangeDetail) Removed(text string) { d.mark("-", splitLines(text)) }

// Unified adds a unified diff as it is (its hunks and marked lines), without the file headers before its first hunk.
func (d *ChangeDetail) Unified(diff string) {
	lines := splitLines(diff)
	for len(lines) > 0 && isDiffHeader(lines[0]) {
		lines = lines[1:]
	}
	d.lines = append(d.lines, lines...)
}

// Diff adds the lines of old replaced by new: the lines both share unchanged, the others removed or added.
func (d *ChangeDetail) Diff(old, new string) {
	a, b := splitLines(old), splitLines(new)
	head := 0
	for head < len(a) && head < len(b) && a[head] == b[head] {
		head++
	}
	tail := 0
	for tail < len(a)-head && tail < len(b)-head && a[len(a)-1-tail] == b[len(b)-1-tail] {
		tail++
	}
	d.mark(" ", a[:head])
	d.diffLines(a[head:len(a)-tail], b[head:len(b)-tail])
	d.mark(" ", a[len(a)-tail:])
}

// maxDiffCells bounds the table of a line by line diff; larger changes are shown as all removed, then all added.
const maxDiffCells = 1 << 20

// diffLines adds a longest common subsequence diff of a and b, removals before additions where either fits.
func (d *ChangeDetail) diffLines(a, b []string) {
	n, m := len(a), len(b)
	if n == 0 || m == 0 || n*m > maxDiffCells {
		d.mark("-", a)
		d.mark("+", b)
		return
	}
	// lcs[i*(m+1)+j] is the length of the longest common subsequence of a[i:] and b[j:].
	lcs := make([]int32, (n+1)*(m+1))
	for i := n - 1; i >= 0; i-- {
		for j := m - 1; j >= 0; j-- {
			switch {
			case a[i] == b[j]:
				lcs[i*(m+1)+j] = lcs[(i+1)*(m+1)+j+1] + 1
			case lcs[(i+1)*(m+1)+j] >= lcs[i*(m+1)+j+1]:
				lcs[i*(m+1)+j] = lcs[(i+1)*(m+1)+j]
			default:
				lcs[i*(m+1)+j] = lcs[i*(m+1)+j+1]
			}
		}
	}
	i, j := 0, 0
	for i < n && j < m {
		switch {
		case a[i] == b[j]:
			d.lines = append(d.lines, " "+a[i])
			i, j = i+1, j+1
		case lcs[(i+1)*(m+1)+j] >= lcs[i*(m+1)+j+1]:
			d.lines = append(d.lines, "-"+a[i])
			i++
		default:
			d.lines = append(d.lines, "+"+b[j])
			j++
		}
	}
	d.mark("-", a[i:])
	d.mark("+", b[j:])
}

func (d *ChangeDetail) mark(mark string, lines []string) {
	for _, l := range lines {
		d.lines = append(d.lines, mark+l)
	}
}

// Empty reports whether nothing was added.
func (d *ChangeDetail) Empty() bool { return len(d.lines) == 0 }

func (d *ChangeDetail) String() string { return strings.Join(d.lines, "\n") }

// splitLines splits text at its line breaks; a final line break ends the last line rather than beginning another.
func splitLines(text string) []string {
	if text == "" {
		return nil
	}
	return strings.Split(strings.TrimSuffix(text, "\n"), "\n")
}

// isDiffHeader reports whether line is one of a unified diff's file headers.
func isDiffHeader(line string) bool {
	for _, p := range []string{"diff --git ", "index ", "--- ", "+++ ", "new file mode ", "deleted file mode ", "old mode ",
		"new mode ", "similarity index ", "rename from ", "rename to "} {
		if strings.HasPrefix(line, p) {
			return true
		}
	}
	return false
}

// PrettyJSON is raw JSON indented by two spaces, with its keys in their order and its strings written without HTML
// escapes (< stays <, not \u003c); text that is not JSON is returned as it is, nothing as "".
func PrettyJSON(raw []byte) string {
	if len(bytes.TrimSpace(raw)) == 0 {
		return ""
	}
	dec := json.NewDecoder(bytes.NewReader(raw))
	dec.UseNumber()
	var b strings.Builder
	if err := prettyValue(dec, &b, ""); err != nil {
		return string(raw)
	}
	if _, err := dec.Token(); err != io.EOF {
		return string(raw)
	}
	return b.String()
}

var errNotJSON = errors.New("not JSON")

func prettyValue(dec *json.Decoder, b *strings.Builder, indent string) error {
	tok, err := dec.Token()
	if err != nil {
		return err
	}
	switch v := tok.(type) {
	case json.Delim:
		if v != '{' && v != '[' {
			return errNotJSON
		}
		closing := "}"
		if v == '[' {
			closing = "]"
		}
		b.WriteString(v.String())
		inner, empty := indent+"  ", true
		for dec.More() {
			if !empty {
				b.WriteString(",")
			}
			empty = false
			b.WriteString("\n" + inner)
			if v == '{' {
				key, err := dec.Token()
				if err != nil {
					return err
				}
				s, ok := key.(string)
				if !ok {
					return errNotJSON
				}
				writeJSONString(b, s)
				b.WriteString(": ")
			}
			if err := prettyValue(dec, b, inner); err != nil {
				return err
			}
		}
		if _, err := dec.Token(); err != nil {
			return err
		}
		if !empty {
			b.WriteString("\n" + indent)
		}
		b.WriteString(closing)
	case string:
		writeJSONString(b, v)
	case json.Number:
		b.WriteString(v.String())
	case bool:
		b.WriteString(strconv.FormatBool(v))
	case nil:
		b.WriteString("null")
	default:
		return errNotJSON
	}
	return nil
}

func writeJSONString(b *strings.Builder, s string) {
	var buf bytes.Buffer
	enc := json.NewEncoder(&buf)
	enc.SetEscapeHTML(false)
	_ = enc.Encode(s)
	b.Write(bytes.TrimSuffix(buf.Bytes(), []byte("\n")))
}

// ClipDetail keeps at most MaxPermissionDetail bytes of a detail (see ClipDetailTo).
func ClipDetail(s string) string { return ClipDetailTo(s, MaxPermissionDetail) }

// ClipDetailTo keeps at most max bytes of s. A longer s is cut at the end of a line, with a last line saying how many
// lines were left out ("… 12 more lines not shown"); when no line ends late enough, at a character boundary, saying how
// many characters were left out. The result fits in max and is kept as it is by clipping it again.
func ClipDetailTo(s string, max int) string {
	if len(s) <= max {
		return s
	}
	const linesNote, charsNote = " more lines not shown", " more characters not shown"
	cut := max - len("\n… ") - len(strconv.Itoa(len(s))) - len(charsNote)
	if cut < 0 {
		cut = 0
	}
	for cut > 0 && !utf8.RuneStart(s[cut]) {
		cut--
	}
	if nl := strings.LastIndexByte(s[:cut], '\n'); nl >= 0 && nl >= cut/2 {
		rest := s[nl+1:]
		n := strings.Count(rest, "\n")
		if !strings.HasSuffix(rest, "\n") {
			n++
		}
		return s[:nl] + "\n… " + strconv.Itoa(n) + linesNote
	}
	return s[:cut] + "\n… " + strconv.Itoa(utf8.RuneCountInString(s[cut:])) + charsNote
}
