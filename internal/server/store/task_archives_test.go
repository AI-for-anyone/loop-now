package store_test

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"

	"loop-now/internal/server/db"
	"loop-now/internal/server/store"
	"loop-now/internal/server/taskmodel"
)

// sampleSession is JSON lines like a Claude Code session: repetitive, so it compresses well.
func sampleSession(lines int) []byte {
	var b bytes.Buffer
	for i := range lines {
		fmt.Fprintf(&b, `{"type":"assistant","uuid":"%s","message":{"role":"assistant","content":[{"type":"text","text":"Step %d: read the file and run the tests again."}]}}`+"\n", uuid.NewString(), i)
	}
	return b.Bytes()
}

// An archive reads back the same in either format; the session is kept byte for byte, and a missing session stays nil.
func TestTaskArchiveFormats(t *testing.T) {
	session := sampleSession(200)
	for _, a := range []store.TaskArchive{
		{RuntimeID: uuid.New(), State: "active", Session: session},
		{RuntimeID: uuid.New(), State: "missing"},
		{RuntimeID: uuid.New(), State: "active", Runtime: "codex", SessionRef: "thread-1"},
	} {
		gz, err := store.EncodeTaskArchive(a)
		if err != nil {
			t.Fatal(err)
		}
		old, err := json.Marshal(a)
		if err != nil {
			t.Fatal(err)
		}
		for name, data := range map[string][]byte{"gzip": gz, "json": old} {
			got, err := store.DecodeTaskArchive(data)
			if err != nil || got.RuntimeID != a.RuntimeID || got.State != a.State || got.Runtime != a.Runtime || got.SessionRef != a.SessionRef ||
				!bytes.Equal(got.Session, a.Session) || (a.Session == nil) != (got.Session == nil) {
				t.Fatalf("%s: %+v %v, want %+v", name, got, err, a)
			}
		}
		if a.Session != nil && len(gz)*4 > len(a.Session) {
			t.Fatalf("a %d-byte session took %d bytes compressed", len(a.Session), len(gz))
		}
	}
}

// Archives kept as JSON with the session in base64 are rewritten compressed, one at a time; what they hold is
// unchanged, the old blob goes unless something else refers to it, and an archive that cannot be read is left alone.
func TestCompactTaskArchives(t *testing.T) {
	s, p, m, _, r, _ := taskFixture(t)
	ctx := context.Background()
	var instances []store.TaskInstance
	var runtimes []uuid.UUID
	for i := range 4 {
		agent, err := s.CreateAgent(ctx, store.ProjectScope(p.ID), fmt.Sprintf("step %d", i), "example", "model", "")
		if err != nil {
			t.Fatal(err)
		}
		id := uuid.New()
		runtimes = append(runtimes, id)
		instances = append(instances, store.TaskInstance{ID: id, TaskID: r.View.Task.ID, AgentID: agent.ID, AgentName: agent.Name, Snapshot: []byte("fixture"), Sources: []store.TaskFrozenSource{}})
	}
	action := store.TaskAction{ActorKey: m.ID.String(), ID: uuid.New(), Operation: "createTask", Body: []byte(`{}`)}
	if _, err := s.CreateTask(ctx, p.ID, m.ID, action, func(*db.Tx) (taskmodel.Record, []store.TaskInstance, error) { return r, instances, nil }); err != nil {
		t.Fatal(err)
	}
	want := map[uuid.UUID]store.TaskArchive{}
	old := map[uuid.UUID]string{}
	for i, rt := range runtimes {
		a := store.TaskArchive{RuntimeID: rt, State: "active", Session: sampleSession(100 + i)}
		data, _ := json.Marshal(a)
		if i == 3 {
			data = []byte("not an archive")
		}
		sha, err := s.PutBlob(ctx, data)
		if err != nil {
			t.Fatal(err)
		}
		if _, err := s.Pool.Exec(ctx, `INSERT INTO task_archives(runtime_id,blob_sha256,archived_at) VALUES($1,$2,$3)`, rt, sha, time.Now().Add(time.Duration(i)*time.Second)); err != nil {
			t.Fatal(err)
		}
		want[rt], old[rt] = a, sha
	}
	// The first archive's blob is also an artifact of the task: it stays.
	if _, err := s.Pool.Exec(ctx, `INSERT INTO task_artifacts(id,task_id,node_run_id,name,content_type,blob_sha256,size) VALUES($1,$2,$3,'a.json','application/json',$4,1)`, uuid.New(), r.View.Task.ID, uuid.New(), old[runtimes[0]]); err != nil {
		t.Fatal(err)
	}
	done, saved, err := s.CompactTaskArchives(ctx, time.Millisecond)
	if err != nil || done != 3 || saved <= 0 {
		t.Fatalf("compacted %d (%d bytes) %v", done, saved, err)
	}
	for i, rt := range runtimes {
		var format int
		var sha string
		if err := s.Pool.QueryRow(ctx, `SELECT format,blob_sha256 FROM task_archives WHERE runtime_id=$1`, rt).Scan(&format, &sha); err != nil {
			t.Fatal(err)
		}
		var oldKept bool
		if err := s.Pool.QueryRow(ctx, `SELECT EXISTS(SELECT 1 FROM blobs WHERE sha256=$1)`, old[rt]).Scan(&oldKept); err != nil {
			t.Fatal(err)
		}
		if i == 3 {
			if format != 1 || sha != old[rt] || !oldKept {
				t.Fatalf("an unreadable archive was changed: %d %s %v", format, sha, oldKept)
			}
			continue
		}
		got, err := s.TaskArchiveOf(ctx, rt)
		if err != nil || format != 2 || !bytes.Equal(got.Session, want[rt].Session) || got.State != "active" {
			t.Fatalf("archive %d: format %d %v", i, format, err)
		}
		if oldKept != (i == 0) {
			t.Fatalf("archive %d: old blob kept %v", i, oldKept)
		}
	}
	if done, _, err := s.CompactTaskArchives(ctx, time.Millisecond); err != nil || done != 0 {
		t.Fatalf("a second pass compacted %d %v", done, err)
	}
	if err := s.SaveTaskArchive(ctx, store.TaskArchive{RuntimeID: runtimes[1], State: "missing"}); err != nil {
		t.Fatal(err)
	}
	if got, err := s.TaskArchiveOf(ctx, runtimes[1]); err != nil || !strings.HasPrefix(string(got.Session), `{"type"`) {
		t.Fatalf("an instance keeps its first archive: %+v %v", got.State, err)
	}
}
