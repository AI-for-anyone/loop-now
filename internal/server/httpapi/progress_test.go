package httpapi_test

import (
	"strings"
	"testing"

	"github.com/google/uuid"

	"loop-now/internal/server/drawings"
	"loop-now/internal/server/progress"
	"loop-now/internal/server/taskmodel"
)

// makeTask makes a task as the Manager; progress is what it says about the card.
func makeTask(t *testing.T, manager caller, agent uuid.UUID, title string, card any, action uuid.UUID, status int) []byte {
	t.Helper()
	body := map[string]any{"actionId": action, "title": title, "request": map[string]any{}, "workflow": map[string]any{"startStepId": "work", "edges": []any{},
		"steps": []any{map[string]any{"id": "work", "title": "Handle", "description": "Do it", "agentId": agent, "inputFields": []any{}, "outputFields": []any{}, "inputs": map[string]any{}}}}}
	if card != nil {
		body["progress"] = card
	}
	return manager.expect(status, "POST", "/tasks", body)
}

// The Manager says what the cards say, in its chat and in a task; the console can make the drawing; nobody else can.
func TestProgressOverTheAPIs(t *testing.T) {
	e, manager, first := taskEnv(t)
	agent := first.Nodes[0].AgentID
	board := decode[progress.Board](t, manager.expect(200, "GET", "/progress", nil))
	if board.Drawing == nil || board.Title != e.dc.Project.Name+" progress" || len(board.Cards) != 1 || board.Cards[0].Text != "General task" {
		t.Fatalf("the board: %+v", board)
	}
	type result struct{ Drawing *progress.Address }
	set := decode[result](t, manager.expect(200, "PATCH", "/progress", map[string]any{
		"title": "Notes", "note": "The first week", "rows": []any{map[string]any{"id": "a", "title": "Left side"}},
		"cards": []any{map[string]any{"task": 1, "text": "Begin", "row": "a"}, map[string]any{"id": "later", "text": "Night mode", "row": "a"}}}))
	if set.Drawing == nil || set.Drawing.ID != board.Drawing.ID || set.Drawing.Address != "/drawings/"+set.Drawing.ID.String() {
		t.Fatalf("after a change: %+v", set)
	}

	// The card of a new task: with it, or not at all; and the same task again when the request is sent again.
	action := uuid.New()
	card := map[string]any{"row": "Website", "text": "Dark colors", "card": "later"}
	second := decode[taskmodel.Detail](t, makeTask(t, manager, agent, "Implement the night mode", card, action, 201))
	if again := decode[taskmodel.Detail](t, makeTask(t, manager, agent, "Implement the night mode", card, action, 201)); again.Task.ID != second.Task.ID {
		t.Error("the request sent again made another task")
	}
	for field, card := range map[string]any{"progress.card": map[string]any{"card": "later"}, "progress.row": map[string]any{"row": " "}} {
		if out := string(makeTask(t, manager, agent, "Refused", card, uuid.New(), 422)); !strings.Contains(out, field) {
			t.Errorf("%s: %s", field, out)
		}
	}
	instance := e.agentCaller(first.Nodes[0].RuntimeID)
	board = decode[progress.Board](t, instance.expect(200, "GET", "/progress", nil))
	if len(board.Cards) != 2 || board.Note != "The first week" || len(board.Rows) != 2 {
		t.Fatalf("the board: %+v", board)
	}
	if c := board.Cards[1]; c.Task == nil || *c.Task != 2 || c.ID == nil || *c.ID != "later" || c.Text != "Dark colors" || c.Row == nil || *c.Row != board.Rows[1].ID || board.Rows[1].Title != "Website" {
		t.Errorf("the planned card: %+v", c)
	}
	instance.expect(200, "PATCH", "/progress", map[string]any{"note": ""})

	invalid := []string{"X-Contract-Invalid-Request", "1"}
	if out := string(manager.expect(422, "PATCH", "/progress", map[string]any{"note": "x", "cards": []any{map[string]any{"task": 1, "colour": "red"}}}, invalid...)); !strings.Contains(out, "cards[0].colour") {
		t.Errorf("a wrong field: %s", out)
	}
	manager.expect(422, "PATCH", "/progress", []byte("nothing"), invalid...)
	manager.expect(413, "PATCH", "/progress", map[string]any{"title": strings.Repeat("x", 2<<20)}, invalid...)

	other, _ := e.newAgent("Worker")
	for _, id := range []uuid.UUID{other.ID, e.platformAgent("inspector").ID} {
		e.agentCaller(id).expectError(403, "forbidden", "GET", "/progress", nil)
		e.agentCaller(id).expectError(403, "forbidden", "PATCH", "/progress", map[string]any{"note": "x"})
	}

	// It stays deleted until someone asks for it: the console, or the Manager.
	path := "/projects/" + e.dc.Project.ID.String() + "/progress-drawing"
	if d := decode[drawings.Drawing](t, e.expect(200, "POST", path, nil)); d.ID != set.Drawing.ID || !d.Progress {
		t.Errorf("there is one already: %+v", d)
	}
	e.expect(204, "DELETE", "/drawings/"+set.Drawing.ID.String(), nil)
	if got := decode[result](t, manager.expect(200, "PATCH", "/progress", map[string]any{"note": "x"})); got.Drawing != nil {
		t.Errorf("a deleted one was made again: %+v", got)
	}
	d := decode[drawings.Drawing](t, e.expect(200, "POST", path, nil))
	if d.ID == set.Drawing.ID || !d.Progress || d.UpdatedBy.Kind != drawings.ActorPlatform || d.ElementCount == 0 {
		t.Errorf("made again: %+v", d)
	}
	e.expect(204, "DELETE", "/drawings/"+d.ID.String(), nil)
	if got := decode[result](t, manager.expect(200, "PATCH", "/progress", map[string]any{"create": true})); got.Drawing == nil || got.Drawing.ID == d.ID {
		t.Errorf("made again by the Manager: %+v", got)
	}
	e.expectError(404, "not_found", "POST", "/projects/"+uuid.NewString()+"/progress-drawing", nil)
}
