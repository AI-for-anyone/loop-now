package progress

import (
	"context"
	"encoding/json"
	"fmt"
	"maps"
	"slices"
	"strings"
	"unicode/utf8"

	"github.com/google/uuid"

	"loop-now/internal/server/apperr"
)

// What a progress drawing can hold.
const (
	mostColumns  = 6 // of the Manager's own
	mostRows     = 30
	mostCards    = 300
	longestText  = 200
	longestTitle = 60 // of a heading, the drawing or an id
)

// change is what the Manager changes (ProgressChange); nil is not given.
type change struct {
	Title, Note, Language *string
	Columns, Rows         *[]json.RawMessage
	Cards, Move           []json.RawMessage
	Create                *bool
}

// Set changes what the Manager says about the drawing, and brings it up to date. The drawing is made when it never was, or
// when the change asks for it; nil is returned when there is none then. After a mistake nothing is changed.
func (s *Service) Set(ctx context.Context, projectID uuid.UUID, raw json.RawMessage) (out *Address, err error) {
	ctx = context.WithoutCancel(ctx)
	err = s.with(ctx, projectID, func(b *board) error {
		create, err := b.change(ctx, raw)
		if err != nil {
			return err
		}
		switch {
		case b.d != nil:
			_, err = b.draw(ctx)
		case create || !b.deleted:
			err = b.make(ctx)
		default:
			err = b.save(ctx)
		}
		out = b.address()
		return err
	})
	return out, err
}

// fields reads an object into the variables for its fields and refuses any other field.
func fields(raw json.RawMessage, path string, into map[string]any) error {
	var object map[string]json.RawMessage
	if err := json.Unmarshal(raw, &object); err != nil || object == nil {
		if path == "" {
			return apperr.Invalid("body", "Must be a JSON object.")
		}
		return apperr.Invalid(strings.TrimSuffix(path, "."), "Must be an object.")
	}
	for _, name := range slices.Sorted(maps.Keys(object)) {
		target := into[name]
		if target == nil {
			return apperr.Invalid(path+name, "There is no such field. There are "+strings.Join(slices.Sorted(maps.Keys(into)), ", ")+".")
		}
		if err := json.Unmarshal(object[name], target); err != nil {
			return apperr.Invalid(path+name, "Must be "+kindOf(target)+".")
		}
	}
	return nil
}

func kindOf(target any) string {
	switch target.(type) {
	case *string, **string:
		return "a text"
	case **bool:
		return "true or false"
	case **int64:
		return "a whole number"
	}
	return "a list"
}

// text checks a text and returns it on one line, without spaces around it.
func text(field, s string, longest int) (string, error) {
	s = strings.Join(strings.Fields(s), " ")
	if utf8.RuneCountInString(s) > longest {
		return "", apperr.Invalid(field, fmt.Sprintf("Can be at most %d characters long.", longest))
	}
	return s, nil
}

func (b *board) change(ctx context.Context, raw json.RawMessage) (create bool, err error) {
	var c change
	if err := fields(raw, "", map[string]any{"title": &c.Title, "note": &c.Note, "language": &c.Language, "columns": &c.Columns, "rows": &c.Rows, "cards": &c.Cards, "move": &c.Move, "create": &c.Create}); err != nil {
		return false, err
	}
	st := b.st
	if c.Title != nil {
		title, err := text("title", *c.Title, longestTitle)
		if err != nil {
			return false, err
		}
		if st.Title = &title; title == "" {
			st.Title = nil
		}
	}
	if c.Note != nil {
		if st.Note, err = text("note", *c.Note, longestText); err != nil {
			return false, err
		}
		st.NoTime = false
	}
	if c.Language != nil {
		switch *c.Language {
		case "auto":
			st.Language, st.LanguageSet = "", false
		case "zh", "en":
			st.Language, st.LanguageSet = *c.Language, true
		default:
			return false, apperr.Invalid("language", "Must be zh, en or auto.")
		}
	}
	if err := b.changeColumns(c); err != nil {
		return false, err
	}
	if c.Rows != nil {
		if len(*c.Rows) > mostRows {
			return false, apperr.Invalid("rows", fmt.Sprintf("There can be at most %d.", mostRows))
		}
		rows, err := headings("rows", *c.Rows)
		if err != nil {
			return false, err
		}
		for i, r := range rows {
			switch {
			case r.ID == rowOther:
				return false, apperr.Invalid(fmt.Sprintf("rows[%d].id", i), "other is the row of the cards that stand in none of these.")
			case r.Title == "":
				return false, apperr.Invalid(fmt.Sprintf("rows[%d].title", i), "Is missing.")
			}
		}
		st.Rows = rows
		for _, c := range st.Cards {
			if !hasHeading(rows, c.Row) {
				c.Row = ""
			}
		}
	}
	if len(c.Cards) > mostCards {
		return false, apperr.Invalid("cards", fmt.Sprintf("There can be at most %d.", mostCards))
	}
	old := false
	for i, raw := range c.Cards {
		was, err := b.changeCard(ctx, fmt.Sprintf("cards[%d]", i), raw)
		if err != nil {
			return false, err
		}
		old = old || was
	}
	if old {
		if err := b.read(ctx); err != nil {
			return false, err
		}
	}
	return c.Create != nil && *c.Create, nil
}

