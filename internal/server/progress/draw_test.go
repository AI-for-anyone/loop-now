package progress

import (
	"slices"
	"strings"
	"testing"
	"time"
)

// sketch is a board with rows, columns of the Manager's and every kind of card, as the person saw and wanted it.
func sketch(t testing.TB) *desk {
	d := newDesk(t)
	d.f.Project = "loop-now"
	d.st.Note = "Since 0.7.0 (Dec 22)"
	d.st.Columns = []heading{{"released", "Released (0.8.0 – 0.9.0)"}}
	d.st.Titles[columnDone] = "Done, for the next version"
	d.st.Rows = []heading{{"side", "Left side"}, {"beside", "Beside the chat"}, {"drawings", "Drawings"}, {"small", "Updates and small things"}, {"site", "Website"}}
	planned := func(row, column, text string) {
		c := d.st.addPlanned(text)
		c.Row, c.Column, c.Text = row, column, text
	}
	in := func(row string, number int64, text string, done bool) *task {
		d.task(number, "The title of the task")
		c := d.st.addTask(number, d.on(number).ID)
		c.Row, c.Text = row, text
		if done {
			d.finish(number)
			d.on(number).Ended = time.Date(2026, 12, 20, 0, 0, int(number), 0, time.UTC)
		}
		return d.on(number)
	}
	planned("side", "released", "What waits for you is at the top")
	planned("side", "released", "Every Agent has a little monster")
	planned("side", "done", "Only who works is in color")
	in("side", 710, "The fold button stays in one place", true)
	in("side", 716, "It turns only for its own chat", true)
	in("beside", 715, "These four moved into the Agent's menu", true)
	planned("beside", "released", "Settings, folder, terminal and Inbox open at the right")
	in("drawings", 724, "Draw in a project, or on its own page", true)
	work := in("drawings", 726, "Every Agent can draw, and the picture is in the reply", false)
	work.Steps, work.Done, work.At = 5, 2, []string{"Together: let Claude Code and Codex draw one each"}
	planned("drawings", "", "The progress drawing follows the tasks")
	in("small", 711, "A release waits less for a Mac", true)
	stuck := in("small", 746, "Three small upgrades", false)
	stuck.State, stuck.Reason = stateBlocked, "The tests fail"
	asks := in("site", 745, "Replace the old pictures", false)
	asks.State, asks.Asks = stateWaiting, "Which one first?"
	planned("site", "", "The pictures in the guides too")
	return d
}

