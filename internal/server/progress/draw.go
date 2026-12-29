package progress

import (
	"cmp"
	"maps"
	"math"
	"slices"
	"strconv"
	"strings"
	"time"

	"loop-now/internal/server/drawings"
)

// The measures of the drawing (the person chose this look).
const (
	cardWidth   = 330.0
	cardGap     = 12.0
	columnGap   = 36.0
	namesWidth  = 150.0
	headHeight  = 46.0
	firstRow    = 66.0 // where the rows begin, below the top of the headings
	rowPad      = 16.0
	rowLeast    = 74.0
	wordsSize   = 18.0
	stepSize    = 14.0
	headingSize = 20.0
	titleSize   = 32.0
	noteSize    = 16.0
	titleTop    = -118.0
	noteTop     = -66.0
	lineHeight  = 1.25
	wordsPad    = 10.0
	stepRoom    = 21.0 // how much higher a small line makes a card
	sidePad     = 12.0 // between the words of a card and its edge
	nameTop     = 25.0 // of a row's name, below its line
)

// look is what a card or a heading looks like.
type look struct{ edge, fill, style, line string }

const (
	ink  = "#1e1e1e"
	grey = "#868e96"
	pale = "#dee2e6"
)

var (
	lookOwn  = look{"#ced4da", "#f8f9fa", "solid", ""}
	lookDone = look{"#2f9e44", "#ebfbee", "solid", ""}
	lookNext = look{"#adb5bd", "transparent", "dashed", ""}
	looks    = map[string]look{
		stateDoing: {"#1971c2", "#e7f5ff", "solid", "#1971c2"}, stateWaiting: {"#f08c00", "#fff4e6", "solid", "#d9480f"}, stateBlocked: {"#e03131", "#fff5f5", "solid", "#e03131"},
	}
	headingLooks = map[string]look{
		columnDone: {"#2f9e44", "#b2f2bb", "solid", ""}, columnDoing: {"#1971c2", "#a5d8ff", "solid", ""}, columnNext: {"#adb5bd", "transparent", "solid", ""},
	}
	headingOwn = look{"#adb5bd", "#f1f3f5", "solid", ""}
)

// result is what a look at the drawing came to; what is to change is in the page.
type result struct {
	left bool     // nothing of the platform is in the drawing any more: it is not the platform's
	bent []string // arrows between things that went different ways, of which only the ends were moved
}

// draw makes of the drawing what the state and the facts say, and takes over what others did to it. restored: it went back
// to an old version since the platform drew last.
func (st *state) draw(f facts, p *page, restored bool) result {
	if st.meet(p, restored); restored {
		st.beginAnew()
		return st.redraw(f, p)
	}
	left := len(st.Last) > 0
	for id := range st.Last {
		left = left && p.alive(id) == nil
	}
	if left {
		return result{left: true}
	}
	st.takeOver(p)
	return st.redraw(f, p)
}

// redraw is draw after others' changes were taken over.
func (st *state) redraw(f facts, p *page) result {
	t := st.table(f)
	l := newLayout(st, t, p)
	l.arrange()
	st.write(t, l, p)
	bent := l.carry()
	l.unframe()
	l.remember()
	if at := p.now.UnixMilli(); st.At == 0 {
		st.At = at
		st.writeNote(t, p)
	} else if len(p.changes) > 0 {
		st.At = at
		st.writeNote(t, p)
	}
	st.forgetCards(f, p.now)
	st.Said = st.said(f)
	return result{bent: bent}
}

// fieldsKept are the fields the platform writes again: the others it writes only once.
var fieldsKept = []string{"x", "y", "width", "height", "strokeColor", "backgroundColor", "strokeStyle", "strokeWidth", "verticalAlign", "text", "originalText", "groupIds", "customData"}

func kept(f values) values {
	out := values{}
	for _, name := range fieldsKept {
		if v, ok := f[name]; ok {
			out[name] = v
		}
	}
	return out
}

// meet corrects what the platform wrote last by what it finds: an element nobody else ever changed holds what the platform
// wrote into it, whatever was saved; after going back to an old version that goes for all of them.
func (st *state) meet(p *page, restored bool) {
	for _, id := range p.order {
		if e := p.elements[id]; isOurs(id) && (restored || e.who.Kind == drawings.ActorPlatform) {
			if e.deleted {
				delete(st.Last, id)
			} else {
				st.Last[id] = kept(e.f)
			}
		}
	}
	if restored {
		for id := range st.Last {
			if p.alive(id) == nil {
				delete(st.Last, id)
			}
		}
	}
}

