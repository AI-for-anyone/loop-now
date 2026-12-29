package progress

import (
	"cmp"
	"maps"
	"math"
	"slices"
	"strings"
)

// span is a row or a column as it was: from where to where it went.
type span struct {
	id       string
	from, to float64
}

// geometry is where the table was when the platform drew last.
type geometry struct {
	columns, rows []span
	head          float64 // the top of the headings
	bottom, right float64
}

// newGeometry reads the table from what the platform wrote last.
func newGeometry(st *state) geometry {
	var g geometry
	end := st.Last["progress-end"]
	if end == nil {
		return g
	}
	at := func(id, field string, side int) float64 {
		v, _ := st.Last[id][field].(float64)
		return v - st.Off[id][side]
	}
	g.bottom = at("progress-end", "y", 1)
	g.right = at("progress-end", "x", 0) + end["width"].(float64)
	tops := map[string]float64{}
	head := math.Inf(1)
	for _, id := range slices.Sorted(maps.Keys(st.Last)) {
		if column, ok := strings.CutPrefix(id, "progress-column-"); ok {
			x := at(id, "x", 0)
			g.columns = append(g.columns, span{column, x, x + cardWidth})
			head = min(head, at(id, "y", 1))
		}
		if row, ok := strings.CutPrefix(id, "progress-row-"); ok {
			if _, known := tops[row]; !known {
				tops[row] = at(id, "y", 1) - nameTop
			}
		}
		if row, ok := strings.CutPrefix(id, "progress-line-"); ok {
			tops[row] = at(id, "y", 1)
		}
	}
	if math.IsInf(head, 1) {
		head = st.Origin[1]
	}
	g.head = head
	for row, top := range tops {
		g.rows = append(g.rows, span{id: row, from: top})
	}
	if len(g.rows) == 0 {
		g.rows = []span{{from: head + firstRow}}
	}
	byPlace := func(a, b span) int { return cmp.Or(cmp.Compare(a.from, b.from), cmp.Compare(a.id, b.id)) }
	slices.SortFunc(g.columns, byPlace)
	slices.SortFunc(g.rows, byPlace)
	for i := range g.rows {
		if g.rows[i].to = g.bottom; i+1 < len(g.rows) {
			g.rows[i].to = g.rows[i+1].from
		}
	}
	return g
}

func (g geometry) rowAt(y float64) *span {
	for i := range g.rows {
		if y >= g.rows[i].from && y < g.rows[i].to {
			return &g.rows[i]
		}
	}
	return nil
}

// solid is something that takes room: a card, or what others drew. Several that move together have the same mover.
type solid struct {
	at, old box
	had     bool // it was in the drawing before
	tile    bool
	*mover
}

// mover is what goes one way as a whole: a card with what stands at it, or a thing of others', a frame with what is in it.
type mover struct {
	tile   *tile // nil for things alone
	things []*thing
	inside bool    // it was within its row
	lost   bool    // its column is gone
	margin float64 // to the end of that row
}

func (m *mover) behind() bool { return m.tile == nil && m.things[0].behind }

// thing is something others drew that belongs together: a group, a text in its shape, or one element.
type thing struct {
	members []*element
	old     box
	dx, dy  float64
	card    string   // the box of the card it goes with; empty for none
	behind  bool     // it lies behind several cards, like a frame around them
	frame   string   // the frame it is in; empty for none
	holds   []*thing // for a frame: what goes with it
	held    bool     // it is one of those
}

const (
	// besideCard is how near something stands to a card to go with it; nothing else is put that near to a card.
	besideCard = 24.0
	between    = 8.0 // things of others', at least
)

// layout finds the places of everything in the table.
type layout struct {
	st     *state
	t      *table
	p      *page
	was    geometry
	things []*thing
	arrows []*element // those that are tied to something
	placed []solid
	behind []solid               // things behind the cards: nothing makes room for them
	from   map[string][2]float64 // where the platform's elements were
	framed map[string]box        // where all that belongs to a frame was (page.unit), and the frames

	right, bottom float64
}

