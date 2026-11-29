package executor

import (
	"strconv"
	"strings"
	"testing"
	"unicode/utf8"
)

// The diff of two texts marks each line removed, added or unchanged, in order.
func TestChangeDetailDiff(t *testing.T) {
	var d ChangeDetail
	d.File("/w/index.html")
	d.Diff("<g class=\"wing\">\n<path d=\"M0\"/>\n</g>\n", "<g class=\"wing\">\n<path d=\"M1\"/>\n<path d=\"M2\"/>\n</g>\n")
	want := "/w/index.html\n" +
		" <g class=\"wing\">\n" +
		"-<path d=\"M0\"/>\n" +
		"+<path d=\"M1\"/>\n" +
		"+<path d=\"M2\"/>\n" +
		" </g>"
	if got := d.String(); got != want {
		t.Fatalf("got\n%s\nwant\n%s", got, want)
	}
}

// Empty sides are all added or all removed; an empty line still has its mark.
func TestChangeDetailDiffEmptySides(t *testing.T) {
	var d ChangeDetail
	d.File("/w/a.txt")
	d.Diff("", "one\n\nthree")
	d.File("/w/b.txt")
	d.Diff("gone\n", "")
	want := "/w/a.txt\n+one\n+\n+three\n\n/w/b.txt\n-gone"
	if got := d.String(); got != want {
		t.Fatalf("got %q want %q", got, want)
	}
}

// Notes, parts and whole contents: blocks are separated by an empty line, parts start with @@.
func TestChangeDetailBlocks(t *testing.T) {
	var d ChangeDetail
	d.File("/w/a.go")
	d.Note("Replaces every occurrence")
	d.Part("Edit 1 of 2")
	d.Diff("a", "b")
	d.Part("Edit 2 of 2")
	d.Diff("c", "d")
	d.File("/w/new.md")
	d.Note("New file")
	d.Added("- item\n+ other\n")
	d.File("/w/old.md")
	d.Removed("bye")
	want := "/w/a.go\nReplaces every occurrence\n@@ Edit 1 of 2\n-a\n+b\n@@ Edit 2 of 2\n-c\n+d\n\n" +
		"/w/new.md\nNew file\n+- item\n++ other\n\n/w/old.md\n-bye"
	if got := d.String(); got != want {
		t.Fatalf("got\n%s\nwant\n%s", got, want)
	}
}

// A unified diff keeps its hunks and marked lines; the file headers before the first hunk are left out (the block
// names the file).
func TestChangeDetailUnified(t *testing.T) {
	var d ChangeDetail
	d.File("/w/a.go")
	d.Unified("diff --git a/a.go b/a.go\nindex 1..2\n--- a/a.go\n+++ b/a.go\n@@ -1,3 +1,3 @@\n keep\n-old\n+new\n\\ No newline at end of file\n")
	want := "/w/a.go\n@@ -1,3 +1,3 @@\n keep\n-old\n+new\n\\ No newline at end of file"
	if got := d.String(); got != want {
		t.Fatalf("got\n%s\nwant\n%s", got, want)
	}
}

// Large texts that differ everywhere are not diffed line by line: all old lines are removed, then all new ones added.
func TestChangeDetailDiffLarge(t *testing.T) {
	var old, new strings.Builder
	for i := 0; i < 2000; i++ {
		old.WriteString("o\n")
		new.WriteString("n\n")
	}
	var d ChangeDetail
	d.File("/w/big")
	d.Diff(old.String(), new.String())
	lines := strings.Split(d.String(), "\n")
	if len(lines) != 4001 || lines[1] != "-o" || lines[2000] != "-o" || lines[2001] != "+n" || lines[4000] != "+n" {
		t.Fatalf("%d lines: %q … %q", len(lines), lines[:3], lines[len(lines)-2:])
	}
}

// A shared start and end are unchanged lines even when the middle is too large to diff.
func TestChangeDetailDiffLargeKeepsCommonEnds(t *testing.T) {
	var old, new strings.Builder
	old.WriteString("head\n")
	new.WriteString("head\n")
	for i := 0; i < 2000; i++ {
		old.WriteString("o\n")
		new.WriteString("n\n")
	}
	old.WriteString("tail\n")
	new.WriteString("tail\n")
	var d ChangeDetail
	d.Diff(old.String(), new.String())
	lines := strings.Split(d.String(), "\n")
	if lines[0] != " head" || lines[1] != "-o" || lines[len(lines)-1] != " tail" || lines[len(lines)-2] != "+n" {
		t.Fatalf("%q … %q", lines[:2], lines[len(lines)-2:])
	}
}

// JSON keeps its keys in order and its characters as they are: no \u003c for <, no escaped HTML.
func TestPrettyJSON(t *testing.T) {
	got := PrettyJSON([]byte(`{"z":1,"query":"<b>a & b</b>","list":[1.50,true,null,"\u003ctag\u003e \u0026 more"],"empty":{},"none":[]}`))
	want := "{\n  \"z\": 1,\n  \"query\": \"<b>a & b</b>\",\n  \"list\": [\n    1.50,\n    true,\n    null,\n    \"<tag> & more\"\n  ],\n" +
		"  \"empty\": {},\n  \"none\": []\n}"
	if got != want {
		t.Fatalf("got\n%s\nwant\n%s", got, want)
	}
	if got := PrettyJSON([]byte("not json <x>")); got != "not json <x>" {
		t.Fatalf("not JSON stays as it is: %q", got)
	}
	if got := PrettyJSON(nil); got != "" {
		t.Fatalf("nothing: %q", got)
	}
}

// A detail over the limit is cut at a line's end and says how many lines were left out; the result fits the limit.
func TestClipDetailSaysWhatIsLeftOut(t *testing.T) {
	var b strings.Builder
	for i := 0; i < 3000; i++ {
		b.WriteString("+line of the new file ü\n")
	}
	s := b.String()
	got := ClipDetail(s)
	if len(got) > MaxPermissionDetail || !utf8.ValidString(got) {
		t.Fatalf("%d bytes, valid %v", len(got), utf8.ValidString(got))
	}
	kept := strings.Count(got, "+line of the new file ü\n")
	note := got[strings.LastIndex(got, "\n")+1:]
	if want := "… " + strconv.Itoa(3000-kept) + " more lines not shown"; note != want {
		t.Fatalf("note %q, want %q", note, want)
	}
	if ClipDetail(got) != got {
		t.Fatal("clipping again changes nothing")
	}
	if short := "a\nb"; ClipDetail(short) != short {
		t.Fatal("a short detail is kept")
	}
}

// One long line is cut at a character boundary and says how many characters were left out.
func TestClipDetailOneLongLine(t *testing.T) {
	s := strings.Repeat("é", 100)
	got := ClipDetailTo(s, 60)
	if len(got) > 60 || !utf8.ValidString(got) || !strings.HasSuffix(got, " more characters not shown") {
		t.Fatalf("%q", got)
	}
	kept := strings.Count(got, "é")
	if !strings.HasSuffix(got, "\n… "+strconv.Itoa(100-kept)+" more characters not shown") {
		t.Fatalf("%q", got)
	}
}
