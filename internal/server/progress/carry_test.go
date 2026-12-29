package progress

import (
	"fmt"
	"math/rand/v2"
	"slices"
	"testing"
)

// What stands at a card goes where the card goes, and the arrow between them with both.
func TestNoteGoesWithItsCard(t *testing.T) {
	d := newDesk(t)
	for n := range int64(4) {
		d.task(n+1, "A task")
	}
	d.st.addPlanned("later").Text = "Later" // so that there is a column at the right
	d.look()
	two := d.at(rectOf(2))
	d.draw("beside", "text", box{two.right + 10, two.top + 5, two.right + 90, two.top + 25}, nil)
	three := d.at(rectOf(3))
	d.draw("far", "text", box{three.right + 80, three.top, three.right + 160, three.top + 20}, nil)
	d.arrow("tie", "far", rectOf(3), [2]float64{three.right + 80, three.top + 10}, [2]float64{three.right + 1, three.top + 20})
	d.draw("grouped", "rectangle", box{three.left + 300, three.bottom + 200, three.left + 340, three.bottom + 240}, values{"groupIds": []any{"g"}})
	d.draw("grouped too", "ellipse", box{three.left + 350, three.bottom + 200, three.left + 390, three.bottom + 240}, values{"groupIds": []any{"g"}})
	below := d.at("grouped").top - d.at("progress-end").top

	d.finish(2)
	d.finish(3)
	d.look()
	at := d.at(rectOf(2))
	if note := d.at("beside"); note.left != at.right+10 || note.top != at.top+5 {
		t.Errorf("the note is at %v, its card at %v", note, at)
	}
	three = d.at(rectOf(3))
	if note, arrow := d.at("far"), d.at("tie"); arrow.right != note.left || arrow.left != three.right+1 {
		t.Errorf("the arrow is at %v, between %v and %v", arrow, three, note)
	}
	if len(d.bent) != 0 {
		t.Errorf("bent %v", d.bent)
	}
	if got := d.at("grouped").top - d.at("progress-end").top; got != below || d.at("grouped too").top != d.at("grouped").top {
		t.Errorf("what was %.1f below the table is %.1f below it", below, got)
	}
	d.quiet("nothing new")
}

// An arrow between two things that go different ways keeps both ends.
func TestArrowBetweenTwoCards(t *testing.T) {
	d := newDesk(t)
	d.task(1, "One")
	d.task(2, "Two")
	d.look()
	one, two := d.at(rectOf(1)), d.at(rectOf(2))
	d.arrow("tie", rectOf(1), rectOf(2), [2]float64{one.right, one.top + 20}, [2]float64{one.right + 60, one.top + 60}, [2]float64{two.right, two.top + 20})
	d.finish(1)
	d.look()
	if !slices.Equal(d.bent, []string{"tie"}) {
		t.Errorf("to be bent anew: %v, want the arrow", d.bent)
	}
	was, now := one, d.at(rectOf(1))
	arrow := &element{f: d.elements["tie"]}
	points := arrow.points()
	x, y, last := arrow.number("x"), arrow.number("y"), points[len(points)-1]
	if x != was.right+now.left-was.left || y != was.top+20+now.top-was.top {
		t.Errorf("it begins at %.1f, %.1f; the card went from %v to %v", x, y, was, now)
	}
	if two = d.at(rectOf(2)); x+last[0] != two.right || y+last[1] != two.top+20 {
		t.Errorf("it ends at %.1f, %.1f, the card is at %v", x+last[0], y+last[1], two)
	}
	d.want(rectOf(1), "boundElements", []any{map[string]any{"id": "progress-words-task-1", "type": "text"}, map[string]any{"id": "tie", "type": "arrow"}})
	// Its card leaves: the arrow stays, tied to nothing.
	d.f.Tasks = d.f.Tasks[1:]
	d.look()
	if d.elements["tie"]["startBinding"] != nil || d.elements["tie"]["endBinding"] == nil {
		t.Errorf("tied to %v and %v", d.elements["tie"]["startBinding"], d.elements["tie"]["endBinding"])
	}
}

