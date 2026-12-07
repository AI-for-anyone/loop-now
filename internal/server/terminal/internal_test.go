package terminal

import (
	"slices"
	"strings"
	"testing"
)

func TestTitleParser(t *testing.T) {
	var tp titleParser
	if _, ok := tp.feed([]byte("plain \x1b[1mbold\x1b[0m")); ok {
		t.Fatal("no title in plain output")
	}
	// Split across reads, ended by BEL.
	if _, ok := tp.feed([]byte("x\x1b]0;vim ma")); ok {
		t.Fatal("not finished yet")
	}
	if title, ok := tp.feed([]byte("in.go\x07rest")); !ok || title == nil || *title != "vim main.go" {
		t.Fatalf("BEL: %v %v", title, ok)
	}
	// OSC 2 ended by ST, control characters dropped; OSC 7 (a folder) is not a title.
	// check-english: zh (a title in Chinese must stay whole UTF-8)
	if title, ok := tp.feed([]byte("\x1b]7;file:///tmp\x07\x1b]2;top\x01 - 中文\x1b\\")); !ok || *title != "top - 中文" { // check-english: zh (a title in Chinese must stay whole UTF-8)
		t.Fatalf("ST: %v %v", title, ok)
	}
	if title, ok := tp.feed([]byte("\x1b]0;\x07")); !ok || title != nil {
		t.Fatalf("an empty title clears it: %v %v", title, ok)
	}
	long := strings.Repeat("é", 300)
	if title, ok := tp.feed([]byte("\x1b]0;" + long + "\x07")); !ok || len([]rune(*title)) != maxTitleLength {
		t.Fatalf("cut to %d characters: %v", maxTitleLength, ok)
	}
}

func TestLocale(t *testing.T) {
	none := func() string { return "" }
	if got := localeFrom([]string{"PATH=/bin", "LANG=zh_CN.UTF-8", "LC_CTYPE=UTF-8", "LC_BAD=a b", "LOOP_NOW_X=1"}, none); !slices.Equal(got, []string{"LANG=zh_CN.UTF-8", "LC_CTYPE=UTF-8"}) {
		t.Fatalf("from the environment: %v", got)
	}
	if got := localeFrom([]string{"PATH=/bin"}, func() string { return "zh_CN.UTF-8" }); !slices.Equal(got, []string{"LANG=zh_CN.UTF-8"}) {
		t.Fatalf("from the system: %v", got)
	}
	if got := localeFrom([]string{"LC_CTYPE=UTF-8"}, none); !slices.Equal(got, []string{"LC_CTYPE=UTF-8", "LANG=en_US.UTF-8"}) {
		t.Fatalf("the default: %v", got)
	}
}

// TestASlowConsoleIsDropped: output never waits for a console; one that falls too far behind is closed with 4001.
func TestASlowConsoleIsDropped(t *testing.T) {
	v := newViewer(nil, Computer())
	chunk := make([]byte, 64<<10)
	for range maxPending / len(chunk) {
		v.push(item{data: chunk})
	}
	if v.closing != nil {
		t.Fatal("not dropped at the limit")
	}
	v.push(item{data: chunk})
	if v.closing == nil || v.closing.code != CloseTooSlow || v.pending != 0 || v.items != nil {
		t.Fatalf("dropped past the limit: %+v", v.closing)
	}
	v.push(item{data: chunk})
	if v.items != nil {
		t.Fatal("nothing queued after the drop")
	}
}

func TestRecentStartsAtALine(t *testing.T) {
	b := []byte("aaaa\nbbbb\ncccc\n")
	if got := string(recent(b, 8)); got != "cccc\n" {
		t.Fatalf("%q", got)
	}
	if got := string(recent(b, 100)); got != string(b) {
		t.Fatalf("%q", got)
	}
}