// beginAnew takes the drawing as it is for the platform's own: nobody moved or deleted anything since.
func (st *state) beginAnew() {
	clear(st.Gone)
	clear(st.Off)
	for _, c := range st.Cards {
		c.settle()
		c.In = ""
	}
	st.Origin = [2]float64{}
	if was := newGeometry(st); len(was.columns) > 0 {
		st.Origin = [2]float64{was.columns[0].from, was.head}
		if was.rows[0].id != "" {
			st.Origin[0] -= namesWidth
		}
	}
}

// ---------- What others did ----------

// takeOver takes over what others changed in the platform's elements since it drew last.
func (st *state) takeOver(p *page) {
	st.takeOrigin(p)
	was := newGeometry(st)
	byElement := map[string]*card{}
	for _, c := range st.Cards {
		byElement[c.box()], byElement[c.words()] = c, c
	}
	back := map[string]bool{}
	for id := range st.Gone {
		if e := p.alive(id); e != nil { // what the platform wants to say in it was not written since
			delete(st.Gone, id)
			back[id], st.Last[id] = true, values{"x": e.number("x"), "y": e.number("y")}
		}
	}
	for _, id := range slices.Sorted(maps.Keys(st.Last)) {
		last, e, c := st.Last[id], p.elements[id], byElement[id]
		if e == nil || e.deleted {
			if e != nil && !st.Gone[id] { // undo brings it back with what they wrote before they deleted it
				st.takeWritten(id, c, e, last)
			}
			st.Gone[id] = true
			continue
		}
		if back[id] {
			continue
		}
		x, y := e.number("x"), e.number("y")
		dx, dy := x-last["x"].(float64), y-last["y"].(float64)
		moved := math.Abs(dx) >= 1 || math.Abs(dy) >= 1
		// along: a text went with what it is on. Where someone put the text itself is not taken over: it stays there until the
		// platform has another place for it.
		along := func(text string) {
			if last := st.Last[text]; last != nil && !back[text] {
				last["x"], last["y"] = last["x"].(float64)+dx, last["y"].(float64)+dy
			}
		}
		switch {
		case c != nil && id == c.box():
			if moved {
				c.Moved = true
				_, middle := e.place().middle()
				if row := was.rowAt(middle); row != nil && row.id != "" {
					if c.Row = row.id; c.Row == rowOther {
						c.Row = ""
					}
				}
			}
			if w := e.number("width"); !same(w, last["width"]) {
				c.Width = w
			}
			// Words of more lines make the card higher by themselves.
			words := p.alive(c.words())
			if h := e.number("height"); !same(h, last["height"]) && (words == nil || st.Last[c.words()] == nil || same(words.f["text"], st.Last[c.words()]["text"])) {
				c.Height = h
			}
			resized := !same(e.number("width"), last["width"]) || !same(e.number("height"), last["height"])
			for _, text := range []string{c.words(), c.step()} {
				if on, last := p.alive(text), st.Last[text]; resized && on != nil && last != nil {
					last["x"], last["y"] = on.number("x"), on.number("y") // not every text went with the edge: it gets its place again
				} else {
					along(text)
				}
			}
			last["x"], last["y"], last["width"], last["height"] = x, y, e.number("width"), e.number("height")
		case c != nil, strings.HasPrefix(id, "progress-step-"), strings.HasPrefix(id, "progress-heading-"):
		case moved:
			if column, is := strings.CutPrefix(id, "progress-column-"); is {
				along("progress-heading-" + column)
			}
			off := st.Off[id]
			st.Off[id] = [2]float64{round(off[0] + dx), round(off[1] + dy)}
			last["x"], last["y"] = x, y
		}
		st.takeWritten(id, c, e, last)
	}
}

// takeWritten takes over what others wrote in a text; c is the card it is of.
func (st *state) takeWritten(id string, c *card, e *element, last values) {
	if c != nil {
		if id == c.words() {
			st.takeWords(c, e, last)
		}
		return
	}
	if strings.HasPrefix(id, "progress-step-") {
		return
	}
	words, other := typed(e, last)
	if !other {
		return
	}
	if column, is := strings.CutPrefix(id, "progress-heading-"); is {
		st.nameColumn(column, words)
	} else {
		st.takeText(id, words)
	}
}