// What stands somewhere in the table goes with its row and column, what is at its right with that edge.
func TestThingsInTheTable(t *testing.T) {
	d := newDesk(t)
	d.st.Rows = []heading{{"a", "A"}, {"b", "B"}}
	d.task(1, "One")
	d.task(2, "Two")
	d.st.addTask(1, d.on(1).ID).Row = "a"
	d.st.addTask(2, d.on(2).ID).Row = "b"
	d.look()
	line := d.at("progress-line-b").top
	d.draw("cell", "ellipse", box4(200, line+30, 100, 30), nil)
	d.draw("right", "ellipse", box4(900, line+30, 100, 30), nil)
	d.draw("above", "text", box4(500, -110, 100, 30), nil)
	for n := range int64(3) {
		d.task(n+3, "One more")
		d.st.addTask(n+3, d.on(n+3).ID).Row = "a"
	}
	c := d.st.addPlanned("later")
	c.Text = "Later"
	c.Row = "a"
	d.look()
	now := d.at("progress-line-b").top
	if now < line+100 {
		t.Fatalf("the row did not grow: %.1f, %.1f", line, now)
	}
	d.wantAt("cell", 200, now+30)
	d.wantAt("right", 900+366, now+30)
	d.wantAt("above", 500, -110)
	d.st.Columns = []heading{{"released", "Released"}}
	d.look()
	d.wantAt("cell", 200+366, d.at("progress-line-b").top+30)
	// Its row goes: it stays in the table, on nothing.
	d.st.Rows = d.st.Rows[:1]
	d.st.cardOf(d.on(2).ID).Row = ""
	d.look()
	if at := d.at("cell"); at.left != 566 || at.bottom > d.at("progress-end").top {
		t.Errorf("it is at %v, the table ends at %v", at, d.at("progress-end"))
	}
}

// A frame around several cards is behind them: new ones do not flee from it.
func TestSomethingBehindTheCards(t *testing.T) {
	d := newDesk(t)
	d.task(1, "One")
	d.task(2, "Two")
	d.look()
	d.draw("around", "rectangle", box4(350, 60, 362, 600), nil)
	d.task(3, "Three")
	d.look()
	d.wantAt(rectOf(3), 366, 82+2*75.5)
	d.wantAt("around", 350, 60)
}

// frame draws a frame of the editor. What lies in it as a whole belongs to it from then on.
func (d *desk) frame(id string, b box) {
	d.t.Helper()
	d.draw(id, "frame", b, values{"name": nil})
	for _, other := range slices.Clone(d.order) {
		if f := d.elements[other]; other != id && d.there(other) && f["type"] != "frame" && f["frameId"] == nil && b.with(d.at(d.unitOf(other))) == b {
			d.change(other, values{"frameId": id})
		}
	}
}

// unitOf is what an element belongs to: the card for the words on it.
func (d *desk) unitOf(id string) string {
	if card := cardBox(id); card != "" && d.there(card) {
		return card
	}
	if shape, _ := d.elements[id]["containerId"].(string); d.there(shape) {
		return shape
	}
	return id
}

// frameAt is the frame at a place, the last one drawn; nil for none.
func (d *desk) frameAt(x, y float64) any {
	for _, id := range slices.Backward(d.order) {
		if d.there(id) && d.elements[id]["type"] == "frame" && d.at(id).gap(box{x, y, x, y}) < 0 {
			return id
		}
	}
	return nil
}

// cut are the elements of which the editor shows only a part or nothing: it cuts off what belongs to a frame where that ends.
func (d *desk) cut() []string {
	var out []string
	for _, id := range d.order {
		if frame, _ := d.elements[id]["frameId"].(string); d.there(id) && d.there(frame) {
			if b := d.at(frame); b.with(d.at(d.unitOf(id))) != b {
				out = append(out, id)
			}
		}
	}
	return out
}

// A frame around several cards is like anything else behind them, but what leaves it must not belong to it any more, or
// nobody would see it: neither the card nor the note that goes with it.
func TestCardLeavesTheFrame(t *testing.T) {
	d := newDesk(t)
	d.task(1, "One")
	d.task(2, "Two")
	d.look()
	one, two := d.at(rectOf(1)), d.at(rectOf(2))
	d.draw("note", "text", box4(one.right+10, one.top+5, 60, 20), nil)
	d.draw("far", "text", box4(two.right+60, two.top+5, 60, 20), nil)
	d.arrow("tie", "far", rectOf(1), [2]float64{two.right + 60, two.top + 15}, [2]float64{one.right + 1, one.top + 40})
	d.draw("sketch", "ellipse", box4(two.left, two.bottom+60, 60, 40), nil)
	around := box{one.left - 20, one.top - 14, two.right + 140, two.bottom + 120}
	d.frame("around", around)
	first := []string{rectOf(1), "progress-words-task-1", "progress-step-task-1", "note", "tie"}
	second := []string{rectOf(2), "progress-words-task-2", "progress-step-task-2", "far", "sketch"}
	for _, id := range append(slices.Clone(first), second...) {
		d.want(id, "frameId", "around")
	}

	d.finish(1)
	d.look()
	now := d.at(rectOf(1))
	d.wantAt("note", now.right+10, now.top+5)
	for _, id := range first {
		if d.there(id) {
			d.want(id, "frameId", nil)
		}
	}
	for _, id := range second {
		d.want(id, "frameId", "around")
	}
	d.wantAt("around", around.left, around.top)
	if cut := d.cut(); len(cut) > 0 {
		t.Errorf("cut off: %v", cut)
	}
	d.quiet("nothing new")
}