// The board of sketch/sketch.py: where everything is, and what it looks like.
func TestSketch(t *testing.T) {
	d := sketch(t)
	d.look()
	d.wantSays("progress-title", "loop-now progress")
	d.wantAt("progress-title", 0, -118)
	d.wantSays("progress-note", "Since 0.7.0 (Dec 22) · Updated Dec 29, 11:57")
	d.wantAt("progress-note", 0, -66)
	for i, column := range []struct{ id, title, edge, fill string }{
		{"released", "Released (0.8.0 – 0.9.0)", "#adb5bd", "#f1f3f5"}, {"done", "Done, for the next version", "#2f9e44", "#b2f2bb"},
		{"doing", "In progress (3 tasks)", "#1971c2", "#a5d8ff"}, {"next", "Next", "#adb5bd", "transparent"},
	} {
		id := "progress-column-" + column.id
		if b := d.at(id); b != box4(150+float64(i)*366, 0, 330, 46) {
			t.Errorf("the heading %s is at %v", column.id, b)
		}
		d.want(id, "strokeColor", column.edge)
		d.want(id, "backgroundColor", column.fill)
		d.wantSays("progress-heading-"+column.id, column.title)
	}
	// One line of words: 42.5 high; with a small line 63.5; the next card 12 below; the row ends 16 below the last one.
	d.wantAt(d.st.cardByID("What waits for you is at the top").box(), 150, 82)
	d.wantAt(d.st.cardByID("Every Agent has a little monster").box(), 150, 82+42.5+12)
	d.wantAt(d.st.cardByID("Only who works is in color").box(), 516, 82)
	d.wantAt(rectOf(716), 516, 82+54.5+77)
	second := 82 + 54.5 + 2*77 + 4
	d.wantAt("progress-line-beside", 0, second)
	d.wantAt("progress-row-beside", 0, second+25)
	d.wantAt("progress-row-side", 0, 66+25)
	if d.there("progress-line-side") {
		t.Error("there is a line above the first row")
	}
	// Two lines of words and a small one, cut to the card's width.
	b := d.at(rectOf(726))
	if b.left != 882 || b.bottom-b.top != 20+45+21 {
		t.Errorf("#726 is at %v", b)
	}
	d.want(rectOf(726), "strokeColor", "#1971c2")
	d.want(rectOf(726), "backgroundColor", "#e7f5ff")
	d.want(rectOf(726), "strokeWidth", 1.0)
	if words := d.says("progress-words-task-726"); !strings.HasPrefix(words, "#726 Every Agent can draw") || strings.Count(words, "\n") != 1 {
		t.Errorf("#726 says %q", words)
	}
	if line := d.says("progress-step-task-726"); !strings.HasPrefix(line, "2/5 · Together: let Claude") || !strings.HasSuffix(line, "…") || textWidth(line, 14) > 306 {
		t.Errorf("below it: %q", line)
	}
	words, line := d.at("progress-words-task-726"), d.at("progress-step-task-726")
	if words.top != b.top+10 || line.top != b.top+10+45+3 || line.bottom > b.bottom {
		t.Errorf("in the card at %v its words are at %v and the small line at %v", b, words, line)
	}
	if left, right := line.left-b.left, b.right-line.right; left < 12 || left-right > 0.1 || right-left > 0.1 {
		t.Errorf("the small line is not in the middle: %.1f and %.1f", left, right)
	}
	d.want(rectOf(746), "strokeColor", "#e03131")
	d.want(rectOf(746), "strokeWidth", 2.0)
	d.wantSays("progress-step-task-746", "Stuck · The tests fail")
	d.want("progress-step-task-746", "strokeColor", "#e03131")
	d.want(rectOf(745), "backgroundColor", "#fff4e6")
	d.wantSays("progress-step-task-745", "Waiting for you · Which one first?")
	d.want("progress-step-task-745", "strokeColor", "#d9480f")
	plan := d.st.cardByID("The pictures in the guides too").box()
	d.want(plan, "strokeStyle", "dashed")
	d.want(plan, "backgroundColor", "transparent")
	d.want(d.st.cardByID("What waits for you is at the top").box(), "strokeColor", "#ced4da")
	end := d.at("progress-end")
	if end.left != 0 || end.right != 150+4*366-36 {
		t.Errorf("the last line is at %v", end)
	}
	// A task's card says whose it is, a click takes all of it, and its words are those of its box.
	for _, id := range []string{rectOf(726), "progress-words-task-726", "progress-step-task-726"} {
		custom, _ := d.elements[id]["customData"].(map[string]any)["loopNow"].(map[string]any)
		if custom["task"] != d.on(726).ID.String() {
			t.Errorf("customData of %s: %v", id, custom)
		}
		if groups := d.elements[id]["groupIds"]; !same(groups, []any{"progress-group-task-726"}) {
			t.Errorf("groups of %s: %v", id, groups)
		}
	}
	d.want("progress-words-task-726", "containerId", rectOf(726))
	d.want("progress-words-task-726", "originalText", "#726 Every Agent can draw, and the picture is in the reply")
	if d.elements[plan]["customData"] != nil {
		t.Error("a card without a task has customData")
	}
	d.now = d.now.Add(time.Hour)
	d.quiet("nothing new")
}

// Without rows it is one list, and without anything planned there is no column for it.
func TestPlainSketch(t *testing.T) {
	d := newDesk(t)
	d.task(8, "Night mode")
	d.task(10, "Make the search field on the home page larger, on the phone too")
	d.task(11, "A new sign-in page").At = []string{"Draw two of them"}
	asks := d.task(12, "Sort the docs")
	asks.State, asks.Asks = stateWaiting, "Which one first?"
	d.finish(10)
	d.now = d.now.Add(time.Second)
	d.finish(8)
	d.look()
	d.wantSays("progress-note", "Updated Dec 29, 11:57")
	d.wantAt("progress-column-done", 0, 0)
	d.wantAt("progress-column-doing", 366, 0)
	d.wantAt(rectOf(10), 0, 82) // it finished first
	d.wantAt(rectOf(8), 0, 82+65+12)
	d.wantAt(rectOf(11), 366, 82)
	d.wantAt(rectOf(12), 366, 82+63.5+12)
	d.wantSays("progress-step-task-11", "0/3 · Draw two of them")
	if d.there("progress-column-next") || d.there("progress-row-other") {
		t.Error("there is a column or a row nobody needs")
	}
	d.wantAt("progress-end", 0, 82+63.5+12+63.5+16)
}