func newLayout(st *state, t *table, p *page) *layout {
	l := &layout{st: st, t: t, p: p, was: newGeometry(st), from: map[string][2]float64{}, framed: map[string]box{}}
	for _, id := range p.order {
		e := p.alive(id)
		if e == nil {
			continue
		}
		if isOurs(id) {
			l.from[id] = [2]float64{e.number("x"), e.number("y")}
		}
		if frame := p.alive(e.text("frameId")); frame != nil {
			unit := p.alive(p.unit(id))
			l.framed[unit.id], l.framed[frame.id] = unit.place(), frame.place()
		}
	}
	x := st.Origin[0]
	if len(st.Rows) > 0 {
		x += namesWidth
	}
	for i := range t.columns {
		t.columns[i].x = x + float64(i)*(cardWidth+columnGap)
	}
	l.right = x + float64(len(t.columns))*(cardWidth+columnGap) - columnGap
	l.gather()
	return l
}

// cardsThere are the boxes of the cards that are in the drawing now, by their ids.
func (l *layout) cardsThere() map[string]box {
	out := map[string]box{}
	for id := range l.st.Last {
		if strings.HasPrefix(id, "progress-task-") || strings.HasPrefix(id, "progress-plan-") {
			if e := l.p.alive(id); e != nil {
				out[id] = e.place()
			}
		}
	}
	return out
}

// cardOf is the card an element of the platform's belongs to; empty for another piece.
func cardBox(id string) string {
	for _, prefix := range []string{"progress-words-", "progress-step-"} {
		if key, ok := strings.CutPrefix(id, prefix); ok {
			return "progress-" + key
		}
	}
	if strings.HasPrefix(id, "progress-task-") || strings.HasPrefix(id, "progress-plan-") {
		return id
	}
	return ""
}