// A frame around one card goes with it, and all of the card stays in it: the small line it gets later too.
func TestFrameAroundOneCard(t *testing.T) {
	d := newDesk(t)
	d.task(1, "One")
	c := d.st.addPlanned("later")
	c.Text = "Later"
	d.look()
	at := d.at(c.box())
	d.draw("under", "text", box4(at.left+20, at.bottom+10, 60, 20), nil)
	d.frame("around", box{at.left - 15, at.top - 15, at.right + 15, at.bottom + 40})
	c = d.st.cardByID("later")
	c.Column, c.Text = columnDoing, "Later, with so many words that the card has to be a line higher"
	d.look()
	at = d.at(c.box())
	d.wantAt("under", at.left+20, at.bottom+10)
	d.want("under", "frameId", nil) // the frame is as high as it was
	d.wantAt("around", at.left-15, at.top-15)
	for _, id := range []string{c.box(), c.words()} {
		d.want(id, "frameId", "around")
	}

	one := d.at(rectOf(1))
	d.on(1).State, d.on(1).Ended = stateDone, d.now
	d.look()
	one = d.at(rectOf(1))
	d.frame("another", box{one.left - 15, one.top - 15, one.right + 15, one.bottom + 40})
	d.on(1).State = stateDoing // taken up again
	d.look()
	one = d.at(rectOf(1))
	d.wantAt("another", one.left-15, one.top-15)
	d.want("progress-step-task-1", "frameId", "another")
}

// A frame with no card in it goes with its row, and what is in it with the frame.
func TestFrameWithoutCards(t *testing.T) {
	d := newDesk(t)
	d.st.Rows = []heading{{"a", "A"}, {"b", "B"}}
	for n, row := range []string{"a", "b"} {
		d.task(int64(n+1), "One")
		d.st.addTask(int64(n+1), d.on(int64(n+1)).ID).Row = row
	}
	d.look()
	line := d.at("progress-line-b").top
	d.draw("sketch", "ellipse", box4(200, line+30, 100, 30), nil)
	d.draw("another", "ellipse", box4(320, line+80, 100, 30), nil)
	d.frame("around", box4(170, line+20, 270, 120))
	d.task(3, "One more")
	d.st.addTask(3, d.on(3).ID).Row = "a"
	d.look()
	now := d.at("progress-line-b").top
	if now < line+50 {
		t.Fatalf("the row did not grow: %.1f, %.1f", line, now)
	}
	d.wantAt("around", 170, now+20)
	d.wantAt("sketch", 200, now+30)
	d.wantAt("another", 320, now+80)
	d.want("sketch", "frameId", "around")
	d.want("another", "frameId", "around")
}

// Someone frames all of the board: what grows out of the frame is seen in full, the rest stays in it.
func TestFrameAroundAll(t *testing.T) {
	d := newDesk(t)
	d.st.Rows = []heading{{"a", "A"}, {"b", "B"}}
	for n, row := range []string{"a", "b"} {
		d.task(int64(n+1), "One")
		d.st.addTask(int64(n+1), d.on(int64(n+1)).ID).Row = row
	}
	d.look()
	end := d.at("progress-end")
	d.frame("around", box{-30, -150, end.right + 30, end.bottom + 30})
	d.want("progress-title", "frameId", "around")
	d.want("progress-heading-doing", "frameId", "around")
	d.want("progress-end", "frameId", "around")
	for n := range int64(3) {
		d.task(n+3, "One more")
		d.st.addTask(n+3, d.on(n+3).ID).Row = "a"
	}
	d.st.addPlanned("later").Text = "Later"
	d.look()
	d.want("progress-title", "frameId", "around")
	d.want("progress-heading-doing", "frameId", "around")
	d.want(rectOf(1), "frameId", "around")
	for _, id := range []string{rectOf(2), "progress-words-task-2", "progress-step-task-2", "progress-line-b", "progress-row-b", "progress-end"} {
		d.want(id, "frameId", nil)
	}
	if cut := d.cut(); len(cut) > 0 {
		t.Errorf("cut off: %v", cut)
	}
}

// What a person has put half into a frame stays as they see it.
func TestCardHalfInAFrame(t *testing.T) {
	d := newDesk(t)
	d.task(1, "One")
	d.look()
	one := d.at(rectOf(1))
	d.frame("around", box{one.left + 100, one.top - 20, one.right + 100, one.bottom + 20})
	for _, id := range []string{rectOf(1), "progress-words-task-1", "progress-step-task-1"} {
		d.change(id, values{"frameId": "around"})
	}
	d.on(1).State = stateBlocked
	d.look()
	d.want(rectOf(1), "frameId", "around")
}