// check-english: zh (the drawing of a project whose tasks are in Chinese)
func TestChineseSketch(t *testing.T) {
	d := newDesk(t)
	d.task(8, "夜间模式的颜色")
	d.task(11, "登录页改版").At = []string{"先画两版给你选", "写接口"}
	approval := d.task(12, "整理接口文档")
	approval.State, approval.Approval = stateWaiting, true
	d.task(13, "Codex 升级").Preparing = true
	stuck := d.task(14, "发新版")
	stuck.State, stuck.At = stateBlocked, []string{"打包"}
	d.finish(8)
	c := d.st.addPlanned("later")
	c.Text = "教程里的图也换"
	d.look()
	for id, want := range map[string]string{
		"progress-title": "notes-app 进度", "progress-note": "12 月 29 日 11:57 更新", "progress-heading-done": "做好了", "progress-heading-doing": "正在做（4 个任务）",
		"progress-heading-next": "接下来", "progress-words-task-11": "#11 登录页改版", "progress-step-task-11": "0/3 · 先画两版给你选、写接口", "progress-step-task-12": "在等你批准",
		"progress-step-task-13": "正在准备", "progress-step-task-14": "卡住了 · 打包", c.words(): "教程里的图也换",
	} {
		d.wantSays(id, want)
	}
}

// The cards without a row are in the last one, and a heading can be long.
func TestRowOfTheOthers(t *testing.T) {
	d := newDesk(t)
	d.task(1, "One")
	d.task(2, "Two")
	d.st.Rows = []heading{{"a", "A topic with a name that needs three lines of this column"}, {"b", "Empty"}}
	d.st.addTask(1, d.on(1).ID).Row = "a"
	d.look()
	d.wantSays("progress-row-other", "Other")
	if name := d.at("progress-row-a"); name.right > 140 || d.at("progress-line-b").top < name.bottom+16 {
		t.Errorf("the long name is at %v, the next row at %v", name, d.at("progress-line-b"))
	}
	if one, two := d.at(rectOf(1)), d.at(rectOf(2)); two.top < d.at("progress-line-other").top || one.bottom > d.at("progress-line-b").top {
		t.Errorf("the cards are at %v and %v", one, two)
	}
	d.st.Rows = nil
	d.look()
	if d.there("progress-row-other") || d.there("progress-line-other") || d.there("progress-row-a") {
		t.Error("the rows are still there")
	}
	d.wantAt(rectOf(1), 366, 82)
}

// The line below the title has the time of the last change, and is itself none.
func TestTheTimeGoesWithAChange(t *testing.T) {
	d := newDesk(t)
	d.task(1, "One")
	d.look()
	d.now = d.now.Add(time.Hour)
	d.quiet("an hour later")
	d.wantSays("progress-note", "Updated Dec 29, 11:57")
	d.on(1).Done, d.on(1).At = 1, []string{"Check"}
	d.now = time.Date(2026, 12, 30, 9, 5, 0, 0, time.Local)
	if changed := d.look(); len(changed) != 2 {
		t.Errorf("a step further, the platform changed %v, want the small line and the time", changed)
	}
	d.wantSays("progress-step-task-1", "1/3 · Check")
	d.wantSays("progress-note", "Updated Dec 30, 09:05")
}

// A color stays until the card says something else with it.
func TestColorsAndOtherFieldsStay(t *testing.T) {
	d := newDesk(t)
	d.task(1, "One")
	d.look()
	d.change(rectOf(1), values{"backgroundColor": "#ffc9c9", "opacity": 50.0, "link": "https://example.com"})
	d.on(1).Done = 1
	d.look()
	d.want(rectOf(1), "backgroundColor", "#ffc9c9")
	d.finish(1)
	d.look()
	d.want(rectOf(1), "backgroundColor", "#ebfbee")
	d.want(rectOf(1), "opacity", 50.0)
	d.want(rectOf(1), "link", "https://example.com")
	if d.there("progress-step-task-1") {
		t.Error("a finished card has a small line")
	}
	d.want(rectOf(1), "groupIds", []any{})
	d.want("progress-words-task-1", "groupIds", []any{})
}

