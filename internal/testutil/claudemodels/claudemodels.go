// Package claudemodels gives tests the model list Claude Code 2.1.356 answered on 2026-12-29 (the models of its answer
// to the control request initialize, for a subscription login), as it came.
package claudemodels

import (
	_ "embed"
	"encoding/json"
	"testing"
)

//go:embed models-2.1.356.json
var recorded []byte

// Row is one model as Claude Code lists it, with every field it gave.
type Row map[string]any

// Recorded returns the list; the caller may change it.
func Recorded(t testing.TB) []Row {
	t.Helper()
	var rows []Row
	if err := json.Unmarshal(recorded, &rows); err != nil {
		t.Fatal(err)
	}
	return rows
}

// Text is a text field of the row, empty when it has none.
func (r Row) Text(field string) string { s, _ := r[field].(string); return s }

// Efforts are the row's supportedEffortLevels.
func (r Row) Efforts() []string {
	var out []string
	levels, _ := r["supportedEffortLevels"].([]any)
	for _, l := range levels {
		out = append(out, l.(string))
	}
	return out
}
