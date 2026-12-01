package apitypes

import (
	"encoding/json"
	"testing"

	"loop-now/internal/server/taskmodel"
)

func TestLarkParticipantsProjectionDoesNotEnterBaseTask(t *testing.T) {
	base := taskmodel.Detail{}
	entries := []taskmodel.LarkSwitchParticipant{}
	view := ConsoleTaskDetail{Detail: base, LarkSwitchParticipants: &entries}
	raw, e := json.Marshal(view)
	if e != nil {
		t.Fatal(e)
	}
	var fields map[string]json.RawMessage
	json.Unmarshal(raw, &fields)
	if string(fields["larkSwitchParticipants"]) != "[]" {
		t.Fatal("supported empty projection omitted or null")
	}
	raw, _ = json.Marshal(ConsoleTaskDetail{Detail: base})
	json.Unmarshal(raw, &fields)
	// Decode into a fresh map because json.Unmarshal retains absent map keys.
	fields = nil
	json.Unmarshal(raw, &fields)
	if _, ok := fields["larkSwitchParticipants"]; ok {
		t.Fatal("unsupported capability should be absent")
	}
	raw, _ = json.Marshal(base)
	fields = nil
	json.Unmarshal(raw, &fields)
	if _, ok := fields["larkSwitchParticipants"]; ok {
		t.Fatal("base task leaked management projection")
	}
}

// taskmodel.Detail has its own UnmarshalJSON; embedded, it would decode the whole console view and drop the
// participants.
func TestConsoleTaskDetailDecodesParticipants(t *testing.T) {
	agent := taskmodel.LarkSwitchParticipant{StepIDs: []string{"qa"}, Available: true}
	raw, e := json.Marshal(ConsoleTaskDetail{Detail: taskmodel.Detail{Task: taskmodel.Summary{Title: "decode"}}, LarkSwitchParticipants: &[]taskmodel.LarkSwitchParticipant{agent}})
	if e != nil {
		t.Fatal(e)
	}
	var got ConsoleTaskDetail
	if e = json.Unmarshal(raw, &got); e != nil {
		t.Fatal(e)
	}
	if got.Task.Title != "decode" || got.Task.CurrentNodes == nil {
		t.Fatalf("base task not decoded with its own rules: %+v", got.Task)
	}
	if got.LarkSwitchParticipants == nil || len(*got.LarkSwitchParticipants) != 1 || (*got.LarkSwitchParticipants)[0].StepIDs[0] != "qa" {
		t.Fatalf("participants dropped: %s", raw)
	}
	got = ConsoleTaskDetail{}
	if e = json.Unmarshal([]byte(`{"task":{"title":"none"}}`), &got); e != nil || got.LarkSwitchParticipants != nil {
		t.Fatal("absent participants must stay nil", e)
	}
}