// gather finds what others drew, what of it belongs together, and which card it goes with.
func (l *layout) gather() {
	p := l.p
	parent := map[string]string{}
	var root func(id string) string
	root = func(id string) string {
		if parent[id] == "" || parent[id] == id {
			return id
		}
		parent[id] = root(parent[id])
		return parent[id]
	}
	join := func(a, b string) { parent[root(a)] = root(b) }
	ties := map[string]map[string]bool{} // the cards a thing is grouped with, or a label of
	tie := func(id, card string) {
		if ties[id] == nil {
			ties[id] = map[string]bool{}
		}
		ties[id][card] = true
	}
	var others []*element
	groups := map[string]string{}
	inGroup := map[string][]string{} // the cards in a group
	for _, id := range p.order {
		e := p.alive(id)
		if e == nil {
			continue
		}
		if isOurs(id) {
			for _, g := range e.strings("groupIds") {
				if card := cardBox(id); card != "" && !isOurs(g) {
					inGroup[g] = append(inGroup[g], card)
				}
			}
			continue
		}
		others = append(others, e)
	}
	isTied := func(e *element) bool {
		return e.kind() == "arrow" && (p.alive(e.bound("startBinding")) != nil || p.alive(e.bound("endBinding")) != nil)
	}
	tied := map[string]bool{}
	for _, e := range others {
		if isTied(e) {
			l.arrows = append(l.arrows, e)
			tied[e.id] = true
		}
	}
	for _, e := range others {
		if tied[e.id] {
			continue
		}
		container := e.text("containerId")
		if tied[container] {
			continue // the label of an arrow
		}
		for _, g := range e.strings("groupIds") {
			if groups[g] == "" {
				groups[g] = e.id
			}
			join(e.id, groups[g])
			for _, card := range inGroup[g] {
				tie(e.id, card)
			}
		}
		if p.alive(container) != nil {
			if card := cardBox(container); card != "" {
				tie(e.id, card)
			} else if !isOurs(container) {
				join(e.id, container)
			}
		}
	}
	byRoot := map[string]*thing{}
	cardsOf := map[*thing]map[string]bool{}
	for _, e := range others {
		if tied[e.id] || tied[e.text("containerId")] {
			continue
		}
		r := root(e.id)
		t := byRoot[r]
		if t == nil {
			t = &thing{old: e.place()}
			byRoot[r], cardsOf[t] = t, map[string]bool{}
			l.things = append(l.things, t)
		}
		t.members, t.old = append(t.members, e), t.old.with(e.place())
		if frame := p.alive(e.text("frameId")); frame != nil {
			t.frame = frame.id
		}
		maps.Copy(cardsOf[t], ties[e.id])
	}
	thingOf := l.thingOf()
	byArrow := map[*thing]map[string]bool{}
	for _, a := range l.arrows {
		for _, ends := range [][2]string{{"startBinding", "endBinding"}, {"endBinding", "startBinding"}} {
			t, card := thingOf[a.bound(ends[0])], cardBox(a.bound(ends[1]))
			if t != nil && card != "" {
				if byArrow[t] == nil {
					byArrow[t] = map[string]bool{}
				}
				byArrow[t][card] = true
			}
		}
	}

	there, cards := l.cardsThere(), map[string]box{} // those that stay in the drawing
	for _, tile := range l.t.tiles {
		if id := tile.card.box(); there[id] != (box{}) {
			cards[id] = there[id]
		}
	}
	ids := slices.Sorted(maps.Keys(cards))
	find := func(t *thing) {
		nearest, distance := "", besideCard
		for _, id := range ids {
			if gap := t.old.gap(cards[id]); gap < distance {
				nearest, distance = id, gap
			}
		}
		t.behind = l.isBehind(t.members[0].id, t.old, cards)
		x, y := t.old.middle()
		inTable := len(l.was.columns) > 0 && l.was.rowAt(y) != nil && x < l.was.right+columnGap/2 && x >= l.was.columns[0].from-namesWidth
		switch only := func(m map[string]bool) string {
			if len(m) == 1 {
				return slices.Collect(maps.Keys(m))[0]
			}
			return ""
		}; {
		case len(cardsOf[t]) > 0:
			t.card = only(cardsOf[t])
		case l.stillWith(t, cards) != "":
			t.card = l.stillWith(t, cards)
		case t.behind:
		case nearest != "":
			t.card = nearest
		case thingOf[t.frame] != nil && !thingOf[t.frame].behind:
			t.card = thingOf[t.frame].card
		case inTable:
			t.card = only(byArrow[t])
		}
		if _, stays := cards[t.card]; !stays {
			t.card = ""
		}
	}
	for _, inFrames := range []bool{false, true} { // the frames before what is in them
		for _, t := range l.things {
			if (t.frame != "") == inFrames {
				find(t)
			}
		}
	}
	// What is in a frame and goes with no card goes with the frame. Not when that is behind several cards: then all that is
	// in it goes its own way, as the cards do.
	for _, t := range l.things {
		if frame := thingOf[t.frame]; frame != nil && !frame.behind && frame.card == "" && t.card == "" && !t.behind {
			frame.holds, t.held = append(frame.holds, t), true
		}
	}
}

// isBehind reports whether something lies behind several cards, or did and is where it was: of the cards in a frame, the last
// one does not take the frame along.
func (l *layout) isBehind(id string, at box, cards map[string]box) bool {
	if was, there := l.st.With[id]; there && was.Card == "" && math.Abs(at.left-was.X) <= 0.5 && math.Abs(at.top-was.Y) <= 0.5 {
		return true
	}
	on, around := 0, false
	for _, card := range cards {
		if at.gap(card) <= 0 {
			on++
			around = around || at.with(card) == at
		}
	}
	return on > 1 && around
}

// stillWith is the card a thing was with, if it stands there as it did.
func (l *layout) stillWith(t *thing, cards map[string]box) string {
	was := l.st.With[t.members[0].id]
	at, there := cards[was.Card]
	if !there || math.Abs(t.old.left-at.left-was.X) > 0.5 || math.Abs(t.old.top-at.top-was.Y) > 0.5 {
		return ""
	}
	return was.Card
}

// remember notes which things went with which card, and which lie behind several.
func (l *layout) remember() {
	l.st.With = map[string]anchor{}
	for _, t := range l.things {
		if t.behind && t.card == "" {
			l.st.With[t.members[0].id] = anchor{"", round(t.old.left + t.dx), round(t.old.top + t.dy)}
		}
		if e := l.p.alive(t.card); e != nil {
			l.st.With[t.members[0].id] = anchor{t.card, round(t.old.left + t.dx - e.number("x")), round(t.old.top + t.dy - e.number("y"))}
		}
	}
}

