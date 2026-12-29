package progress

import (
	"encoding/json"
	"slices"
	"strconv"
	"strings"

	"github.com/google/uuid"
)

// The columns that are always there, after the Manager's own.
const (
	columnDone  = "done"
	columnDoing = "doing"
	columnNext  = "next"
	// rowOther has the cards without a row, when there are rows.
	rowOther = "other"
)

var platformColumns = []string{columnDone, columnDoing, columnNext}

type heading struct {
	ID    string `json:"id"`
	Title string `json:"title"`
}

// card is what is known of a card besides its task: what the Manager and others said about it, and where it was drawn.
type card struct {
	Key      string     `json:"key"`            // in the ids of its elements
	ID       string     `json:"id,omitempty"`   // the Manager's, of a planned card; it keeps it when it becomes a task's
	Task     int64      `json:"task,omitempty"` // the task's number; 0: it has none
	TaskID   *uuid.UUID `json:"taskId,omitempty"`
	Text     string     `json:"text,omitempty"` // empty: the task's title
	Typed    string     `json:"typed,omitempty"`
	NoNumber bool       `json:"noNumber,omitempty"`
	Row      string     `json:"row,omitempty"`
	Column   string     `json:"column,omitempty"` // empty: where its state belongs
	Hidden   bool       `json:"hidden,omitempty"`

	In     string  `json:"in,omitempty"`    // the column it was drawn in last; empty: it is not in the drawing
	Moved  bool    `json:"moved,omitempty"` // someone put it where it is
	Width  float64 `json:"width,omitempty"` // someone made it that wide, or high
	Height float64 `json:"height,omitempty"`
}

// The Typed of a card are the words as the editor broke them into lines, the number included, when someone typed them.

func (c *card) box() string   { return "progress-" + c.Key }
func (c *card) words() string { return "progress-words-" + c.Key }
func (c *card) step() string  { return "progress-step-" + c.Key }
func (c *card) group() string { return "progress-group-" + c.Key }

// settle forgets where someone put the card.
func (c *card) settle() { c.Moved, c.Width, c.Height = false, 0, 0 }

// names is what the drawing says beside the state of the tasks, whoever said it.
type names struct {
	Title       *string `json:"title,omitempty"` // nil: the project's name and the word for progress
	Note        string  `json:"note,omitempty"`
	NoTime      bool    `json:"noTime,omitempty"` // someone took the time out of the line below the title
	Language    string  `json:"language,omitempty"`
	LanguageSet bool    `json:"languageSet,omitempty"` // by the Manager

	Columns []heading         `json:"columns,omitempty"` // the Manager's own
	Titles  map[string]string `json:"titles,omitempty"`  // given to the platform's columns, and to the row of the others
	Rows    []heading         `json:"rows,omitempty"`
	Cards   []*card           `json:"cards,omitempty"`
	Seq     int               `json:"seq,omitempty"`
}

// values are fields of an element as they were written.
type values map[string]any

// drawn is what the platform drew last.
type drawn struct {
	Last   map[string]values     `json:"last,omitempty"`   // what it wrote into each of its elements, by id: the fields that change
	Gone   map[string]bool       `json:"gone,omitempty"`   // those someone deleted, by element id
	Off    map[string][2]float64 `json:"off,omitempty"`    // how far someone moved a piece that is no card
	Origin [2]float64            `json:"origin,omitempty"` // how far someone moved all of it
	With   map[string]anchor     `json:"with,omitempty"`   // what went with a card, by the id of its first element
	At     int64                 `json:"at,omitempty"`     // the time it says, in milliseconds since 1970
}

// anchor is the card something of others' stands at, and how far from its upper left corner. Between two cards it stays with
// the one it was with, until someone moves one of the two.
type anchor struct {
	Card string  `json:"card"`
	X    float64 `json:"x"`
	Y    float64 `json:"y"`
}

