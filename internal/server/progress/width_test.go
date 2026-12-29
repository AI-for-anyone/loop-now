package progress

import (
	"encoding/json"
	"maps"
	"math"
	"math/rand/v2"
	"slices"
	"strconv"
	"strings"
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

// The widths in Go are those the editor measures: made-up words of every kind never reach the edge of their card.
//
// check-english: zh (words of a card can be Chinese, or both)
func TestWidthsWithTheHelper(t *testing.T) {
	h := realHelper(t)
	random := rand.New(rand.NewPCG(7, 26))
	pick := func(from []string) string { return from[random.IntN(len(from))] }
	latin := strings.Fields("The quick Manager WIDE MMMMWWWW illicit filling il1|! notes-app v0.9.0 (beta) and/or 100% e.g. “quoted” AVATAR Tooltip… naïve façade Привет Ωmega")
	chinese := strings.Fields("进度图 自己 跟着任务变， 左边的 列表 可以拖动 。 “这个先做” 《说明》 （新） 手机上也能点到！ 登录页改版 、 每个人都会画 繁體字 ー カタカナ 한국어")
	long := strings.Fields("https://loop-now.app/zh/guides/how-to-draw-the-progress-of-a-project?from=start&utm_source=newsletter internal/server/progress/width_test.go someVeryLongIdentifierWithoutAnyPlaceToBreakItAtAllReally_and_more_of_it")
	emoji := strings.Fields("🎉 👩‍👩‍👧 🇨🇳 ✅ 👍🏽 ⌘Z ⌥↑ → ① ★ 🐙 ❤️")
	kinds := map[string][][]string{"English": {latin}, "Chinese": {chinese}, "both": {latin, chinese}, "long": {long, latin}, "emoji": {emoji, chinese, latin}}
	type line struct {
		kind, words string
		size, width float64
	}
	var all []line
	var add []json.RawMessage
	for _, kind := range slices.Sorted(maps.Keys(kinds)) {
		for n := range 60 {
			var words []string
			for range 1 + random.IntN(9) {
				words = append(words, pick(kinds[kind][random.IntN(len(kinds[kind]))]))
			}
			text := "#" + strconv.Itoa(700+n) + " " + strings.Join(words, []string{"", " "}[random.IntN(2)])
			for _, at := range []struct {
				size float64
				most int
			}{{wordsSize, 2}, {stepSize, 1}} {
				for _, l := range wrap(text, at.size, cardWidth-2*sidePad, at.most) {
					all = append(all, line{kind, l, at.size, textWidth(l, at.size)})
					raw, _ := json.Marshal(map[string]any{"type": "text", "id": strconv.Itoa(len(add)), "x": 0, "y": 40 * len(add), "text": l, "fontSize": at.size})
					add = append(add, raw)
				}
			}
		}
	}
	c, err := h.Add(ctx, nil, add, "")
	if err != nil {
		t.Fatal(err)
	}
	if len(c.Changed) != len(all) {
		t.Fatalf("%d lines, %d elements", len(all), len(c.Changed))
	}
	worst := map[string]float64{}
	for _, raw := range c.Changed {
		var e struct {
			ID    string
			Width float64
		}
		if err := json.Unmarshal(raw, &e); err != nil {
			t.Fatal(err)
		}
		i, _ := strconv.Atoi(e.ID)
		l := all[i]
		if e.Width > cardWidth-sidePad {
			t.Errorf("%q is %.0f wide at %.0f, the card has %.0f", l.words, e.Width, l.size, cardWidth)
		}
		worst[l.kind] = max(worst[l.kind], math.Abs(e.Width-l.width))
	}
	t.Logf("%d lines; the largest difference by kind: %v", len(all), worst)
}