// typed returns the words of a text, and whether they are others than the platform's.
func typed(e *element, last values) (string, bool) {
	words := e.text("originalText")
	if words == "" {
		words = e.text("text")
	}
	if words = strings.TrimSpace(words); words == "" || same(words, last["originalText"]) {
		return "", false
	}
	last["text"], last["originalText"] = e.text("text"), e.text("originalText")
	last["width"], last["height"] = e.number("width"), e.number("height")
	return words, true
}

func (st *state) takeWords(c *card, e *element, last values) {
	if text := e.text("text"); !same(text, last["text"]) && strings.TrimSpace(text) != "" {
		c.Typed = text // as the editor broke it into lines
	}
	words, other := typed(e, last)
	if !other {
		last["text"], last["height"], last["width"] = e.text("text"), e.number("height"), e.number("width")
		return
	}
	if c.Task != 0 {
		number := "#" + strconv.FormatInt(c.Task, 10)
		rest, has := strings.CutPrefix(words, number)
		if has = has && (rest == "" || strings.TrimLeft(rest, " ") != rest); has {
			words = strings.TrimSpace(rest)
		}
		c.NoNumber = !has
	}
	c.Text = words
}

func (st *state) nameColumn(id, title string) {
	for i := range st.Columns {
		if st.Columns[i].ID == id {
			st.Columns[i].Title = title
			return
		}
	}
	st.Titles[id] = title
}

func (st *state) takeText(id, words string) {
	switch row, isRow := strings.CutPrefix(id, "progress-row-"); {
	case id == "progress-title":
		st.Title = &words
	case id == "progress-note":
		note, dated := withoutTime(words)
		st.Note, st.NoTime = note, !dated
	case isRow && row == rowOther:
		st.Titles[rowOther] = words
	case isRow:
		for i := range st.Rows {
			if st.Rows[i].ID == row {
				st.Rows[i].Title = words
			}
		}
	}
}

// takeOrigin finds out whether someone moved all of it: more than half of the pieces, by the same way.
func (st *state) takeOrigin(p *page) {
	ways, all := map[[2]float64]int{}, 0
	for id, last := range st.Last {
		if e := p.alive(id); e != nil && !st.Gone[id] {
			all++
			ways[[2]float64{math.Round(e.number("x") - last["x"].(float64)), math.Round(e.number("y") - last["y"].(float64))}]++
		}
	}
	for way, n := range ways {
		if way == [2]float64{} || all < 3 || 2*n <= all {
			continue
		}
		st.Origin[0], st.Origin[1] = st.Origin[0]+way[0], st.Origin[1]+way[1]
		for _, last := range st.Last {
			last["x"], last["y"] = last["x"].(float64)+way[0], last["y"].(float64)+way[1]
		}
	}
}

// ---------- What is to be there ----------

// tile is a card as it is to be drawn.
type tile struct {
	card *card
	task *task // nil for a card without one
	look look
	full string // its words with the number, on one line
	text string // the same as they are drawn
	line string // the small one, empty for none

	column, row   string
	width, height float64
	at            box // where it is to be (layout)
}

type column struct {
	heading
	look look
	x    float64
}

type row struct {
	heading
	lines       []string // its name
	top, bottom float64
}

// table is what is to be drawn.
type table struct {
	in          tongue
	title, note string
	columns     []column
	rows        []row
	tiles       []*tile // in the order in which they stand in their cells
}

// stateOf is the state of a card, taskOf its task.
func stateOf(t *task) string {
	if t == nil {
		return statePlanned
	}
	return t.State
}

// columnOf is the column a card stands in.
func (st *state) columnOf(c *card, t *task) string {
	if hasHeading(st.Columns, c.Column) {
		return c.Column
	}
	switch stateOf(t) {
	case stateDone:
		return columnDone
	case statePlanned:
		if slices.Contains(platformColumns, c.Column) {
			return c.Column
		}
		return columnNext
	}
	return columnDoing
}

// words are the words of a card without the number of its task.
func (t *tile) words() string {
	if t.card.Text != "" || t.task == nil {
		return t.card.Text
	}
	return strings.Join(strings.Fields(t.task.Title), " ")
}