// state is what is kept of a project's progress drawing (project_progress.state).
type state struct {
	names
	drawn
	Made     bool     `json:"made,omitempty"`     // it was made once: a deleted one is not made again
	Revision int64    `json:"revision,omitempty"` // the drawing's when it was last drawn
	Said     string   `json:"said,omitempty"`     // what the tasks and the names were then (said)
	Pending  *pending `json:"pending,omitempty"`
}

// pending is a change of the drawing that may or may not have been made: it is saved before that, and taken out after.
// Made is told from the version and the nonce of its elements.
type pending struct {
	Elements map[string][2]float64 `json:"elements"`
	Before   json.RawMessage       `json:"before"` // the state without it
}

func parseState(raw []byte) (*state, error) {
	st := &state{}
	if len(raw) > 0 {
		if err := json.Unmarshal(raw, st); err != nil {
			return nil, err
		}
	}
	st.fill()
	return st, nil
}

func (st *state) fill() {
	if st.Titles == nil {
		st.Titles = map[string]string{}
	}
	if st.Last == nil {
		st.Last = map[string]values{}
	}
	if st.Gone == nil {
		st.Gone = map[string]bool{}
	}
	if st.Off == nil {
		st.Off = map[string][2]float64{}
	}
}

func (st *state) encode() json.RawMessage {
	raw, err := json.Marshal(st)
	if err != nil {
		panic(err) // numbers and strings
	}
	return raw
}

func (st *state) clone() *state {
	next, err := parseState(st.encode())
	if err != nil {
		panic(err)
	}
	return next
}

// forgetDrawing begins with an empty drawing: what is said stays.
func (st *state) forgetDrawing() {
	st.drawn, st.Pending, st.Revision, st.Said = drawn{}, nil, 0, ""
	for _, c := range st.Cards {
		c.settle()
		c.In = ""
	}
	st.fill()
}

func (st *state) cardOf(task uuid.UUID) *card {
	for _, c := range st.Cards {
		if c.TaskID != nil && *c.TaskID == task {
			return c
		}
	}
	return nil
}

func (st *state) cardByID(id string) *card {
	for _, c := range st.Cards {
		if c.ID != "" && c.ID == id {
			return c
		}
	}
	return nil
}

func (st *state) cardByKey(key string) *card {
	for _, c := range st.Cards {
		if c.Key == key {
			return c
		}
	}
	return nil
}

func taskKey(number int64) string { return "task-" + strconv.FormatInt(number, 10) }

func (st *state) addTask(number int64, id uuid.UUID) *card {
	c := &card{Key: taskKey(number), Task: number, TaskID: &id}
	st.Cards = append(st.Cards, c)
	return c
}

func (st *state) addPlanned(id string) *card {
	st.Seq++
	c := &card{Key: "plan-" + strconv.Itoa(st.Seq), ID: id}
	st.Cards = append(st.Cards, c)
	return c
}

func hasHeading(list []heading, id string) bool {
	return slices.ContainsFunc(list, func(h heading) bool { return h.ID == id })
}

// rowNamed returns the id of a row given by its id or its title; empty when there is none.
func (st *state) rowNamed(name string) string {
	name = strings.TrimSpace(name)
	if hasHeading(st.Rows, name) {
		return name
	}
	for _, r := range st.Rows {
		if r.Title == name {
			return r.ID
		}
	}
	return ""
}

// addRow makes a row, as the last.
func (st *state) addRow(title string) string {
	for {
		st.Seq++
		if id := "row-" + strconv.Itoa(st.Seq); !hasHeading(st.Rows, id) {
			st.Rows = append(st.Rows, heading{ID: id, Title: strings.TrimSpace(title)})
			return id
		}
	}
}

// useless reports whether nothing would be lost without a card: it is not in the drawing and nobody said anything
// about it.
func (st *state) useless(c *card) bool {
	return c.In == "" && c.ID == "" && c.Task != 0 && c.Text == "" && c.Row == "" && c.Column == "" && !c.Hidden && !c.NoNumber && !st.Gone[c.box()]
}
