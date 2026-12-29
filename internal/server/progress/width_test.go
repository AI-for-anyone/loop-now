package progress

import (
	"slices"
	"testing"
)

// check-english: zh (how Chinese is measured and broken into lines)
func TestTextWidth(t *testing.T) {
	for _, c := range []struct {
		text string
		want float64
	}{
		{"", 0}, {"中文字", 60}, {"，", 20}, {"e\u0301", textWidth("e", 20)}, {"👩‍👩‍👧", 66}, {"⚠️", textWidth("⚠", 20)},
	} {
		if got := textWidth(c.text, 20); got < c.want-0.01 || got > c.want+0.01 {
			t.Errorf("%q is %.2f wide, want %.2f", c.text, got, c.want)
		}
	}
	if a, w := textWidth("i", 20), textWidth("W", 20); a <= 0 || w < 2*a {
		t.Errorf("i is %.2f and W %.2f wide", a, w)
	}
}

// check-english: zh (how Chinese is measured and broken into lines)
func TestWrap(t *testing.T) {
	for _, c := range []struct {
		name, text string
		most       int
		want       []string
	}{
		{"short", "#8 Night mode", 2, []string{"#8 Night mode"}},
		{"words stay whole", "#10 Make the search field on the home page larger", 2, []string{"#10 Make the search field on the", "home page larger"}},
		{"cut", "#10 Make the search field on the home page larger, on the phone too, and in the panel", 2, []string{"#10 Make the search field on the", "home page larger, on the phone…"}},
		{"Chinese", "#726 每个 Agent 都会画，图出现在回复里", 2, []string{"#726 每个 Agent 都会画，图出现在", "回复里"}},
		{"no line begins with a comma", "一二三四五六七八九十一二三四五六七，八九", 2, []string{"一二三四五六七八九十一二三四五六", "七，八九"}},
		{"a long address", "https://example.com/a/very/long/address/that/does/not/fit/anywhere", 3, nil},
		{"lines of its own", "one\ntwo", 0, []string{"one", "two"}},
		{"all of it", "one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen", 0, nil},
	} {
		got := wrap(c.text, 18, 306, c.most)
		if c.want != nil && !slices.Equal(got, c.want) {
			t.Errorf("%s: %q, want %q", c.name, got, c.want)
		}
		for _, line := range got {
			if w := textWidth(line, 18); w > 306 {
				t.Errorf("%s: %q is %.1f wide", c.name, line, w)
			}
		}
		if c.most > 0 && len(got) > c.most {
			t.Errorf("%s: %d lines", c.name, len(got))
		}
	}
}