// What was moved stays where it was put, until its state puts it into another column.
func TestMovedCardStays(t *testing.T) {
	d := newDesk(t)
	for n := range int64(3) {
		d.task(n+1, "A task")
	}
	d.st.Rows = []heading{{"a", "A"}, {"b", "B"}}
	for n := range int64(3) {
		d.st.addTask(n+1, d.on(n+1).ID).Row = "a"
	}
	d.look()
	first, rowB := d.at(rectOf(1)), d.at("progress-line-b").top
	d.drag("task-2", 40, rowB-d.at(rectOf(2)).top+30)
	put := d.at(rectOf(2))
	d.on(2).Done, d.on(2).At = 1, []string{"Check, which has a longer name"}
	d.look()
	if d.st.cardOf(d.on(2).ID).Row != "b" {
		t.Errorf("its row is %q, want the one it was put in", d.st.cardOf(d.on(2).ID).Row)
	}
	now, line := d.at(rectOf(2)), d.at("progress-step-task-2")
	if now.left != put.left || line.top < now.top || line.bottom > now.bottom || line.left < now.left || line.right > now.right {
		t.Errorf("it is at %v and its small line at %v, it was put at %v", now, line, put)
	}
	if got := now.top - d.at("progress-line-b").top; got != 30 {
		t.Errorf("it is %.1f below the line of its row, want 30 as it was put", got)
	}
	if d.at(rectOf(1)) != first || d.at(rectOf(3)).top != first.bottom+12 {
		t.Errorf("the others: %v and %v", d.at(rectOf(1)), d.at(rectOf(3)))
	}
	if d.at("progress-end").top < now.bottom+16 {
		t.Error("its row does not hold it")
	}
	d.finish(2)
	d.look()
	d.wantAt(rectOf(2), 150, d.at("progress-line-b").top+16)
	d.quiet("nothing new")
}

// Someone typed other words: they are the card's from then on, the number is not part of them.
func TestTypedWords(t *testing.T) {
	d := newDesk(t)
	for n := range int64(4) {
		d.task(n+1, "A task")
	}
	d.look()
	typed := func(id, text string) {
		d.change(id, values{"text": text, "originalText": strings.ReplaceAll(text, "\n", " ")})
	}
	typed("progress-words-task-1", "#1 This first")
	typed("progress-words-task-2", "Without its number")
	d.change("progress-words-task-3", values{"text": "#3 A long one that the editor\nbroke into three lines by itself, all\nof it to be read", "originalText": "#3 A long one that the editor broke into three lines by itself, all of it to be read", "height": 67.5})
	d.change(rectOf(3), values{"height": 87.5})
	typed("progress-heading-doing", "Now")
	typed("progress-heading-done", "Finished")
	typed("progress-title", "My board")
	typed("progress-note", "For Monday · Updated Dec 29, 11:57")
	d.finish(1)
	d.on(2).State, d.on(2).Asks = stateWaiting, "Really?"
	d.on(3).Done = 1
	d.look()
	d.wantSays("progress-words-task-1", "#1 This first")
	d.wantSays("progress-words-task-2", "Without its number")
	if d.st.cardOf(d.on(1).ID).Text != "This first" {
		t.Errorf("the words of #1: %q", d.st.cardOf(d.on(1).ID).Text)
	}
	if words := d.says("progress-words-task-3"); strings.Count(words, "\n") != 2 || strings.Contains(words, "…") {
		t.Errorf("not all that was typed is there: %q", words)
	}
	b, line := d.at(rectOf(3)), d.at("progress-step-task-3")
	if b.bottom-b.top != 20+67.5+21 || line.top != b.top+10+67.5+3 {
		t.Errorf("#3 is at %v, its small line at %v", b, line)
	}
	d.wantSays("progress-heading-doing", "Now")
	d.wantSays("progress-heading-done", "Finished")
	d.wantSays("progress-title", "My board")
	if note := d.says("progress-note"); !strings.HasPrefix(note, "For Monday · Updated Dec 29, ") {
		t.Errorf("the note: %q", note)
	}
	d.change("progress-note", values{"text": "No time", "originalText": "No time"})
	d.f.Project = "other-name"
	d.on(3).Done = 2
	d.look()
	d.wantSays("progress-note", "No time")
	d.wantSays("progress-title", "My board")
}