func (l *layout) thingOf() map[string]*thing {
	out := map[string]*thing{}
	for _, t := range l.things {
		for _, e := range t.members {
			out[e.id] = t
		}
	}
	return out
}

// room is how far a has to stay from b: as far as such things stay apart, but no farther than they were, and not at all when
// one lay on the other.
func room(a, b solid) float64 {
	need := besideCard
	switch {
	case a.tile && b.tile:
		need = cardGap
	case !a.tile && !b.tile:
		need = between
	}
	if a.had && b.had {
		was := a.old.gap(b.old)
		if was < 0 {
			return math.Inf(-1)
		}
		need = min(need, was)
	}
	return need
}

// push is how far down the solids have to go to be clear of the others.
func push(solids, others []solid) float64 {
	down := 0.0
	for again := true; again; {
		again = false
		for _, a := range solids {
			at := a.at.moved(0, down)
			for _, b := range others {
				if need := room(a, b); at.gap(b.at) < need-0.01 {
					down += b.at.bottom + need - at.top
					at, again = a.at.moved(0, down), true
				}
			}
		}
	}
	return down
}

// place puts the solids where they are, or as far below as they have to go.
func (l *layout) place(solids []solid) []solid {
	down := push(solids, l.placed)
	for i := range solids {
		s := &solids[i]
		if s.at = s.at.moved(0, down); s.tile {
			s.mover.tile.at = s.at
		}
	}
	l.placed = append(l.placed, solids...)
	return solids
}

// solidsOf are a mover at a place: its card, whose upper left corner is at x and y, or what others drew.
func (l *layout) solidsOf(m *mover, old map[string]box, x, y float64) []solid {
	if m.tile == nil {
		var out []solid
		first := m.things[0].old
		for _, t := range m.things {
			out = append(out, solid{at: t.old.moved(x-first.left, y-first.top), old: t.old, had: true, mover: m})
		}
		return out
	}
	was, had := old[m.tile.card.box()]
	at := box4(x, y, m.tile.width, m.tile.height)
	out := []solid{{at: at, old: was, had: had, tile: true, mover: m}}
	for _, below := range []bool{false, true} { // what is below the card goes with its lower edge
		for _, t := range m.things {
			if t.old.top >= was.bottom != below {
				continue
			}
			dx, dy := at.left-was.left, at.top-was.top
			if t.old.left >= was.right {
				dx = at.right - was.right
			}
			if below {
				dy = at.bottom - was.bottom
			}
			s := solid{at: t.old.moved(dx, dy), old: t.old, had: true, mover: m}
			if below {
				s.at = s.at.moved(0, push([]solid{s}, out))
			}
			out = append(out, s)
		}
	}
	return out
}