// allTiles are all cards there are, in the order in which they stand in their cells, those that are not drawn too.
func (st *state) allTiles(f facts) []*tile {
	var out []*tile
	add := func(c *card, t *task) {
		tile := &tile{card: c, task: t, column: st.columnOf(c, t), row: c.Row}
		tile.full = tile.words()
		if c.Task != 0 && !c.NoNumber {
			tile.full = "#" + strconv.FormatInt(c.Task, 10) + " " + tile.full
		}
		out = append(out, tile)
	}
	for i := range f.Tasks {
		t := &f.Tasks[i]
		c := st.cardOf(t.ID)
		if c == nil {
			c = st.addTask(t.Number, t.ID)
		}
		add(c, t)
	}
	place := map[*card]int{}
	for i, c := range st.Cards {
		if place[c] = i; c.Task == 0 {
			add(c, nil)
		}
	}
	slices.SortFunc(out, func(a, b *tile) int {
		if a.column != b.column {
			return cmp.Compare(a.column, b.column)
		}
		if a.column == columnDone || a.column == columnDoing {
			switch {
			case a.task == nil && b.task != nil:
				return -1
			case a.task != nil && b.task == nil:
				return 1
			case a.task != nil && a.column == columnDone:
				return cmp.Or(a.task.Ended.Compare(b.task.Ended), cmp.Compare(a.card.Task, b.card.Task))
			case a.task != nil:
				return cmp.Or(a.task.Created.Compare(b.task.Created), cmp.Compare(a.card.Task, b.card.Task))
			}
		}
		return cmp.Compare(place[a.card], place[b.card])
	})
	return out
}

// saidInChinese reports whether what the Manager said of the drawing itself is in Chinese. It counts as long as no card
// tells the language.
func (st *state) saidInChinese() bool {
	texts := []string{st.Note}
	if st.Title != nil {
		texts = append(texts, *st.Title)
	}
	for _, h := range slices.Concat(st.Columns, st.Rows) {
		texts = append(texts, h.Title)
	}
	return slices.ContainsFunc(texts, hasChinese)
}

// table says what is to be drawn.
func (st *state) table(f facts) *table {
	t := &table{}
	var words []string
	drawn := map[*card]bool{}
	for _, tile := range st.allTiles(f) {
		if !tile.card.Hidden && !st.Gone[tile.card.box()] {
			t.tiles, drawn[tile.card] = append(t.tiles, tile), true
			words = append(words, tile.full)
		}
	}
	for _, c := range st.Cards {
		if !drawn[c] {
			c.In = ""
		}
	}
	if !st.LanguageSet {
		if len(words) == 0 && st.Language == "" && (f.Chinese || st.saidInChinese()) {
			st.Language = "zh"
		} else {
			st.Language = language(st.Language, words)
		}
	}
	t.in = tongues[st.Language]
	t.title, t.note = t.in.title(f.Project), st.Note
	if st.Title != nil {
		t.title = *st.Title
	}

	count := map[string]int{}
	others := false
	for _, tile := range t.tiles {
		count[tile.column]++
		if !hasHeading(st.Rows, tile.row) {
			tile.row = ""
			others = true
		}
		st.dress(tile, t.in)
	}
	for _, h := range st.Columns {
		t.columns = append(t.columns, column{heading: h, look: headingOwn})
	}
	for _, id := range platformColumns {
		title := map[string]string{columnDone: t.in.done, columnDoing: t.in.doing(count[columnDoing]), columnNext: t.in.next}[id]
		if id != columnNext || count[id] > 0 {
			t.columns = append(t.columns, column{heading: heading{id, cmp.Or(st.Titles[id], title)}, look: headingLooks[id]})
		}
	}
	for _, h := range st.Rows {
		t.rows = append(t.rows, row{heading: h})
	}
	if len(st.Rows) == 0 {
		t.rows = []row{{}}
	} else if others {
		t.rows = append(t.rows, row{heading: heading{rowOther, cmp.Or(st.Titles[rowOther], t.in.other)}})
		for _, tile := range t.tiles {
			tile.row = cmp.Or(tile.row, rowOther)
		}
	}
	for i := range t.rows {
		if t.rows[i].Title != "" {
			t.rows[i].lines = wrap(t.rows[i].Title, headingSize, namesWidth-sidePad, 3)
		}
	}
	return t
}