func headings(field string, list []json.RawMessage) ([]heading, error) {
	out := []heading{}
	for i, raw := range list {
		var h heading
		var err error
		at := fmt.Sprintf("%s[%d]", field, i)
		if err = fields(raw, at+".", map[string]any{"id": &h.ID, "title": &h.Title}); err != nil {
			return nil, err
		}
		if h.ID, err = text(at+".id", h.ID, longestTitle); err != nil {
			return nil, err
		}
		if h.Title, err = text(at+".title", h.Title, longestTitle); err != nil {
			return nil, err
		}
		if h.ID == "" {
			return nil, apperr.Invalid(at+".id", "Is missing.")
		}
		if hasHeading(out, h.ID) {
			return nil, apperr.Invalid(at+".id", "Is there twice.")
		}
		out = append(out, h)
	}
	return out, nil
}

// changeColumns changes the columns and then moves cards between them: out of old ones too, into those there are then.
func (b *board) changeColumns(c change) error {
	st := b.st
	before, own := st.Columns, st.Columns
	if c.Columns != nil {
		list, err := headings("columns", *c.Columns)
		if err != nil {
			return err
		}
		own = nil
		platform := -1 // the last of the platform's in the list
		for i, h := range list {
			at := fmt.Sprintf("columns[%d]", i)
			n := slices.Index(platformColumns, h.ID)
			switch {
			case n < 0 && platform >= 0, n >= 0 && n < platform:
				return apperr.Invalid(at+".id", "done, doing and next stand at the end, in this order.")
			case n >= 0:
				platform = n
				if st.Titles[h.ID] = h.Title; h.Title == "" {
					delete(st.Titles, h.ID)
				}
			case h.Title == "":
				return apperr.Invalid(at+".title", "Is missing.")
			default:
				own = append(own, h)
			}
		}
		if len(own) > mostColumns {
			return apperr.Invalid("columns", fmt.Sprintf("There can be at most %d beside done, doing and next.", mostColumns))
		}
	}
	for _, h := range own {
		if !hasHeading(st.Columns, h.ID) {
			st.Columns = append(st.Columns[:len(st.Columns):len(st.Columns)], h)
		}
	}
	for i, raw := range c.Move {
		var from, to string
		at := fmt.Sprintf("move[%d]", i)
		if err := fields(raw, at+".", map[string]any{"from": &from, "to": &to}); err != nil {
			return err
		}
		for _, end := range []struct {
			name, id string
			among    []heading
		}{{"from", from, st.Columns}, {"to", to, own}} {
			if !slices.Contains(platformColumns, end.id) && !hasHeading(end.among, end.id) {
				return apperr.Invalid(at+"."+end.name, noColumn(end.among))
			}
		}
		for _, tile := range st.allTiles(b.f) {
			if tile.column == from {
				st.putInto(tile.card, to)
			}
		}
	}
	if st.Columns = own; c.Columns != nil {
		for _, card := range st.Cards {
			if hasHeading(before, card.Column) && !hasHeading(own, card.Column) {
				st.putInto(card, "")
			}
		}
	}
	return nil
}

func noColumn(own []heading) string {
	ids := make([]string, len(own))
	for i, h := range own {
		ids[i] = h.ID
	}
	return "There is no such column. There are " + strings.Join(append(ids, platformColumns...), ", ") + "."
}

// putInto puts a card into a column; that of its state for a task's card when the column is the platform's.
func (st *state) putInto(c *card, column string) {
	if c.Task != 0 && slices.Contains(platformColumns, column) {
		column = ""
	}
	c.Column = column
	c.settle()
}

