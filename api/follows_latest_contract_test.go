package api_test

import (
	"encoding/json"
	"testing"

	"github.com/getkin/kin-openapi/openapi3"

	"loop-now/internal/server/apitypes"
	"loop-now/internal/server/contracttest"
)

// Model.followsLatest is there only for a name that moves on to its family's newest version by itself; what it stands
// for now is null when the CLI does not say.
func TestModelFollowsLatestContract(t *testing.T) {
	schema := contracttest.LoadFile(t, "openapi.yaml").Components.Schemas["Model"].Value
	visit := func(m any) error {
		b, err := json.Marshal(m)
		if err != nil {
			t.Fatal(err)
		}
		var v any
		if err := json.Unmarshal(b, &v); err != nil {
			t.Fatal(err)
		}
		return schema.VisitJSON(v, openapi3.EnableJSONSchema2020())
	}
	model := apitypes.Model{ID: "opus", Name: "Claude Opus (latest)", Input: []string{"text"}}
	concrete := model
	unknown := model
	unknown.FollowsLatest = &apitypes.ModelFollowsLatest{}
	known := model
	known.FollowsLatest = &apitypes.ModelFollowsLatest{Now: &apitypes.ModelVersion{ID: "claude-opus-5-6", Name: "Claude Opus 5.6"}}
	for name, m := range map[string]apitypes.Model{"concrete": concrete, "version not said": unknown, "version said": known} {
		if err := visit(m); err != nil {
			t.Errorf("%s: %v", name, err)
		}
	}
	if b, _ := json.Marshal(concrete); json.Valid(b) && containsKey(b, "followsLatest") {
		t.Errorf("a concrete model has no followsLatest: %s", b)
	}
	if b, _ := json.Marshal(unknown); !containsKey(b, "followsLatest") {
		t.Errorf("a name whose version is not known still says that it follows the latest: %s", b)
	}
	bad := map[string]any{"id": "opus", "name": "x", "reasoning": true, "contextWindow": 0, "maxTokens": 0, "input": []any{}, "followsLatest": map[string]any{}}
	if visit(bad) == nil {
		t.Error("followsLatest without now is accepted")
	}
}

func containsKey(object []byte, key string) bool {
	var m map[string]json.RawMessage
	_ = json.Unmarshal(object, &m)
	_, ok := m[key]
	return ok
}