// dress says what a card looks like and how large it is. One whose column is another than last time goes where it belongs.
func (st *state) dress(t *tile, in tongue) {
	c := t.card
	if c.In != t.column {
		c.settle()
		c.In = t.column
	}
	switch {
	case hasHeading(st.Columns, t.column):
		t.look = lookOwn
	case t.column == columnDone:
		t.look = lookDone
	case t.column == columnNext:
		t.look = lookNext
	case t.task == nil:
		t.look = looks[stateDoing]
	default:
		t.look = looks[t.task.State]
	}
	t.width = cmp.Or(c.Width, cardWidth)
	lines := strings.Split(c.Typed, "\n")
	if c.Typed == "" {
		lines = wrap(t.full, wordsSize, t.width-2*sidePad, 2)
	}
	t.text = strings.Join(lines, "\n")
	t.height = 2*wordsPad + float64(len(lines))*wordsSize*lineHeight
	if t.look.line != "" && t.task != nil {
		t.line = wrap(t.task.line(in), stepSize, t.width-2*sidePad, 1)[0]
		t.height += stepRoom
	}
	t.height = max(t.height, c.Height)
}

// ---------- Writing it ----------

// write makes the platform's elements what the table says.
func (st *state) write(t *table, l *layout, p *page) {
	want := map[string]bool{}
	put := func(id string, f values) {
		want[id] = true
		st.put(p, id, f)
	}
	x, y := st.Origin[0], st.Origin[1]
	for i, r := range t.rows {
		if i > 0 {
			put("progress-line-"+r.ID, st.line("progress-line-"+r.ID, x, r.top, l.right-x))
		}
	}
	put("progress-end", st.line("progress-end", x, l.bottom, l.right-x))
	put("progress-title", st.words(p, "progress-title", x, y+titleTop, t.title, []string{t.title}, titleSize, ink))
	want["progress-note"] = true
	st.writeNote(t, p)
	for _, c := range t.columns {
		id, label := "progress-column-"+c.ID, "progress-heading-"+c.ID
		off := st.Off[id]
		b := box4(c.x+off[0], y+off[1], cardWidth, headHeight)
		f := rectangle(b, c.look, 2)
		f["boundElements"] = []any{map[string]any{"type": "text", "id": label}}
		put(id, f)
		w := st.words(p, label, 0, 0, c.Title, wrap(c.Title, headingSize, cardWidth-2*sidePad, 1), headingSize, ink)
		put(label, inside(w, id, b, "middle"))
	}
	for _, r := range t.rows {
		if r.ID != "" {
			id := "progress-row-" + r.ID
			put(id, st.words(p, id, x, r.top+nameTop, r.Title, r.lines, headingSize, ink))
		}
	}
	for _, tile := range t.tiles {
		c := tile.card
		groups, custom := []any{}, any(nil)
		if tile.line != "" {
			groups = []any{c.group()}
		}
		if c.TaskID != nil {
			custom = map[string]any{"loopNow": map[string]any{"task": c.TaskID.String()}}
		}
		common := func(f values) values {
			f["groupIds"] = groups
			if custom != nil {
				f["customData"] = custom
			}
			return f
		}
		width := 1.0
		if tile.look == looks[stateWaiting] || tile.look == looks[stateBlocked] {
			width = 2
		}
		f := rectangle(tile.at, tile.look, width)
		f["boundElements"] = []any{map[string]any{"type": "text", "id": c.words()}}
		put(c.box(), common(f))
		w := st.words(p, c.words(), 0, 0, tile.full, strings.Split(tile.text, "\n"), wordsSize, ink)
		align := "middle"
		if tile.line != "" {
			align = "top"
		}
		put(c.words(), common(inside(w, c.box(), tile.at, align)))
		if tile.line != "" {
			s := st.words(p, c.step(), 0, tile.at.top+wordsPad+w["height"].(float64)+3, tile.line, []string{tile.line}, stepSize, tile.look.line)
			s["x"] = round(tile.at.left + (tile.width-s["width"].(float64))/2)
			if box := p.alive(c.box()); box != nil {
				s["frameId"] = box.f["frameId"] // for a new one: all of the card is in its frame
			}
			put(c.step(), common(s))
		}
	}
	for _, id := range slices.Clone(p.order) {
		if isOurs(id) && !want[id] && p.alive(id) != nil {
			p.set(id, values{"isDeleted": true})
		}
	}
	for id := range st.Last {
		if want[id] {
			continue
		}
		delete(st.Last, id)
		if strings.HasPrefix(id, "progress-step-") {
			delete(st.Gone, id)
		}
	}
}

func (st *state) writeNote(t *table, p *page) {
	text := t.note
	if !st.NoTime {
		text = noteLine(t.in, t.note, time.UnixMilli(st.At))
	}
	if st.At == 0 {
		return
	}
	st.put(p, "progress-note", st.words(p, "progress-note", st.Origin[0], st.Origin[1]+noteTop, text, []string{text}, noteSize, grey))
}

