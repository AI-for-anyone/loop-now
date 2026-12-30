package acp

import (
	"encoding/json"
	"testing"
)

func TestElicitationGenericFields(t *testing.T) {
	var p formParams
	if err := json.Unmarshal([]byte(`{"requestedSchema":{"type":"object","properties":{
		"q10":{"type":"string","enum":["low","high"]},
		"q2":{"type":"array","items":{"enum":["a","b"]}},
		"q2_other":{"type":"string"},
		"z_other":{"type":"string"},
		"anything":{"type":"string","description":"Write a note"}
	}}}`), &p); err != nil {
		t.Fatal(err)
	}
	q := p.form().Questions
	if len(q) != 4 || q[0].ID != "q2" || !q[0].MultiSelect || !q[0].AllowOther || q[0].Options[1].ID != "b" ||
		q[1].ID != "q10" || q[1].AllowOther || q[1].Options[0].Label != "low" ||
		q[2].Question != "Write a note" || !q[2].AllowOther || len(q[2].Options) != 0 || q[3].ID != "z_other" {
		t.Fatalf("questions: %+v", q)
	}
}
