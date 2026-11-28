package tasks

import (
	"context"
	"encoding/json"
	"os"
	"path/filepath"
	"testing"

	"github.com/google/uuid"
	"loop-now/internal/server/auth"
	"loop-now/internal/server/store"
	"loop-now/internal/server/taskmodel"
)

// cleanupFixture is an ended (cancelled) task whose one instance records a session file under its own directory.
type cleanupFixture struct {
	s    *Service
	id   uuid.UUID
	inst store.TaskInstance
	dir  string // the instance's sessions directory
	file string // the recorded session file
}

func newCleanupFixture(t *testing.T) *cleanupFixture {
	t.Helper()
	s, id, _ := fixture(t, false)
	ctx := context.Background()
	instances, e := s.Store.TaskInstances(ctx, id)
	if e != nil {
		t.Fatal(e)
	}
	f := &cleanupFixture{s: s, id: id, inst: instances[0]}
	root := t.TempDir()
	s.Source = &Source{Store: s.Store, WorkRoot: root, MaxSessionBytes: 4096, FreezeNormal: func(context.Context, uuid.UUID) error { return nil }}
	f.dir = filepath.Join(root, "agents", f.inst.ID.String(), "sessions")
	if e = os.MkdirAll(f.dir, 0o700); e != nil {
		t.Fatal(e)
	}
	f.file = filepath.Join(f.dir, "session.jsonl")
	if e = s.Store.RecordTaskSession(ctx, f.inst.ID, f.file); e != nil {
		t.Fatal(e)
	}
	if _, e = s.Cancel(ctx, auth.Console(), id, taskmodel.CancelInput{ActionID: uuid.New()}); e != nil {
		t.Fatal(e)
	}
	return f
}
func (f *cleanupFixture) write(t *testing.T, data string) {
	t.Helper()
	if e := os.WriteFile(f.file, []byte(data), 0o600); e != nil {
		t.Fatal(e)
	}
}
func (f *cleanupFixture) archive(t *testing.T) (payload struct {
	State   string
	Session []byte
}) {
	t.Helper()
	var archived []byte
	if e := f.s.Store.Pool.QueryRow(context.Background(), `SELECT b.data FROM task_archives a JOIN blobs b ON b.sha256=a.blob_sha256 WHERE a.runtime_id=$1`, f.inst.ID).Scan(&archived); e != nil {
		t.Fatal(e)
	}
	if e := json.Unmarshal(archived, &payload); e != nil {
		t.Fatal(e)
	}
	return payload
}

// A session the runtime has already lost cannot come back: cleanup archives the instance with the session recorded as
// missing and reclaims its directory instead of failing (and keeping it) forever.
func TestCleanupArchivesAMissingSessionAndReclaims(t *testing.T) {
	f := newCleanupFixture(t)
	ctx := context.Background()
	if e := f.s.Store.MarkTaskSessionMissing(ctx, f.inst.ID); e != nil {
		t.Fatal(e)
	}
	if e := f.s.cleanup(ctx, f.id); e != nil {
		t.Fatal("a missing session blocked cleanup:", e)
	}
	if got := f.archive(t); got.State != "missing" || got.Session != nil {
		t.Fatalf("archive does not record the missing session: %+v", got)
	}
	if _, e := os.Stat(f.dir); !os.IsNotExist(e) {
		t.Fatal("cleanup kept the instance directory", e)
	}
	if r := current(t, f.s, f.id); r.View.Cleanup != "archived" {
		t.Fatal("cleanup not marked archived:", r.View.Cleanup)
	}
}

// A session marked missing whose file can still be read is archived with it.
func TestCleanupArchivesAMissingSessionThatStillReads(t *testing.T) {
	f := newCleanupFixture(t)
	ctx := context.Background()
	data := "{\"type\":\"session\",\"id\":\"fixture\"}\n"
	f.write(t, data)
	if e := f.s.Store.MarkTaskSessionMissing(ctx, f.inst.ID); e != nil {
		t.Fatal(e)
	}
	if e := f.s.cleanup(ctx, f.id); e != nil {
		t.Fatal(e)
	}
	if got := f.archive(t); got.State != "missing" || string(got.Session) != data {
		t.Fatalf("archive lost the readable session: %+v", got)
	}
}
