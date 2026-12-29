package drawingactions_test

import (
	"slices"
	"testing"

	"loop-now/internal/drawingtools"
	"loop-now/internal/server/contracttest"
)

// The contracts name the tools that the list has, in its order: the console's words for a tool call go by these names.
func TestTheContractNamesTheTools(t *testing.T) {
	var want []any
	for _, tool := range drawingtools.List() {
		want = append(want, tool.Name)
	}
	for _, file := range []string{"openapi.yaml", "agent-openapi.yaml"} {
		if got := contracttest.LoadFile(t, file).Components.Schemas["DrawingTool"].Value.Enum; !slices.Equal(got, want) {
			t.Errorf("%s: DrawingTool is %v, want %v", file, got, want)
		}
	}
}