// arrange finds the places: row by row from the top, first what stays where someone put it, then the cards one below the
// other, each clear of what is there.
func (l *layout) arrange() {
	old := l.cardsThere()
	with := map[string][]*thing{}
	stays := map[string][]*mover{} // by row; "\x00…" for what is above and below the table
	const above, below = "\x00above", "\x00below"
	type start struct{ x, rel float64 }
	from := map[*mover]start{}
	loose := map[string][]*mover{} // whose row is gone
	stay := func(m *mover, b box) {
		x, y := b.middle()
		if m.tile == nil && m.things[0].behind {
			x, y = b.left, b.top
		}
		dx, lost := l.shift(x)
		at := start{x: b.left + dx}
		m.lost = lost
		row := l.was.rowAt(y)
		switch {
		case row == nil && (len(l.was.rows) == 0 || y < l.was.rows[0].from):
			at.rel = b.top
			stays[above] = append(stays[above], m)
		case row == nil:
			at.rel = b.top - l.was.bottom
			stays[below] = append(stays[below], m)
		default:
			at.rel, m.inside, m.margin = b.top-row.from, b.bottom <= row.to, min(rowPad, row.to-b.bottom)
			if m.tile != nil {
				m.inside, m.margin = true, rowPad
			}
			if id, there := l.rowFor(row.id); there {
				stays[id] = append(stays[id], m)
			} else {
				at.rel = rowPad
				loose[id] = append(loose[id], m)
			}
		}
		from[m] = at
	}
	for _, t := range l.things {
		if t.card != "" {
			with[t.card] = append(with[t.card], t)
		} else if !t.held {
			stay(&mover{things: append([]*thing{t}, t.holds...)}, t.old)
		}
	}
	flows := map[[2]string][]*mover{}
	for _, tile := range l.t.tiles {
		id := tile.card.box()
		m := &mover{tile: tile, things: with[id]}
		if tile.card.Moved && l.stays(old[id]) {
			stay(m, old[id])
		} else {
			tile.card.Moved = false
			flows[[2]string{tile.row, tile.column}] = append(flows[[2]string{tile.row, tile.column}], m)
		}
	}
	at := func(m *mover, top float64) []solid { return l.solidsOf(m, old, from[m].x, top+from[m].rel) }
	// put places what stays together, and what does not fit any more farther down.
	put := func(list []*mover, top float64, placed func(m *mover, solids []solid)) {
		for _, lost := range []bool{false, true} {
			for _, m := range list {
				if m.lost != lost {
					continue
				}
				if solids := at(m, top); m.behind() {
					l.behind = append(l.behind, solids...)
				} else if solids = l.place(solids); placed != nil {
					placed(m, solids)
				}
			}
		}
	}

	put(stays[above], 0, nil)
	y := l.st.Origin[1] + firstRow
	for i := range l.t.rows {
		r := &l.t.rows[i]
		r.top = y
		if i > 0 { // all that stays in a row stays together
			var solids []solid
			for _, m := range stays[r.ID] {
				if !m.behind() {
					solids = append(solids, at(m, y)...)
				}
			}
			r.top += push(solids, l.placed)
		}
		least := rowLeast
		if n := len(r.lines); n > 1 {
			least = 2*nameTop + float64(n)*headingSize*lineHeight
		}
		r.bottom = r.top + least
		holds := func(solids []solid, margin float64) {
			for _, s := range solids {
				r.bottom = max(r.bottom, s.at.bottom+margin)
			}
		}
		put(stays[r.ID], r.top, func(m *mover, solids []solid) {
			if m.inside {
				holds(solids, m.margin)
			}
		})
		for _, c := range l.t.columns {
			next := r.top + rowPad
			for _, m := range flows[[2]string{r.ID, c.ID}] {
				holds(l.place(l.solidsOf(m, old, c.x, next)), rowPad)
				next = m.tile.at.bottom + cardGap
			}
		}
		for _, m := range loose[r.ID] {
			if solids := l.solidsOf(m, old, from[m].x, r.top+rowPad); m.behind() {
				l.behind = append(l.behind, solids...)
			} else {
				holds(l.place(solids), rowPad)
			}
		}
		y = r.bottom
	}
	l.bottom = y
	var solids []solid
	for _, m := range stays[below] {
		if !m.behind() {
			solids = append(solids, at(m, y)...)
		}
	}
	put(stays[below], y+push(solids, l.placed), nil)

	for _, s := range append(l.placed, l.behind...) {
		if !s.tile {
			for _, t := range s.things {
				if t.old == s.old {
					t.dx, t.dy = s.at.left-s.old.left, s.at.top-s.old.top
				}
			}
		}
	}
}

// stays reports whether a card someone moved stays there: the row it is in is still there.
func (l *layout) stays(at box) bool {
	_, y := at.middle()
	row := l.was.rowAt(y)
	if row == nil {
		return true
	}
	_, there := l.rowFor(row.id)
	return there
}

// rowFor is the row something goes to that was in a row: the same, or when that is gone the one above it, or below.
func (l *layout) rowFor(id string) (string, bool) {
	there := func(id string) bool { return slices.ContainsFunc(l.t.rows, func(r row) bool { return r.ID == id }) }
	if there(id) {
		return id, true
	}
	at := slices.IndexFunc(l.was.rows, func(s span) bool { return s.id == id })
	for i := at - 1; i >= 0; i-- {
		if there(l.was.rows[i].id) {
			return l.was.rows[i].id, false
		}
	}
	return l.t.rows[0].ID, false
}