func TestDeletedStaysDeleted(t *testing.T) {
	d := newDesk(t)
	d.task(1, "One")
	d.task(2, "Two")
	d.st.Rows = []heading{{"a", "A"}}
	d.st.addTask(1, d.on(1).ID).Row = "a"
	d.look()
	d.delete(rectOf(1), "progress-words-task-1", "progress-step-task-1", "progress-column-done", "progress-heading-done", "progress-row-a")
	for range 3 {
		d.on(2).Done++
		d.look()
	}
	d.wantSays("progress-heading-doing", "In progress (1 task)")
	d.finish(1)
	d.look()
	for _, id := range []string{rectOf(1), "progress-words-task-1", "progress-column-done", "progress-heading-done", "progress-row-a"} {
		if d.there(id) {
			t.Errorf("%s is back", id)
		}
	}
	// ⌘Z brings the card back, and it goes on where it belongs.
	d.change(rectOf(1), values{"isDeleted": false})
	d.change("progress-words-task-1", values{"isDeleted": false})
	d.on(2).Done = 1
	d.look()
	d.want(rectOf(1), "backgroundColor", "#ebfbee")
	d.wantAt(rectOf(1), 150, 82)

	// A day later nothing is known of what was deleted.
	for _, id := range slices.Clone(d.order) {
		if !d.there(id) {
			delete(d.elements, id)
			d.order = slices.DeleteFunc(d.order, func(o string) bool { return o == id })
		}
	}
	d.on(2).Done = 2
	d.look()
	if d.there("progress-column-done") {
		t.Error("the heading is back")
	}
}

// When nothing of the platform is left, it is not its drawing any more.
func TestNothingLeft(t *testing.T) {
	d := newDesk(t)
	d.task(1, "One")
	d.look()
	d.draw("mine", "rectangle", box4(0, 500, 100, 100), nil)
	for _, id := range slices.Clone(d.order) {
		if id != "mine" {
			d.delete(id)
		}
	}
	if p, left := d.draws(); !left || len(p.changes) != 0 {
		t.Errorf("the platform goes on: %v %v", left, p.changes)
	}
}

// Finished cards leave, except those the Manager put into a column of its own, and a cancelled task has none.
func TestCardsLeave(t *testing.T) {
	d := newDesk(t)
	d.task(1, "One")
	d.task(2, "Two")
	d.look()
	d.f.Tasks = d.f.Tasks[1:]
	d.look()
	if d.there(rectOf(1)) || d.there("progress-words-task-1") || d.there("progress-step-task-1") {
		t.Error("the card of a task that is gone is still there")
	}
	d.wantAt(rectOf(2), 366, 82)
	if n := len(d.st.Cards); n != 1 {
		t.Errorf("%d cards are kept, want only the one that is there", n)
	}
}

// All of it was moved: the table is somewhere else now, no card counts as moved.
func TestAllOfItMoved(t *testing.T) {
	d := newDesk(t)
	d.task(1, "One")
	d.task(2, "Two")
	d.look()
	for _, id := range slices.Clone(d.order) {
		d.change(id, values{"x": d.elements[id]["x"].(float64) + 1000, "y": d.elements[id]["y"].(float64) - 200})
	}
	d.finish(1)
	d.look()
	d.wantAt(rectOf(1), 1000, 82-200)
	d.wantAt(rectOf(2), 1366, 82-200)
	d.wantAt("progress-title", 1000, -318)
	d.on(2).Done = 2
	d.look()
	d.wantAt("progress-column-doing", 1366, -200)
}

// After going back to an old version everything of the platform is drawn anew; the words stay what they are.
func TestOldVersion(t *testing.T) {
	d := newDesk(t)
	d.task(1, "One")
	d.task(2, "Two")
	d.look()
	old := map[string]values{}
	for id, f := range d.elements {
		old[id] = f
	}
	d.draw("note", "text", box4(300, 90, 50, 20), nil) // beside #1
	old["note"] = d.elements["note"]
	d.drag("task-2", 300, 300)
	d.change("progress-words-task-2", values{"text": "#2 Zwei", "originalText": "#2 Zwei"})
	d.finish(1)
	d.task(3, "Three")
	d.look()
	d.delete("progress-title")
	d.look()

	d.restored = d.st.Revision + 1
	for _, id := range slices.Clone(d.order) {
		if f := old[id]; f != nil {
			d.change(id, f)
		} else {
			d.delete(id)
		}
	}
	d.look()
	d.wantAt(rectOf(1), 0, 82)
	d.wantAt(rectOf(2), 366, 82)
	d.wantAt(rectOf(3), 366, 82+63.5+12)
	d.wantSays("progress-words-task-2", "#2 Zwei")
	d.wantSays("progress-title", "notes-app progress")
	if note, card := d.at("note"), d.at(rectOf(1)); card.left-note.right != 16 || note.top != 90 {
		t.Errorf("the note is at %v, its card at %v", note, card)
	}
	d.quiet("nothing new")
}
