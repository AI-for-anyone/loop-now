package taskruntime

import (
	"testing"
)

// Tasks created from schema 11 on start their instances from a clean conversation; tasks created before keep forking
// the regular conversation, and schema 8 to 10 snapshots still read (migration 26 removed the models.json fragment
// schema 10 had).
func TestCleanStartSchema(t *testing.T) {
	scope, id, input := fixture(t)
	snap, err := Capture(scope, id, input)
	if err != nil {
		t.Fatal(err)
	}
	if !snap.StartsClean() || !snap.CopiesAgentFolder() {
		t.Fatal("a new capture starts clean and copies the Agent folder")
	}
	for _, old := range []int{frozenSourcesSchema, copiedAgentFolderSchema, 10} {
		env := snap.env
		env.SchemaVersion = old
		restored, err := Decode(encodeEnvelope(t, env))
		if err != nil {
			t.Fatalf("schema %d: %v", old, err)
		}
		if restored.StartsClean() {
			t.Fatalf("a schema %d task must keep forking", old)
		}
	}
}
