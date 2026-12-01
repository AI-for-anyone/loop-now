package httpapi

import (
	"encoding/json"
	"net/http"
	"time"
)

// agentCommand is AgentCommand in the API: one entry of the "/" menu on the conversation page.
type agentCommand struct {
	Name              string          `json:"name"`
	Group             string          `json:"group"`
	Invocation        string          `json:"invocation"`
	ArgumentHint      *string         `json:"argumentHint"`
	Origin            *string         `json:"origin"`
	Description       json.RawMessage `json:"description"` // LocalizedText or null: the CLI's own text, or Loop Now's Chinese/English object
	Available         bool            `json:"available"`
	UnavailableReason *string         `json:"unavailableReason"`
}

// listAgentCommands lists the "/" menu of the conversation page in three groups: Loop Now's own commands (marked as
// usable right now or not, by runtime and session state), then the commands and Skills the Agent's CLI reported the
// last time it ran. A CLI is never started just to list them.
func (s *Server) listAgentCommands(w http.ResponseWriter, r *http.Request) {
	id, err := pathUUID(r, "agentId")
	if err != nil {
		s.fail(w, r, err)
		return
	}
	menu, err := s.Conv.Menu(r.Context(), id)
	if err != nil {
		s.fail(w, r, err)
		return
	}
	out := struct {
		Runtime    string         `json:"runtime"`
		CapturedAt *time.Time     `json:"capturedAt"`
		Commands   []agentCommand `json:"commands"`
	}{Runtime: menu.Runtime, CapturedAt: menu.CapturedAt, Commands: make([]agentCommand, 0, len(menu.Commands))}
	for _, c := range menu.Commands {
		desc := json.RawMessage("null")
		switch {
		case c.Description != nil:
			desc, err = json.Marshal(c.Description)
		case c.Text != nil:
			desc, err = json.Marshal(*c.Text)
		}
		if err != nil {
			s.fail(w, r, err)
			return
		}
		out.Commands = append(out.Commands, agentCommand{Name: c.Name, Group: c.Group, Invocation: c.Invocation, ArgumentHint: optional(c.Hint),
			Origin: optional(c.Origin), Description: desc, Available: c.Available, UnavailableReason: optional(c.UnavailableReason)})
	}
	writeJSON(w, http.StatusOK, out)
}

// optional is s, or nil when it is empty.
func optional(s string) *string {
	if s == "" {
		return nil
	}
	return &s
}
