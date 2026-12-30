package store_test

import (
	"bytes"
	"context"
	"encoding/json"
	"slices"
	"testing"
	"time"

	"github.com/google/uuid"

	"loop-now/internal/server/content"
	"loop-now/internal/server/db"
	"loop-now/internal/server/store"
	"loop-now/internal/server/taskmodel"
)

// Every column that refers to a blob is looked at before one is deleted; a column that is forgotten loses its blobs, or
// makes the deletion fail.
func TestBlobUsersAreComplete(t *testing.T) {
	s, _, _, _, _, _ := taskFixture(t)
	rows, err := s.Pool.Query(context.Background(), `SELECT m.name, f."from" FROM sqlite_schema m, pragma_foreign_key_list(m.name) f WHERE m.type = 'table' AND f."table" = 'blobs'`)
	if err != nil {
		t.Fatal(err)
	}
	refer, err := db.CollectRows(rows, func(row db.CollectableRow) (u [2]string, err error) { return u, row.Scan(&u[0], &u[1]) })
	if err != nil || len(refer) == 0 {
		t.Fatal(refer, err)
	}
	for _, u := range refer {
		if !slices.Contains(store.BlobUsers, u) {
			t.Errorf("%s.%s refers to blobs and is not in blobUsers", u[0], u[1])
		}
	}
}

// An Agent has one chosen avatar at a time, a monster or a picture, and choosing one leaves the Agent as it was. The
// picture before it goes, unless something else has the same content.
func TestAgentAvatars(t *testing.T) {
	s, p, manager, agent, r, _ := taskFixture(t)
	ctx := context.Background()
	must := func(a store.AgentAvatar, err error) store.AgentAvatar {
		t.Helper()
		if err != nil {
			t.Fatal(err)
		}
		return a
	}
	avatars := func(want ...store.AgentAvatar) {
		t.Helper()
		slices.SortFunc(want, func(a, b store.AgentAvatar) int { return bytes.Compare(a.AgentID[:], b.AgentID[:]) })
		if got, err := s.AgentAvatars(ctx); err != nil || !slices.Equal(got, want) {
			t.Fatalf("avatars %+v %v, want %+v", got, err, want)
		}
	}
	kept := func(want bool, picture string) {
		t.Helper()
		if _, err := s.ReadBlob(ctx, content.SHA256Hex([]byte(picture))); (err == nil) != want || err != nil && !store.IsNotFound(err) {
			t.Fatalf("%q kept: %v, want %v", picture, err, want)
		}
	}
	picture := func(id uuid.UUID, data string) store.AgentAvatar {
		t.Helper()
		a := must(s.SetAgentPicture(ctx, id, "image/png", []byte(data)))
		if want := (store.AgentAvatar{AgentID: id, BlobSHA: content.SHA256Hex([]byte(data)), Mime: "image/png"}); a != want {
			t.Fatalf("%+v, want %+v", a, want)
		}
		if got, bytes, err := s.AgentAvatarPicture(ctx, id); err != nil || got != a || string(bytes) != data {
			t.Fatalf("%+v %q %v, want %q", got, bytes, err, data)
		}
		return a
	}

	before, err := s.GetAgent(ctx, agent.ID)
	if err != nil {
		t.Fatal(err)
	}
	avatars()
	cat := must(s.SetAgentFace(ctx, agent.ID, "cat", "sky"))
	avatars(store.AgentAvatar{AgentID: agent.ID, Kind: "cat", Color: "sky"})
	if _, _, err := s.AgentAvatarPicture(ctx, agent.ID); !store.IsNotFound(err) {
		t.Fatalf("a monster is no picture: %v", err)
	}
	whale := picture(agent.ID, "whale")
	avatars(whale)
	picture(agent.ID, "whale") // The same again.
	kept(true, "whale")
	picture(agent.ID, "fox")
	kept(false, "whale")

	// Another Agent with the same picture.
	managers := picture(manager.ID, "fox")
	must(s.SetAgentFace(ctx, agent.ID, cat.Kind, cat.Color))
	kept(true, "fox")
	avatars(cat, managers)
	must(s.SetAgentFace(ctx, manager.ID, "", ""))
	kept(false, "fox")
	avatars(cat)
	must(s.SetAgentFace(ctx, manager.ID, "", "")) // It has its own already.

	after, err := s.GetAgent(ctx, agent.ID)
	if a, _ := json.Marshal(before); err != nil {
		t.Fatal(err)
	} else if b, _ := json.Marshal(after); !bytes.Equal(a, b) {
		t.Errorf("the Agent changed with its avatar:\n%s\n%s", a, b)
	}

	// The cleaning at the start deletes the blob of an old archive; an avatar with the same content keeps it.
	action := store.TaskAction{ActorKey: manager.ID.String(), ID: uuid.New(), Operation: "createTask", Body: []byte(`{}`)}
	runtime := uuid.New()
	if _, err := s.CreateTask(ctx, p.ID, manager.ID, action, func(*db.Tx) (taskmodel.Record, []store.TaskInstance, error) {
		return r, []store.TaskInstance{{ID: runtime, TaskID: r.View.Task.ID, AgentID: agent.ID, AgentName: agent.Name, Snapshot: []byte("fixture"), Sources: []store.TaskFrozenSource{}}}, nil
	}); err != nil {
		t.Fatal(err)
	}
	archive, _ := json.Marshal(store.TaskArchive{RuntimeID: runtime, State: "active", Session: sampleSession(100)})
	sha, err := s.PutBlob(ctx, archive)
	if err != nil {
		t.Fatal(err)
	}
	mustExec(t, s, `INSERT INTO task_archives(runtime_id,blob_sha256) VALUES($1,$2)`, runtime, sha)
	same := picture(agent.ID, string(archive))
	if done, _, err := s.CompactTaskArchives(ctx, time.Millisecond); err != nil || done != 1 {
		t.Fatalf("compacted %d %v", done, err)
	}
	avatars(same)
	kept(true, string(archive))

	// A deleted Agent keeps its avatar for its old messages, and gets no other.
	picture(agent.ID, "whale")
	mustExec(t, s, `UPDATE agents SET deleted_at = 1 WHERE id = $1`, agent.ID)
	avatars(whale)
	if _, _, err := s.AgentAvatarPicture(ctx, agent.ID); err != nil {
		t.Fatal(err)
	}
	if _, err := s.SetAgentFace(ctx, agent.ID, "", ""); !store.IsNotFound(err) {
		t.Fatalf("a deleted Agent got another avatar: %v", err)
	}
	if _, err := s.SetAgentPicture(ctx, uuid.New(), "image/png", []byte("nobody")); !store.IsNotFound(err) {
		t.Fatalf("an unknown Agent got an avatar: %v", err)
	}
	kept(false, "nobody")
}
