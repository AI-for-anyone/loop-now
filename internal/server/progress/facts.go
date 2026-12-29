package progress

import (
	"cmp"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"slices"
	"strconv"
	"strings"
	"time"

	"github.com/google/uuid"
)

// What a card can be (ProgressCard.state).
const (
	stateDoing   = "doing"
	stateWaiting = "waiting"
	stateBlocked = "blocked"
	stateDone    = "done"
	statePlanned = "planned"
)

const (
	// keepDone is how long a finished card stays, mostDone how many of them there are at most, unless they are in a column
	// of the Manager's.
	keepDone = 7 * 24 * time.Hour
	mostDone = 20
)

// facts are what the drawing says about a project and its tasks.
type facts struct {
	Project string `json:"project"`
	Chinese bool   `json:"chinese,omitempty"` // the project or one of its Agents has a Chinese name
	Tasks   []task `json:"tasks"`
}

// task is a task as its card shows it.
type task struct {
	ID        uuid.UUID `json:"id"`
	Number    int64     `json:"number"`
	Title     string    `json:"title"`
	State     string    `json:"state"`
	Preparing bool      `json:"preparing,omitempty"`
	Done      int       `json:"done,omitempty"` // of its steps
	Steps     int       `json:"steps,omitempty"`
	At        []string  `json:"at,omitempty"`       // the titles of the steps it is at
	Asks      string    `json:"asks,omitempty"`     // the first line of its question to the person
	Approval  bool      `json:"approval,omitempty"` // it asks to approve something
	Reason    string    `json:"reason,omitempty"`   // the Agent's own words for why it is blocked
	Created   time.Time `json:"created"`
	Ended     time.Time `json:"ended,omitzero"`

	Asked *asked `json:"asked,omitempty"` // what its Manager said about its card
}

// asked is what the Manager says about a card when it makes the task (taskmodel.ProgressInput).
type asked struct {
	Row  string `json:"row,omitempty"`
	Text string `json:"text,omitempty"`
	Card string `json:"card,omitempty"`
}

// line is the small line below the words of a task's card; empty for none.
func (t *task) line(in tongue) string {
	at := strings.Join(t.At, in.between)
	switch t.State {
	case stateBlocked:
		return in.with(in.stuck, in.blocked, cmp.Or(t.Reason, at))
	case stateWaiting:
		if t.Approval {
			return in.approval
		}
		return in.with(in.asks, in.waiting, t.Asks)
	case stateDoing:
		if t.Preparing || t.Steps == 0 {
			return in.preparing
		}
		return strings.TrimSuffix(strconv.Itoa(t.Done)+"/"+strconv.Itoa(t.Steps)+" · "+at, " · ")
	}
	return ""
}

func (in tongue) with(say func(string) string, alone, what string) string {
	if what == "" {
		return alone
	}
	return say(what)
}

func firstLine(text string) string {
	for line := range strings.Lines(text) {
		if line = strings.TrimSpace(line); line != "" {
			return line
		}
	}
	return ""
}

// said names facts and names, for telling whether something is new.
func (st *state) said(f facts) string {
	raw, err := json.Marshal([]any{f, st.names})
	if err != nil {
		panic(err)
	}
	sum := sha256.Sum256(raw)
	return hex.EncodeToString(sum[:])
}

// hear takes over what the Manager said about the cards of new tasks.
func (st *state) hear(f facts) {
	for _, t := range f.Tasks {
		if t.Asked == nil || st.cardOf(t.ID) != nil {
			continue
		}
		var c *card
		if t.Asked.Card != "" {
			taken := func(c *card) bool {
				return c.Task != 0 && slices.ContainsFunc(f.Tasks, func(t task) bool { return t.Number == c.Task })
			}
			if c = st.cardByID(t.Asked.Card); c != nil && !taken(c) {
				id := t.ID
				if c.Task, c.TaskID = t.Number, &id; slices.Contains(platformColumns, c.Column) {
					c.Column = ""
				}
				c.Typed, c.NoNumber = "", false
			} else {
				c = nil
			}
		}
		if c == nil {
			c = st.addTask(t.Number, t.ID)
		}
		if t.Asked.Text != "" {
			c.Text, c.Typed = t.Asked.Text, ""
		}
		if t.Asked.Row != "" {
			if c.Row = st.rowNamed(t.Asked.Row); c.Row == "" {
				c.Row = st.addRow(t.Asked.Row)
			}
		}
	}
}
