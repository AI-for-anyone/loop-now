package progress

import (
	"cmp"
	"context"
	"slices"
	"strings"

	"github.com/google/uuid"

	"loop-now/internal/server/drawings"
)

// Board is what a progress drawing says, for the Manager (ProgressBoard in api/agent-openapi.yaml).
type Board struct {
	Drawing  *Address  `json:"drawing"`
	Title    string    `json:"title"`
	Note     string    `json:"note"`
	Language string    `json:"language"`
	Columns  []Heading `json:"columns"`
	Rows     []Heading `json:"rows"`
	Cards    []Card    `json:"cards"`
	Notes    []Note    `json:"notes"`
}

// Address is where the drawing is (ProgressDrawing).
type Address struct {
	ID      uuid.UUID `json:"id"`
	Name    string    `json:"name"`
	Address string    `json:"address"`
}

// Heading is a column or a row (ProgressHeading).
type Heading struct {
	ID    string `json:"id"`
	Title string `json:"title"`
}

// Card is ProgressCard.
type Card struct {
	ID      *string    `json:"id"`
	Task    *int64     `json:"task"`
	TaskID  *uuid.UUID `json:"taskId"`
	State   string     `json:"state"`
	Text    string     `json:"text"`
	Row     *string    `json:"row"`
	Column  string     `json:"column"`
	Moved   bool       `json:"moved"`
	Deleted bool       `json:"deleted"`
	Hidden  bool       `json:"hidden"`
}

// Note is a text somebody else wrote on it (ProgressNote).
type Note struct {
	Text   string         `json:"text"`
	By     drawings.Actor `json:"by"`
	Card   *string        `json:"card"`
	Task   *int64         `json:"task"`
	Row    *string        `json:"row"`
	Column *string        `json:"column"`
}

func (b *board) address() *Address {
	if b.d == nil {
		return nil
	}
	return &Address{ID: b.d.ID, Name: b.d.Name, Address: "/drawings/" + b.d.ID.String()}
}

// Board returns what the progress drawing of a project says, once it is up to date.
func (s *Service) Board(ctx context.Context, projectID uuid.UUID) (out Board, err error) {
	ctx = context.WithoutCancel(ctx)
	err = s.with(ctx, projectID, func(b *board) error {
		if b.d == nil { // it may be due, and nobody has looked yet
			if err := b.follow(ctx, false); err != nil {
				return err
			}
		}
		var p *page
		if b.d != nil {
			if p, err = b.draw(ctx); err != nil {
				return err
			}
		}
		out = b.says(p)
		return nil
	})
	return out, err
}

func optional(s string) *string {
	if s == "" {
		return nil
	}
	return &s
}

// says reads the board from what is known and from the page, which may be nil.
func (b *board) says(p *page) Board {
	st := b.st.clone() // table changes it
	t := st.table(b.f)
	out := Board{Drawing: b.address(), Title: t.title, Note: st.Note, Language: st.Language, Columns: []Heading{}, Rows: []Heading{}, Cards: []Card{}, Notes: []Note{}}
	for _, h := range st.Columns {
		out.Columns = append(out.Columns, Heading(h))
	}
	for i, title := range []string{t.in.done, t.in.doing(0), t.in.next} {
		out.Columns = append(out.Columns, Heading{platformColumns[i], cmp.Or(st.Titles[platformColumns[i]], title)})
	}
	for _, h := range st.Rows {
		out.Rows = append(out.Rows, Heading(h))
	}
	row := func(id string) *string {
		if !hasHeading(st.Rows, id) {
			return nil
		}
		return &id
	}
	rank := func(column string) int {
		return slices.IndexFunc(out.Columns, func(h Heading) bool { return h.ID == column })
	}
	tiles := st.allTiles(b.f)
	slices.SortStableFunc(tiles, func(a, b *tile) int { return cmp.Compare(rank(a.column), rank(b.column)) })
	for _, tile := range tiles {
		c := tile.card
		card := Card{ID: optional(c.ID), TaskID: c.TaskID, State: stateOf(tile.task), Text: tile.words(), Row: row(tile.row), Column: tile.column, Moved: c.Moved, Deleted: st.Gone[c.box()], Hidden: c.Hidden}
		if c.Task != 0 {
			card.Task = &c.Task
		}
		out.Cards = append(out.Cards, card)
	}
	if p == nil {
		return out
	}

	l := newLayout(st, t, p)
	thingOf := l.thingOf()
	type placed struct {
		Note
		x, y float64
	}
	var notes []placed
	for _, id := range p.order {
		e := p.alive(id)
		if e == nil || isOurs(id) || e.kind() != "text" {
			continue
		}
		text := strings.TrimSpace(cmp.Or(e.text("originalText"), e.text("text")))
		if text == "" {
			continue
		}
		n := placed{Note: Note{Text: text, By: e.who}}
		x, y := e.place().middle()
		n.x, n.y = x, y
		at := slices.IndexFunc(t.tiles, func(tile *tile) bool { return thingOf[id] != nil && tile.card.box() == thingOf[id].card })
		if at >= 0 {
			tile := t.tiles[at]
			n.Card, n.Row, n.Column = optional(tile.card.ID), row(tile.row), &tile.column
			if tile.card.Task != 0 {
				n.Task = &tile.card.Task
			}
		} else if r := l.was.rowAt(y); r != nil {
			for _, c := range l.was.columns {
				if x >= c.from-columnGap/2 && x < c.to+columnGap/2 {
					n.Row, n.Column = row(r.id), &c.id
				}
			}
		}
		notes = append(notes, n)
	}
	slices.SortStableFunc(notes, func(a, b placed) int { return cmp.Or(cmp.Compare(a.y, b.y), cmp.Compare(a.x, b.x)) })
	for _, n := range notes {
		out.Notes = append(out.Notes, n.Note)
	}
	return out
}