// covered are the pairs of things of which one lies on the other: of what others drew and the cards, by their ids.
func (d *desk) covered(others []string) map[string]bool {
	out := map[string]bool{}
	all := append(d.cards(), others...)
	for i, a := range all {
		for _, b := range all[i+1:] {
			if d.there(a) && d.there(b) && d.at(a).gap(d.at(b)) < -0.05 {
				out[a+" "+b] = true
			}
		}
	}
	return out
}

// Whatever people put wherever, and whatever the tasks do: nothing comes to lie on anything it did not lie on before, what
// others drew keeps its size, nothing that was seen is cut off by a frame, and a second look changes nothing.
func TestNothingIsCovered(t *testing.T) {
	for seed := range uint64(100) {
		r := rand.New(rand.NewPCG(seed, 1))
		d := newDesk(t)
		var others []string
		var number int64
		more := func() {
			number++
			d.task(number, "A task with a title of some length "+fmt.Sprint(r.IntN(1000)*r.IntN(1000000)))
			if c := d.st.addTask(number, d.on(number).ID); len(d.st.Rows) > 0 && r.IntN(4) > 0 {
				c.Row = d.st.Rows[r.IntN(len(d.st.Rows))].ID
			}
		}
		if r.IntN(3) > 0 {
			for i := range 1 + r.IntN(4) {
				d.st.Rows = append(d.st.Rows, heading{fmt.Sprint("r", i), fmt.Sprint("Row ", i)})
			}
		}
		for range 1 + r.IntN(6) {
			more()
		}
		d.look()
		for round := range 12 {
			switch r.IntN(5) {
			case 0:
				id := fmt.Sprint("note ", len(others))
				x, y := float64(r.IntN(1300)-50), float64(r.IntN(700)-150)
				d.draw(id, "rectangle", box4(x, y, float64(20+r.IntN(200)), float64(15+r.IntN(80))), values{"frameId": d.frameAt(x, y)})
				others = append(others, id)
			case 1:
				if cards := d.cards(); len(cards) > 0 {
					card := cards[r.IntN(len(cards))]
					d.drag(card[len("progress-"):], float64(r.IntN(400)-200), float64(r.IntN(400)-200))
					for _, id := range slices.Clone(d.order) {
						if d.there(id) && d.unitOf(id) == card {
							d.change(id, values{"frameId": d.frameAt(d.at(card).left, d.at(card).top)})
						}
					}
				}
			case 2:
				if cards := d.cards(); len(cards) > 0 {
					at := d.at(cards[r.IntN(len(cards))])
					d.frame(fmt.Sprint("frame ", round), box4(at.left-15, at.top-10, float64(300+r.IntN(500)), float64(60+r.IntN(400))))
				}
			}
			before, kept, cut := d.covered(others), d.cards(), d.cut()
			for range 1 + r.IntN(3) {
				i := r.IntN(len(d.f.Tasks) + 1)
				switch {
				case i == len(d.f.Tasks):
					more()
				case d.f.Tasks[i].State == stateDone && r.IntN(2) == 0 && len(d.f.Tasks) > 1:
					d.f.Tasks = slices.Delete(d.f.Tasks, i, i+1)
				case r.IntN(2) == 0:
					d.finish(d.f.Tasks[i].Number)
				default:
					d.f.Tasks[i].State, d.f.Tasks[i].Asks = stateWaiting, "Which one?"
				}
			}
			switch r.IntN(12) {
			case 0:
				d.st.Columns = append(d.st.Columns, heading{fmt.Sprint("c", round), "Released"})
			case 1:
				d.st.Columns = nil
			case 2:
				if n := len(d.st.Rows); n > 0 {
					d.st.Rows = slices.Delete(d.st.Rows, n/2, n/2+1)
				}
			}
			d.look()
			for pair := range d.covered(others) {
				if !before[pair] {
					t.Fatalf("seed %d, round %d: %s lie on each other (cards before: %v)", seed, round, pair, kept)
				}
			}
			for _, id := range d.cut() {
				if !slices.Contains(cut, id) {
					t.Fatalf("seed %d, round %d: %s is cut off by its frame", seed, round, id)
				}
			}
			for i := range others {
				if b := d.at(others[i]); b.right-b.left < 20 || b.bottom-b.top < 15 {
					t.Fatalf("seed %d: %s is %v", seed, others[i], b)
				}
			}
			if changed := d.look(); len(changed) > 0 {
				t.Fatalf("seed %d, round %d: a second look changes %v", seed, round, changed)
			}
		}
	}
}