// shift is how far something goes to the side whose middle was at x: with its column, or with the table's right edge. What
// was in a column that is gone goes to the right of the table.
func (l *layout) shift(x float64) (dx float64, lost bool) {
	columns := l.was.columns
	if len(columns) == 0 || x < columns[0].from-columnGap/2 {
		return 0, false
	}
	for _, c := range columns {
		if x >= c.to+columnGap/2 {
			continue
		}
		for _, now := range l.t.columns {
			if now.ID == c.id {
				return now.x - c.from, false
			}
		}
		return l.right + columnGap - c.from, true
	}
	return l.right - l.was.right, false
}

// carry moves what others drew to its new place, and the arrows with what they are tied to.
func (l *layout) carry() (bent []string) {
	ways := map[string][2]float64{} // by the id of what an arrow is tied to
	for _, t := range l.things {
		for _, e := range t.members {
			ways[e.id] = [2]float64{round(t.dx), round(t.dy)}
		}
	}
	for id, was := range l.from {
		if e := l.p.alive(id); e != nil {
			ways[id] = [2]float64{round(e.number("x") - was[0]), round(e.number("y") - was[1])}
		}
	}
	for _, t := range l.things {
		for _, e := range t.members {
			l.p.move(e, t.dx, t.dy)
		}
	}
	for _, a := range l.arrows {
		start, end := a.bound("startBinding"), a.bound("endBinding")
		from, tiedFrom := ways[start]
		to, tiedTo := ways[end]
		untie := values{}
		for name, id := range map[string]string{"startBinding": start, "endBinding": end} {
			if isOurs(id) && l.p.alive(id) == nil {
				untie[name] = nil
			}
		}
		if len(untie) > 0 {
			l.p.set(a.id, untie)
		}
		if !tiedFrom {
			from = to
		}
		if !tiedTo {
			to = from
		}
		label := l.label(a)
		if from == to {
			l.p.move(a, from[0], from[1])
			if label != nil {
				l.p.move(label, from[0], from[1])
			}
			continue
		}
		l.p.set(a.id, bend(a, from, to))
		if label != nil {
			l.p.move(label, (from[0]+to[0])/2, (from[1]+to[1])/2)
		}
		bent = append(bent, a.id)
	}
	return bent
}

// unframe takes what left its frame out of it: the editor cuts off what belongs to a frame where that ends. What stands in
// the frame as it did stays in it, also when a part of it is cut off.
func (l *layout) unframe() {
	thingOf := l.thingOf()
	for _, id := range l.p.order {
		e := l.p.alive(id)
		if e == nil {
			continue
		}
		frame := l.p.alive(e.text("frameId"))
		unit := l.p.alive(l.p.unit(id))
		was, framed := l.framed[unit.id]
		if frame == nil || !framed {
			continue
		}
		at, now := unit.place(), frame.place()
		if t := thingOf[id]; t != nil { // what belongs together leaves together
			was, at = t.old, t.old.moved(t.dx, t.dy)
		}
		before := l.framed[frame.id]
		if stayed := at.near(was.moved(now.left-before.left, now.top-before.top)); !stayed && now.with(at) != now {
			l.p.set(id, values{"frameId": nil})
		}
	}
}

func (l *layout) label(arrow *element) *element {
	for _, id := range l.p.order {
		if e := l.p.alive(id); e != nil && e.text("containerId") == arrow.id {
			return e
		}
	}
	return nil
}

// bend moves the two ends of an arrow each its own way.
func bend(a *element, from, to [2]float64) values {
	points := a.points()
	if len(points) == 0 {
		return values{}
	}
	last := &points[len(points)-1]
	last[0], last[1] = last[0]+to[0]-from[0], last[1]+to[1]-from[1]
	list := make([]any, len(points))
	b := box{}
	for i, p := range points {
		list[i] = []any{round(p[0]), round(p[1])}
		b = b.with(box{p[0], p[1], p[0], p[1]})
	}
	return values{"x": round(a.number("x") + from[0]), "y": round(a.number("y") + from[1]), "width": round(b.right - b.left), "height": round(b.bottom - b.top), "points": list}
}