// changeCard changes one card. old: it is the card of a task that was finished so long ago that it is not among the facts.
func (b *board) changeCard(ctx context.Context, at string, raw json.RawMessage) (old bool, err error) {
	var in struct {
		Task                  *int64
		ID, Text, Row, Column *string
		Hidden, Remove        *bool
	}
	if err := fields(raw, at+".", map[string]any{"task": &in.Task, "id": &in.ID, "text": &in.Text, "row": &in.Row, "column": &in.Column, "hidden": &in.Hidden, "remove": &in.Remove}); err != nil {
		return false, err
	}
	if (in.Task == nil) == (in.ID == nil) {
		return false, apperr.Invalid(at, "Must be named by either task or id.")
	}
	remove := in.Remove != nil && *in.Remove
	st := b.st
	var c *card
	words := ""
	if in.Text != nil {
		if words, err = text(at+".text", *in.Text, longestText); err != nil {
			return false, err
		}
	}
	if in.Task != nil {
		if c, old, err = b.cardOfTask(ctx, at, *in.Task); err != nil {
			return false, err
		}
	} else {
		id, err := text(at+".id", *in.ID, longestTitle)
		if err != nil {
			return false, err
		}
		switch c = st.cardByID(id); {
		case id == "":
			return false, apperr.Invalid(at+".id", "Must not be empty.")
		case c == nil && remove:
			return false, apperr.Invalid(at+".id", "There is no such card.")
		case c == nil && words == "":
			return false, apperr.Invalid(at+".text", "A new card needs a text.")
		case c == nil:
			if planned := slices.Collect(func(yield func(*card) bool) {
				for _, c := range st.Cards {
					if c.Task == 0 && !yield(c) {
						return
					}
				}
			}); len(planned) >= mostCards {
				return false, apperr.Invalid("cards", fmt.Sprintf("There can be at most %d cards without a task.", mostCards))
			}
			c = st.addPlanned(id)
		}
	}
	if remove {
		if c.Task != 0 {
			return false, apperr.Invalid(at+".remove", "It is the card of a task; hidden leaves it out of the drawing.")
		}
		st.Cards = slices.DeleteFunc(st.Cards, func(o *card) bool { return o == c })
		return false, nil
	}
	if in.Text != nil {
		if words == "" && c.Task == 0 {
			return false, apperr.Invalid(at+".text", "A card without a task needs a text.")
		}
		c.Text, c.Typed, c.NoNumber = words, "", false
	}
	if in.Row != nil {
		name, err := text(at+".row", *in.Row, longestTitle)
		if err != nil {
			return false, err
		}
		if c.Row = ""; name != "" {
			if c.Row = st.rowNamed(name); c.Row == "" {
				if len(st.Rows) >= mostRows {
					return false, apperr.Invalid(at+".row", fmt.Sprintf("There is no such row, and there are %d already.", mostRows))
				}
				c.Row = st.addRow(name)
			}
		}
		c.settle()
	}
	if in.Column != nil {
		column := strings.TrimSpace(*in.Column)
		switch ours := slices.Contains(platformColumns, column); {
		case ours && c.Task != 0:
			return false, apperr.Invalid(at+".column", "The card of a task stands in done or doing by itself; empty puts it there.")
		case column != "" && !ours && !hasHeading(st.Columns, column):
			return false, apperr.Invalid(at+".column", noColumn(st.Columns))
		}
		c.Column = column
		c.settle()
	}
	if in.Hidden != nil {
		if c.Hidden = *in.Hidden; !c.Hidden {
			for _, id := range []string{c.box(), c.words(), c.step()} {
				delete(st.Gone, id)
			}
		}
	}
	return old, nil
}

func (b *board) cardOfTask(ctx context.Context, at string, number int64) (c *card, old bool, err error) {
	for _, t := range b.f.Tasks {
		if t.Number == number {
			if c := b.st.cardOf(t.ID); c != nil {
				return c, false, nil
			}
			return b.st.addTask(number, t.ID), false, nil
		}
	}
	id, status, err := b.s.Store.TaskByNumber(ctx, b.project, number)
	switch {
	case apperr.Is(err, apperr.CodeNotFound):
		return nil, false, apperr.Invalid(at+".task", fmt.Sprintf("This project has no task #%d.", number))
	case err != nil:
		return nil, false, err
	case status == "cancelled":
		return nil, false, apperr.Invalid(at+".task", fmt.Sprintf("Task #%d was cancelled; it has no card.", number))
	}
	if c := b.st.cardOf(id); c != nil {
		return c, true, nil
	}
	return b.st.addTask(number, id), true, nil
}