func base(kind string, x, y, w, h float64, edge string) values {
	return values{"type": kind, "x": round(x), "y": round(y), "width": round(w), "height": round(h), "angle": 0.0, "strokeColor": edge, "backgroundColor": "transparent", "fillStyle": "solid",
		"strokeWidth": 1.0, "strokeStyle": "solid", "roughness": 1.0, "opacity": 100.0, "groupIds": []any{}, "frameId": nil, "roundness": nil, "isDeleted": false, "boundElements": []any{}, "link": nil,
		"locked": false}
}

func rectangle(b box, l look, stroke float64) values {
	f := base("rectangle", b.left, b.top, b.right-b.left, b.bottom-b.top, l.edge)
	f["backgroundColor"], f["strokeStyle"], f["strokeWidth"], f["roundness"] = l.fill, l.style, stroke, map[string]any{"type": 3.0}
	return f
}

func (st *state) line(id string, x, y, length float64) values {
	off := st.Off[id]
	f := base("line", x+off[0], y+off[1], length, 0, pale)
	f["roughness"], f["points"] = 0.0, []any{[]any{0.0, 0.0}, []any{round(length), 0.0}}
	for _, name := range []string{"lastCommittedPoint", "startBinding", "endBinding", "startArrowhead", "endArrowhead"} {
		f[name] = nil
	}
	f["polygon"] = false
	return f
}

// words is a text at a place. While the drawing has the same one it is as wide and high as it is there: the editor measured
// it.
func (st *state) words(p *page, id string, x, y float64, full string, lines []string, size float64, color string) values {
	text := strings.Join(lines, "\n")
	off := st.Off[id]
	f := base("text", x+off[0], y+off[1], widest(lines, size), float64(len(lines))*size*lineHeight, color)
	if e := p.alive(id); e != nil && e.text("text") == text {
		f["width"], f["height"] = round(e.number("width")), round(e.number("height"))
	}
	f["text"], f["originalText"], f["fontSize"], f["fontFamily"], f["textAlign"], f["verticalAlign"] = text, full, size, 5.0, "left", "top"
	f["containerId"], f["autoResize"], f["lineHeight"] = nil, true, lineHeight
	return f
}

// inside puts a text into the middle of a shape, or to its top.
func inside(f values, shape string, b box, align string) values {
	w, h := f["width"].(float64), f["height"].(float64)
	f["containerId"], f["textAlign"], f["verticalAlign"] = shape, "center", align
	f["x"], f["y"] = round((b.left+b.right-w)/2), round(b.top+wordsPad)
	if align == "middle" {
		f["y"] = round((b.top + b.bottom - h) / 2)
	}
	return f
}

// put writes into an element what the platform wants to say in it now and did not say last time; everything else in it
// stays as it is. An element someone deleted stays deleted.
func (st *state) put(p *page, id string, want values) {
	last, e := st.Last[id], p.alive(id)
	st.Last[id] = kept(want)
	if st.Gone[id] {
		return
	}
	if e == nil {
		p.set(id, want)
		return
	}
	news := values{}
	for _, name := range fieldsKept {
		v, ok := want[name]
		if old, there := last[name]; !ok || (there && same(v, old)) {
			continue
		}
		if name == "groupIds" {
			v = groupsWith(e, v.([]any))
		}
		if !same(v, e.f[name]) {
			news[name] = v
		}
		if name == "x" || name == "y" { // a new place is both: someone may have moved it the other way
			for _, name := range []string{"x", "y"} {
				if !same(want[name], e.f[name]) {
					news[name] = want[name]
				}
			}
		}
	}
	_, words := news["text"]
	_, all := news["originalText"]
	if words || all { // these go together
		for _, name := range []string{"text", "originalText", "width", "height", "x", "y"} {
			news[name] = want[name]
		}
	}
	if _, wider := news["width"]; wider && want["points"] != nil {
		news["points"] = want["points"]
	}
	if len(news) > 0 {
		p.set(id, news)
	}
}

// groupsWith are the groups of an element with the platform's own as wanted: its group is the innermost, and those others
// made stay.
func groupsWith(e *element, want []any) []any {
	out := slices.Clone(want)
	for _, g := range e.strings("groupIds") {
		if !isOurs(g) {
			out = append(out, g)
		}
	}
	return out
}
