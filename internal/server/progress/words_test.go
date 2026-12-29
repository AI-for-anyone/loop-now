package progress

import (
	"testing"
	"time"
)

// check-english: zh (the words in both languages, and which one a drawing is in)
func TestWhichLanguage(t *testing.T) {
	zh, en := []string{"换掉旧截图", "Codex 能切 Fast", "整理接口文档"}, []string{"Replace the old pictures", "Night mode", "Sort the docs"}
	for _, c := range []struct {
		name  string
		now   string
		texts []string
		want  string
	}{
		{"Chinese", "", zh, "zh"}, {"English", "", en, "en"}, {"nothing", "", nil, "en"},
		{"mostly Chinese", "", append(zh[:3:3], en[0]), "zh"},
		{"one English among Chinese", "zh", append(zh[:3:3], en[0]), "zh"},
		{"half is not enough to change", "zh", append(zh[:3:3], en...), "zh"},
		{"two thirds are", "zh", append(zh[:1:1], en...), "en"},
		{"a Latin word in a Chinese sentence", "", []string{"让 Claude Code 和 Codex 各画一遍"}, "zh"},
		{"nothing keeps it", "zh", nil, "zh"},
	} {
		if got := language(c.now, c.texts); got != c.want {
			t.Errorf("%s: %s, want %s", c.name, got, c.want)
		}
	}
}

// check-english: zh (the words in both languages)
func TestTheTimeInTheNote(t *testing.T) {
	at := time.Date(2026, 12, 29, 11, 57, 0, 0, time.Local)
	for _, c := range []struct{ lang, note, want string }{
		{"zh", "", "12 月 29 日 11:57 更新"},
		{"zh", "从 0.7.0 之后", "从 0.7.0 之后 · 12 月 29 日 11:57 更新"},
		{"en", "Since 0.7.0", "Since 0.7.0 · Updated Dec 29, 11:57"},
	} {
		got := noteLine(tongues[c.lang], c.note, at)
		if got != c.want {
			t.Errorf("%q, want %q", got, c.want)
		}
		if note, dated := withoutTime(got); note != c.note || !dated {
			t.Errorf("read back: %q %v, want %q", note, dated, c.note)
		}
	}
	if note, dated := withoutTime("My board"); note != "My board" || dated {
		t.Errorf("without a time: %q %v", note, dated)
	}
}

// check-english: zh (the words in both languages)
func TestTitlesWithCounts(t *testing.T) {
	for n, want := range map[int][2]string{0: {"正在做", "In progress"}, 1: {"正在做（1 个任务）", "In progress (1 task)"}, 3: {"正在做（3 个任务）", "In progress (3 tasks)"}} {
		if zh, en := tongues["zh"].doing(n), tongues["en"].doing(n); zh != want[0] || en != want[1] {
			t.Errorf("%d tasks: %q and %q", n, zh, en)
		}
	}
}
