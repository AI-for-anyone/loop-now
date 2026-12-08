package e2e_test

import (
	"context"
	"encoding/json"
	"loop-now/internal/server/store"
	"net"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"
)

func TestPlatformProjectDirectoryWithApp(t *testing.T) {
	w := newWorld(t, true)
	s := w.start(nil)
	defer func() {
		s.stop()
		for _, addr := range []string{w.addr, w.extAddr} {
			c, err := net.DialTimeout("tcp", addr, 200*time.Millisecond)
			if err == nil {
				c.Close()
				t.Error("temporary listener remained open")
			}
		}
		if err := os.RemoveAll(w.cfg.WorkRoot); err != nil {
			t.Error(err)
		}
		if _, err := os.Stat(w.cfg.WorkRoot); !os.IsNotExist(err) {
			t.Error("workroot cleanup failed")
		}
		t.Log("temporary listeners/workroot cleanup verified")
	}()
	ctx := context.Background()
	_, _, externalToken := s.issueToken("", "directory-fixture", nil)
	ext := newLoopctl(t, map[string]string{"LOOPCTL_URL": s.ext, "LOOPCTL_TOKEN": externalToken, "LOOPCTL_CA_FILE": w.caFile})
	provider, model := piModel(t, ext)
	platform := ext.run("agent", "create", "--platform", "--name", "Directory collaborator", "--provider", provider, "--model", model).ok(t)
	platformID := platform["id"].(string)
	orgID := uuid.New()
	if _, err := s.a.Store.Pool.Exec(ctx, `INSERT INTO organizations(id,name) VALUES($1,'Other org')`, orgID); err != nil {
		t.Fatal(err)
	}
	project, err := s.a.Store.CreateProject(ctx, orgID, "Shared project")
	if err != nil {
		t.Fatal(err)
	}
	manager, err := s.a.Store.CreateAgent(ctx, store.ProjectScope(project.ID), "Project manager", provider, model, "private-project-prompt-sentinel")
	if err != nil {
		t.Fatal(err)
	}
	if _, err = s.a.Store.SetProjectManager(ctx, project.ID, manager.ID); err != nil {
		t.Fatal(err)
	}
	ext.stdin = `{"type":"cli","fields":{"token":"synthetic-project-directory"}}`
	ext.run("project", "cli-account", "create", project.ID.String(), "--cli", "gh", "--name", "Isolated synthetic account", "--from-file", "-").ok(t)
	ext.stdin = ""
	// A real fakePi process obtains its token through the production executor.
	s.console(201, "POST", "/inbox/messages", map[string]any{"to": platformID, "text": "Start the directory check"})
	s.waitIdle(platformID)
	platformEnv := w.agentEnv()
	plat := newLoopctl(t, platformEnv)
	if plat.run("whoami").ok(t)["address"] != "Directory collaborator" {
		t.Fatal("wrong process token")
	}
	directory := plat.run("project", "list")
	var data struct {
		Projects []store.PlatformProjectDirectoryItem `json:"projects"`
	}
	if err = json.Unmarshal(directory.Data, &data); err != nil {
		t.Fatal(err)
	}
	var target *store.PlatformDirectoryManager
	foundNull := false
	for _, p := range data.Projects {
		if p.Manager == nil {
			foundNull = true
		}
		if p.ID == project.ID {
			target = p.Manager
		}
	}
	if !foundNull || target == nil || target.ID != manager.ID || target.Address != "Other org/Shared project/Project manager" {
		t.Fatal("wrong cross-organization directory")
	}
	for _, bad := range []string{"private-project-prompt-sentinel", "synthetic-project-directory", "prompt", "credential"} {
		if strings.Contains(directory.Stdout, bad) {
			t.Fatal("directory exposed private content")
		}
	}
	sent := plat.run("inbox", "send", target.Address, "--text", "Synthetic cross-org collaboration").ok(t)
	s.waitIdle(manager.ID.String())
	managerEnv := w.agentEnv()
	mgr := newLoopctl(t, managerEnv)
	if mgr.run("whoami").ok(t)["address"] != target.Address {
		t.Fatal("Manager process token not bound to recipient")
	}
	mgr.run("project", "list").fails(t, "forbidden", 6)
	read := mgr.run("inbox", "read", sent["id"].(string)).ok(t)
	if read["text"] != "Synthetic cross-org collaboration" {
		t.Fatal("wrong Manager message")
	}
	reply := mgr.run("inbox", "reply", sent["id"].(string), "--text", "Synthetic confirmation").ok(t)
	s.waitIdle(platformID)
	if plat.run("inbox", "read", reply["id"].(string)).ok(t)["text"] != "Synthetic confirmation" {
		t.Fatal("bidirectional Inbox failed")
	}
	if _, err = s.a.Store.RenameProject(ctx, project.ID, "Renamed shared project"); err != nil {
		t.Fatal(err)
	}
	plat.run("inbox", "send", target.Address, "--text", "Old address must not be redirected").fails(t, "not_found", 7)
	var renamed struct {
		Projects []store.PlatformProjectDirectoryItem `json:"projects"`
	}
	r := plat.run("project", "list")
	r.ok(t)
	if err = json.Unmarshal(r.Data, &renamed); err != nil {
		t.Fatal(err)
	}
	matched := false
	for _, p := range renamed.Projects {
		if p.ID == project.ID {
			matched = p.Manager != nil && p.Manager.ID == manager.ID && p.Manager.Address == "Other org/Renamed shared project/Project manager"
		}
	}
	if !matched {
		t.Fatal("rename did not update current locator")
	}
	if got := plat.run("project", "get", project.ID.String()).ok(t); got["name"] != "Renamed shared project" {
		t.Fatalf("a platform Agent reads projects through the manage operations: %v", got)
	}
	// Production process shutdown invalidates its token, no forged Principal.
	if err = s.a.Executor.Release(ctx, uuid.MustParse(platformID)); err != nil {
		t.Fatal(err)
	}
	plat.run("project", "list").fails(t, "unauthenticated", 5)
	var conversations int
	if err = s.a.Store.Pool.QueryRow(ctx, `SELECT count(*) FROM inbox_messages`).Scan(&conversations); err != nil || conversations != 3 {
		t.Fatal("unexpected Inbox mutation count")
	}
	t.Log("real process tokens; cross-org directory/Inbox/read/reply, old-address rejection, revocation passed; synthetic TEST only")
}
