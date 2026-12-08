package httpapi_test

import (
	"bytes"
	"context"
	"encoding/json"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/google/uuid"

	"loop-now/internal/server/apitypes"
	"loop-now/internal/server/auth"
	"loop-now/internal/server/browser"
	"loop-now/internal/server/contracttest"
	"loop-now/internal/server/executor"
	"loop-now/internal/server/httpapi"
	"loop-now/internal/server/permissions"
	"loop-now/internal/server/store"
)

// fakeInstances are the live processes the manage operations ask in: each caller replies in one run.
type fakeInstances struct {
	mu sync.Mutex
	m  map[uuid.UUID]browser.Caller
}

func (f *fakeInstances) BrowserCaller(id uuid.UUID) (browser.Caller, bool) {
	f.mu.Lock()
	defer f.mu.Unlock()
	c, ok := f.m[id]
	return c, ok
}

type manageEnv struct {
	*env
	inst   *fakeInstances
	agentC *http.Client
}

// managing is an Agent calling the Agent API: its token, and the reply it is in (when live).
type managing struct {
	id    uuid.UUID
	token string
	run   uuid.UUID
}

func newManageEnv(t *testing.T) *manageEnv {
	t.Helper()
	e := newEnv(t)
	e.api.Permissions = &permissions.Service{Store: e.st, Inbox: e.api.Inbox, Poll: 20 * time.Millisecond}
	inst := &fakeInstances{m: map[uuid.UUID]browser.Caller{}}
	e.api.Instances = inst
	return &manageEnv{env: e, inst: inst, agentC: contracttest.NewAgent(t, e.srv.URL).Client()}
}

// caller makes an Agent in scope replying in mode (not live: no reply in progress).
func (m *manageEnv) caller(scope store.Scope, name, mode string, live bool) managing {
	m.t.Helper()
	ctx := context.Background()
	a, err := m.st.CreateAgent(ctx, scope, name, "anthropic", "claude-x", "")
	if err != nil {
		m.t.Fatal(err)
	}
	tok, err := auth.NewToken(auth.AgentPrefix)
	if err != nil {
		m.t.Fatal(err)
	}
	if err := m.st.InsertAgentToken(ctx, tok.ID, a.ID, uuid.New(), tok.Hash); err != nil {
		m.t.Fatal(err)
	}
	c := managing{id: a.ID, token: tok.Plain}
	if live {
		_, run, err := m.st.InsertMessageAndRun(ctx, store.NewRun{AgentID: a.ID, RunID: uuid.Must(uuid.NewV7()), Text: "work", Start: true, InstanceID: uuid.Must(uuid.NewV7())})
		if err != nil {
			m.t.Fatal(err)
		}
		c.run = run.ID
		m.inst.mu.Lock()
		m.inst.m[a.ID] = browser.Caller{Mode: mode, Runtime: "claude-code", RunID: run.ID, Done: make(chan struct{})}
		m.inst.mu.Unlock()
	}
	return c
}

// call sends an Agent API request (validated against the Agent contract) as c.
func (m *manageEnv) call(c managing, method, path string, body any) (int, []byte) {
	m.t.Helper()
	var r io.Reader
	if body != nil {
		j, _ := json.Marshal(body)
		r = bytes.NewReader(j)
	}
	req, _ := http.NewRequest(method, m.srv.URL+"/agent/v1"+path, r)
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	req.Header.Set("Authorization", "Bearer "+c.token)
	resp, err := m.agentC.Do(req)
	if err != nil {
		m.t.Fatal(err)
	}
	defer resp.Body.Close()
	out, _ := io.ReadAll(resp.Body)
	return resp.StatusCode, out
}

func (m *manageEnv) want(status int, c managing, method, path string, body any) []byte {
	m.t.Helper()
	got, out := m.call(c, method, path, body)
	if got != status {
		m.t.Fatalf("%s %s: want %d, got %d: %s", method, path, status, got, out)
	}
	return out
}

// answer answers the next request c asks with decision (approve, reject) and reason, in the background; the request
// comes back on the channel.
func (m *manageEnv) answer(c managing, decision, reason string) chan apitypes.PermissionRequest {
	return m.answerAfter(c, decision, reason, nil)
}

// answerAfter is answer, with first run while the card is up (something changing as the person reads it).
func (m *manageEnv) answerAfter(c managing, decision, reason string, first func()) chan apitypes.PermissionRequest {
	out := make(chan apitypes.PermissionRequest, 1)
	go func() {
		for deadline := time.Now().Add(10 * time.Second); time.Now().Before(deadline); time.Sleep(10 * time.Millisecond) {
			_, b, _ := m.do("GET", "/agents/"+c.id.String()+"/permission-requests?state=pending", nil)
			var list apitypes.PermissionRequestList
			if json.Unmarshal(b, &list) != nil || len(list.Requests) == 0 {
				continue
			}
			if first != nil {
				first()
			}
			body := map[string]any{"decision": decision}
			if reason != "" {
				body["reason"] = reason
			}
			_, b, _ = m.do("POST", "/permission-requests/"+list.Requests[0].ID.String()+"/answer", body)
			var r apitypes.PermissionRequest
			_ = json.Unmarshal(b, &r)
			out <- r
			return
		}
		close(out)
	}()
	return out
}

func got(t *testing.T, ch chan apitypes.PermissionRequest) apitypes.PermissionRequest {
	t.Helper()
	select {
	case r, ok := <-ch:
		if !ok {
			t.Fatal("no request was asked")
		}
		return r
	case <-time.After(15 * time.Second):
		t.Fatal("no answer")
	}
	return apitypes.PermissionRequest{}
}

// requests are the requests of c's run, oldest first.
func (m *manageEnv) requests(c managing) []store.PermissionRequest {
	m.t.Helper()
	rs, err := m.st.RunPermissionRequests(context.Background(), c.run)
	if err != nil {
		m.t.Fatal(err)
	}
	return rs
}

func errCode(t *testing.T, b []byte) string {
	t.Helper()
	var e struct {
		Error struct {
			Code    string `json:"code"`
			Message string `json:"message"`
		} `json:"error"`
	}
	_ = json.Unmarshal(b, &e)
	return e.Error.Code
}

func claude(name string) map[string]any {
	return map[string]any{"name": name, "model": map[string]any{"provider": "anthropic", "modelId": "claude-x"}}
}

// A platform Agent creates a project with its folder and an Agent that becomes the project's Manager, each after one
// approval; the requests stay in the reply's record with what changed and how they were answered.
func TestManagePlatformCreatesProjectAndManager(t *testing.T) {
	m := newManageEnv(t)
	guide := m.caller(store.PlatformScope(), "Guide", executor.ModeSupervised, true)
	folder := filepath.Join(t.TempDir(), "Loop Now", "hello-world")

	answered := m.answer(guide, "approve", "")
	p := decode[apitypes.Project](t, m.want(201, guide, "POST", "/projects", map[string]any{"name": "hello-world", "folder": folder}))
	r := got(t, answered)
	if r.Kind != "manage" || r.Manage == nil || r.Manage.Action != "create_project" || !r.Manage.CreatesFolder || r.Manage.Asker.Name != "Guide" {
		t.Fatalf("request: %+v", r)
	}
	if fi, err := os.Stat(folder); err != nil || !fi.IsDir() {
		t.Fatalf("folder not created: %v", err)
	}
	dirs := decode[struct {
		Directories []struct{ Path, Status string } `json:"directories"`
	}](t, m.expect(200, "GET", "/projects/"+p.ID.String()+"/local-directories", nil))
	if len(dirs.Directories) != 1 || dirs.Directories[0].Path != folder || dirs.Directories[0].Status != "ok" {
		t.Fatalf("local directories: %+v", dirs)
	}

	answered = m.answer(guide, "approve", "")
	body := claude("lead")
	body["manager"], body["prompt"] = true, "You plan the work."
	lead := decode[apitypes.ManagedAgent](t, m.want(201, guide, "POST", "/projects/hello-world/agents", body))
	r = got(t, answered)
	if !lead.IsManager || lead.PermissionMode != executor.ModeSupervised || lead.ProjectName == nil || *lead.ProjectName != "hello-world" {
		t.Fatalf("lead: %+v", lead)
	}
	fields := map[string]string{}
	for _, ch := range r.Manage.Changes {
		if ch.To != nil {
			fields[ch.Field] = *ch.To
		}
	}
	if fields["manager"] != "lead" || fields["permissionMode"] != "supervised" || fields["model"] != "anthropic/claude-x" || fields["prompt"] != "You plan the work." {
		t.Fatalf("changes: %+v", r.Manage.Changes)
	}
	rs := m.requests(guide)
	if len(rs) != 2 || rs[0].State != "approved" || rs[0].AnsweredVia == nil || *rs[0].AnsweredVia != executor.AnsweredThisComputer ||
		rs[0].Manage.Target.ID == nil || *rs[0].Manage.Target.ID != p.ID || rs[1].Manage.Target.ID == nil || *rs[1].Manage.Target.ID != lead.ID {
		t.Fatalf("record: %+v", rs)
	}
	// The run record keeps them as timeline entries with what changed.
	rec := string(m.expect(200, "GET", "/agents/"+guide.id.String()+"/runs/"+guide.run.String()+"/timeline", nil))
	if !strings.Contains(rec, `"kind":"manage"`) || !strings.Contains(rec, `"answeredVia":"this_computer"`) || !strings.Contains(rec, `"action":"create_agent"`) {
		t.Fatalf("run record: %s", rec)
	}
	// The reply itself carries its answered manage requests, which the console keeps as one line each.
	msgs := string(m.expect(200, "GET", "/agents/"+guide.id.String()+"/messages", nil))
	if !strings.Contains(msgs, `"manageRequests":[`) || strings.Count(msgs, `"action":"create_`) != 2 {
		t.Fatalf("messages: %s", msgs)
	}
}

// Who may do what: a platform Agent everything; a project's Manager the Agents of its own project; nobody else.
func TestManageAccessMatrix(t *testing.T) {
	m := newManageEnv(t)
	ctx := context.Background()
	other, err := m.st.CreateProject(ctx, m.dc.Organization.ID, "other")
	if err != nil {
		t.Fatal(err)
	}
	own := m.dc.Project
	platform := m.caller(store.PlatformScope(), "Guide", executor.ModeFull, true)
	manager := m.caller(store.ProjectScope(own.ID), "lead", executor.ModeFull, true)
	if _, err := m.st.SetProjectManager(ctx, own.ID, manager.id); err != nil {
		t.Fatal(err)
	}
	plain := m.caller(store.ProjectScope(own.ID), "helper", executor.ModeFull, true)
	otherManager := m.caller(store.ProjectScope(other.ID), "boss", executor.ModeFull, true)
	if _, err := m.st.SetProjectManager(ctx, other.ID, otherManager.id); err != nil {
		t.Fatal(err)
	}
	ownAgents, otherAgents := "/projects/"+own.ID.String()+"/agents", "/projects/"+other.ID.String()+"/agents"

	// Reads.
	m.want(200, platform, "GET", ownAgents, nil)
	m.want(200, platform, "GET", "/platform/agents", nil)
	m.want(200, manager, "GET", ownAgents, nil)
	m.want(200, manager, "GET", "/projects/"+own.ID.String(), nil)
	m.want(403, manager, "GET", otherAgents, nil)
	m.want(403, manager, "GET", "/platform/agents", nil)
	m.want(403, plain, "GET", ownAgents, nil)

	// Creating Agents (full mode: no card, recorded approved via full_mode).
	a := decode[apitypes.ManagedAgent](t, m.want(201, platform, "POST", otherAgents, claude("by-platform")))
	b := decode[apitypes.ManagedAgent](t, m.want(201, manager, "POST", ownAgents, claude("by-manager")))
	m.want(403, manager, "POST", otherAgents, claude("x"))
	m.want(403, manager, "POST", "/platform/agents", claude("x"))
	m.want(403, plain, "POST", ownAgents, claude("x"))
	withManager := claude("y")
	withManager["manager"] = true
	m.want(403, manager, "POST", ownAgents, withManager)
	if rs := m.requests(manager); len(rs) != 1 || rs[0].State != "approved" || *rs[0].AnsweredVia != executor.AnsweredFullMode {
		t.Fatalf("full mode record: %+v", rs)
	}

	// Changing and finding Agents.
	m.want(200, manager, "PATCH", "/agents/"+b.ID.String(), map[string]any{"name": "renamed"})
	m.want(403, manager, "PATCH", "/agents/"+a.ID.String(), map[string]any{"name": "renamed"})
	m.want(403, plain, "PATCH", "/agents/"+b.ID.String(), map[string]any{"name": "again"})
	m.want(403, manager, "GET", "/agents/"+a.ID.String(), nil)
	if found := decode[apitypes.ManagedAgentList](t, m.want(200, manager, "GET", "/agents?address=renamed", nil)); len(found.Agents) != 1 || found.Agents[0].ID != b.ID {
		t.Fatalf("find: %+v", found)
	}
	if found := decode[apitypes.ManagedAgentList](t, m.want(200, manager, "GET", "/agents?address=other/by-platform", nil)); len(found.Agents) != 0 {
		t.Fatalf("a Manager finds only its own project's Agents: %+v", found)
	}

	// Projects and Managers are the platform's.
	for _, c := range []managing{manager, plain} {
		m.want(403, c, "POST", "/projects", map[string]any{"name": "mine"})
		m.want(403, c, "PATCH", "/projects/"+own.ID.String(), map[string]any{"name": "mine"})
		m.want(403, c, "PUT", "/projects/"+own.ID.String()+"/manager", map[string]any{"agentId": b.ID})
		m.want(403, c, "DELETE", "/projects/"+own.ID.String()+"/manager", nil)
	}
	m.want(200, platform, "PATCH", "/projects/other", map[string]any{"name": "other-2"})
	m.want(200, platform, "PUT", "/projects/other-2/manager", map[string]any{"agentId": a.ID})
	if p := decode[apitypes.Project](t, m.expect(200, "GET", "/projects/"+other.ID.String(), nil)); p.ManagerAgentID == nil || *p.ManagerAgentID != a.ID {
		t.Fatalf("manager: %+v", p)
	}

	// Never oneself; a Manager never removes itself.
	m.want(403, manager, "DELETE", "/agents/"+manager.id.String(), nil)
}

// Deleting is always asked about, even in full mode; a busy Agent is refused before anyone is asked.
func TestManageDeleteAlwaysAsks(t *testing.T) {
	m := newManageEnv(t)
	guide := m.caller(store.PlatformScope(), "Guide", executor.ModeFull, true)
	old := decode[apitypes.ManagedAgent](t, m.want(201, guide, "POST", "/platform/agents", claude("old")))
	busy := m.caller(store.PlatformScope(), "busy", executor.ModeFull, true) // a reply in progress
	if code := errCode(t, m.want(409, guide, "DELETE", "/agents/"+busy.id.String(), nil)); code != "agent_not_idle" {
		t.Fatalf("busy: %s", code)
	}
	answered := m.answer(guide, "approve", "")
	m.want(204, guide, "DELETE", "/agents/"+old.ID.String(), nil)
	if r := got(t, answered); r.Manage == nil || r.Manage.Action != "delete_agent" || r.AnsweredVia == nil || *r.AnsweredVia != "this_computer" {
		t.Fatalf("delete request: %+v", r)
	}
	if rs := m.requests(guide); len(rs) != 2 || *rs[0].AnsweredVia != executor.AnsweredFullMode || rs[1].Manage.Action != "delete_agent" {
		t.Fatalf("record: %+v", rs)
	}
}

// An Agent never gives a looser permission mode than its own, nor sets what is the person's to give.
func TestManageLimits(t *testing.T) {
	m := newManageEnv(t)
	ctx := context.Background()
	guide := m.caller(store.PlatformScope(), "Guide", executor.ModeAcceptEdits, true)
	full, err := m.st.CreateAgent(ctx, store.PlatformScope(), "free", "anthropic", "claude-x", "")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := m.st.UpdateAgent(ctx, full.ID, store.AgentPatch{PermissionMode: str("full")}); err != nil {
		t.Fatal(err)
	}
	loose := claude("loose")
	loose["permissionMode"] = "full"
	m.want(403, guide, "POST", "/platform/agents", loose)
	m.want(403, guide, "PATCH", "/agents/"+full.ID.String(), map[string]any{"name": "tamed"})
	for _, field := range []string{"useLocalConfig", "chromeAccess"} {
		body := claude("x-" + field)
		body[field] = false
		m.want(403, guide, "POST", "/platform/agents", body)
	}
	if len(m.requests(guide)) != 0 {
		t.Fatal("nothing should have been asked")
	}
	// Without a mode the new Agent gets the default (full here), cut down to the managing's.
	answered := m.answer(guide, "approve", "")
	a := decode[apitypes.ManagedAgent](t, m.want(201, guide, "POST", "/platform/agents", claude("careful")))
	got(t, answered)
	if a.PermissionMode != executor.ModeAcceptEdits {
		t.Fatalf("mode: %s", a.PermissionMode)
	}
	answered = m.answer(guide, "approve", "")
	m.want(403, guide, "PATCH", "/agents/"+a.ID.String(), map[string]any{"permissionMode": "auto"})
	a = decode[apitypes.ManagedAgent](t, m.want(200, guide, "PATCH", "/agents/"+a.ID.String(), map[string]any{"permissionMode": "supervised"}))
	got(t, answered)
	if a.PermissionMode != executor.ModeSupervised {
		t.Fatalf("mode after a stricter change: %s", a.PermissionMode)
	}
}

func str(s string) *string { return &s }

// A rejection changes nothing and tells the Agent why; no answer in time is approval_timeout and cancels the request;
// outside a reply nothing can be asked.
func TestManageRejectedAndTimedOut(t *testing.T) {
	m := newManageEnv(t)
	guide := m.caller(store.PlatformScope(), "Guide", executor.ModeSupervised, true)
	answered := m.answer(guide, "reject", "Not now")
	b := m.want(403, guide, "POST", "/projects", map[string]any{"name": "nope"})
	got(t, answered)
	if errCode(t, b) != "approval_denied" || !strings.Contains(string(b), "Not now") {
		t.Fatalf("rejected: %s", b)
	}
	if list := decode[apitypes.ProjectList](t, m.expect(200, "GET", "/projects", nil)); len(list.Projects) != 1 {
		t.Fatalf("a project was made: %+v", list)
	}

	old := httpapi.SetManageWait(300 * time.Millisecond)
	defer httpapi.SetManageWait(old)
	b = m.want(409, guide, "POST", "/projects", map[string]any{"name": "later"})
	if errCode(t, b) != "approval_timeout" {
		t.Fatalf("timeout: %s", b)
	}
	rs := m.requests(guide)
	if last := rs[len(rs)-1]; last.State != "cancelled" || last.Reason == nil || *last.Reason != "timed_out" {
		t.Fatalf("timed out request: %+v", last)
	}

	idle := m.caller(store.PlatformScope(), "idle", executor.ModeSupervised, false)
	m.want(403, idle, "POST", "/projects", map[string]any{"name": "idle"})
}

// The console's own creates gain a folder (bound and created) and a Manager.
func TestConsoleCreateWithFolderAndManager(t *testing.T) {
	m := newManageEnv(t)
	folder := filepath.Join(t.TempDir(), "new")
	p := decode[apitypes.Project](t, m.expect(201, "POST", "/projects", map[string]any{"name": "made", "folder": folder}))
	if _, err := os.Stat(folder); err != nil {
		t.Fatal(err)
	}
	body := claude("boss")
	body["manager"] = true
	a := decode[apitypes.Agent](t, m.expect(201, "POST", "/projects/"+p.ID.String()+"/agents", body))
	if !a.IsManager {
		t.Fatalf("manager: %+v", a)
	}
	m.expect(422, "POST", "/platform/agents", body)
	m.expect(422, "POST", "/projects", map[string]any{"name": "relative", "folder": "relative/path"})
}

// Files of a project's local directories open sandboxed; anything outside them, or with .., is not found.
func TestProjectLocalDirectoryRawFile(t *testing.T) {
	m := newManageEnv(t)
	dir := t.TempDir()
	if err := os.WriteFile(filepath.Join(dir, "index.html"), []byte("<h1>Hello, Alex</h1>"), 0o644); err != nil {
		t.Fatal(err)
	}
	outside := t.TempDir()
	if err := os.WriteFile(filepath.Join(outside, "secret.txt"), []byte("no"), 0o644); err != nil {
		t.Fatal(err)
	}
	p := decode[apitypes.Project](t, m.expect(201, "POST", "/projects", map[string]any{"name": "site", "folder": dir}))
	raw := func(abs string) (int, http.Header, string) {
		req, _ := http.NewRequest("GET", m.srv.URL+"/api/v1/projects/"+p.ID.String()+"/local-directories/raw"+abs, nil)
		resp, err := http.DefaultClient.Do(req)
		if err != nil {
			t.Fatal(err)
		}
		defer resp.Body.Close()
		b, _ := io.ReadAll(resp.Body)
		return resp.StatusCode, resp.Header, string(b)
	}
	status, h, body := raw(filepath.Join(dir, "index.html"))
	if status != 200 || body != "<h1>Hello, Alex</h1>" || h.Get("Content-Security-Policy") != httpapi.RawFileSandbox || !strings.HasPrefix(h.Get("Content-Type"), "text/html") {
		t.Fatalf("page: %d %v %q", status, h, body)
	}
	for _, bad := range []string{filepath.Join(outside, "secret.txt"), dir + "/../" + filepath.Base(outside) + "/secret.txt"} {
		if status, h, _ := raw(bad); status != 404 || h.Get("Content-Security-Policy") != httpapi.RawFileSandbox {
			t.Errorf("%s: %d %v", bad, status, h)
		}
	}
}

// A call that ends while it waits (the CLI killed loopctl) cancels its request as call_ended; nothing is made.
func TestManageCallEndedCancels(t *testing.T) {
	m := newManageEnv(t)
	guide := m.caller(store.PlatformScope(), "Guide", executor.ModeSupervised, true)
	j, _ := json.Marshal(map[string]any{"name": "gone"})
	req, _ := http.NewRequest("POST", m.srv.URL+"/agent/v1/projects", bytes.NewReader(j))
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Authorization", "Bearer "+guide.token)
	ctx, cancel := context.WithTimeout(context.Background(), 500*time.Millisecond)
	defer cancel()
	if _, err := http.DefaultClient.Do(req.WithContext(ctx)); err == nil {
		t.Fatal("the call should have been cut")
	}
	for deadline := time.Now().Add(5 * time.Second); time.Now().Before(deadline); time.Sleep(20 * time.Millisecond) {
		if rs := m.requests(guide); len(rs) == 1 && rs[0].State == "cancelled" {
			if rs[0].Reason == nil || *rs[0].Reason != "call_ended" {
				t.Fatalf("reason: %v", rs[0].Reason)
			}
			return
		}
	}
	t.Fatalf("not cancelled: %+v", m.requests(guide))
}

// An approval applies only to what its card showed: once approved, the call is checked again as things are then, and
// when the target or the caller's role changed while the person was asked, nothing changes.
func TestManageChecksAgainOnceApproved(t *testing.T) {
	m := newManageEnv(t)
	ctx := context.Background()
	own := m.dc.Project
	lead := m.caller(store.ProjectScope(own.ID), "lead", executor.ModeSupervised, true)
	if _, err := m.st.SetProjectManager(ctx, own.ID, lead.id); err != nil {
		t.Fatal(err)
	}
	helper, err := m.st.CreateAgent(ctx, store.ProjectScope(own.ID), "helper", "anthropic", "claude-x", "")
	if err == nil {
		helper, err = m.st.UpdateAgent(ctx, helper.ID, store.AgentPatch{PermissionMode: str(executor.ModeSupervised)})
	}
	if err != nil {
		t.Fatal(err)
	}

	// The person renames the Agent while the card says helper -> renamed: the approval no longer fits.
	answered := m.answerAfter(lead, "approve", "", func() {
		if _, err := m.st.UpdateAgent(ctx, helper.ID, store.AgentPatch{Name: str("other")}); err != nil {
			t.Error(err)
		}
	})
	b := m.want(412, lead, "PATCH", "/agents/"+helper.ID.String(), map[string]any{"name": "renamed"})
	got(t, answered)
	if errCode(t, b) != "precondition_failed" {
		t.Fatalf("changed target: %s", b)
	}
	if a, err := m.st.GetAgent(ctx, helper.ID); err != nil || a.Name != "other" {
		t.Fatalf("the approval was applied to the changed Agent: %+v %v", a, err)
	}

	// The caller stops being the project's Manager while it waits: it may not do this any more.
	answered = m.answerAfter(lead, "approve", "", func() {
		if _, err := m.st.ClearProjectManager(ctx, own.ID); err != nil {
			t.Error(err)
		}
	})
	b = m.want(403, lead, "PATCH", "/agents/"+helper.ID.String(), map[string]any{"name": "mine"})
	got(t, answered)
	if errCode(t, b) != "forbidden" {
		t.Fatalf("no longer the Manager: %s", b)
	}
	if a, err := m.st.GetAgent(ctx, helper.ID); err != nil || a.Name != "other" {
		t.Fatalf("a former Manager changed the Agent: %+v %v", a, err)
	}

	// A project of the same name appears while a create waits.
	guide := m.caller(store.PlatformScope(), "Guide", executor.ModeSupervised, true)
	answered = m.answerAfter(guide, "approve", "", func() {
		if _, err := m.st.CreateProject(ctx, m.dc.Organization.ID, "twin"); err != nil {
			t.Error(err)
		}
	})
	twinFolder := filepath.Join(t.TempDir(), "new", "twin")
	b = m.want(409, guide, "POST", "/projects", map[string]any{"name": "twin", "folder": twinFolder})
	got(t, answered)
	if errCode(t, b) != "name_conflict" {
		t.Fatalf("taken name: %s", b)
	}
	if _, err := os.Stat(filepath.Dir(twinFolder)); !os.IsNotExist(err) {
		t.Fatalf("a create that did not happen left its folder: %v", err)
	}
}

// A folder the project could not be bound to is refused before anyone is asked, and nothing is left behind; a folder
// that was there before stays.
func TestManageProjectFolderCheckedFirst(t *testing.T) {
	m := newManageEnv(t)
	guide := m.caller(store.PlatformScope(), "Guide", executor.ModeSupervised, true)
	parent := t.TempDir()
	bad := filepath.Join(parent, "QA Notes\t2026")
	b := m.want(422, guide, "POST", "/projects", map[string]any{"name": "folder-check", "folder": bad})
	if errCode(t, b) != "validation_failed" || !strings.Contains(string(b), `"field":"folder"`) {
		t.Fatalf("bad folder: %s", b)
	}
	if len(m.requests(guide)) != 0 {
		t.Fatal("nothing should have been asked")
	}
	if _, err := os.Stat(bad); !os.IsNotExist(err) {
		t.Fatalf("the folder was made: %v", err)
	}
	if list := decode[apitypes.ProjectList](t, m.expect(200, "GET", "/projects", nil)); len(list.Projects) != 1 {
		t.Fatalf("a project was made: %+v", list)
	}

	// An existing folder is bound as it is and left alone.
	existing := filepath.Join(parent, "mine")
	if err := os.MkdirAll(existing, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(existing, "notes.txt"), []byte("keep"), 0o644); err != nil {
		t.Fatal(err)
	}
	answered := m.answer(guide, "approve", "")
	p := decode[apitypes.Project](t, m.want(201, guide, "POST", "/projects", map[string]any{"name": "mine", "folder": existing}))
	if r := got(t, answered); r.Manage == nil || r.Manage.CreatesFolder {
		t.Fatalf("request: %+v", r)
	}
	if b, err := os.ReadFile(filepath.Join(existing, "notes.txt")); err != nil || string(b) != "keep" {
		t.Fatalf("the folder's files: %q %v", b, err)
	}
	dirs := decode[struct {
		Directories []struct{ Path string } `json:"directories"`
	}](t, m.expect(200, "GET", "/projects/"+p.ID.String()+"/local-directories", nil))
	if len(dirs.Directories) != 1 || dirs.Directories[0].Path != existing {
		t.Fatalf("binding: %+v", dirs)
	}
}

// A long Prompt changed only near its end: the change counts by the full text, and the card shows the part that
// differs, not the Prompt's first 16 KiB.
func TestManageLongPromptChange(t *testing.T) {
	m := newManageEnv(t)
	ctx := context.Background()
	guide := m.caller(store.PlatformScope(), "Guide", executor.ModeSupervised, true)
	long := strings.Repeat("Keep each answer short and check the tests before you hand work back.\n", 260) + "Write in US English.\n"
	if len(long) <= executor.MaxPermissionDetail {
		t.Fatalf("the Prompt must be longer than a card shows: %d", len(long))
	}
	a, err := m.st.CreateAgent(ctx, store.PlatformScope(), "writer", "anthropic", "claude-x", long)
	if err == nil {
		a, err = m.st.UpdateAgent(ctx, a.ID, store.AgentPatch{PermissionMode: str(executor.ModeSupervised)})
	}
	if err != nil {
		t.Fatal(err)
	}
	prev := "Write in US English.\n"
	for i, ending := range []string{"Write in UK English.\n", "Write in UK English!\n"} {
		next := strings.Replace(long, prev, ending, 1)
		answered := m.answer(guide, "approve", "")
		out := decode[apitypes.ManagedAgent](t, m.want(200, guide, "PATCH", "/agents/"+a.ID.String(),
			map[string]any{"prompt": next, "expectedPromptVersion": a.PromptVersion + int64(i)}))
		r := got(t, answered)
		if out.Prompt != next || out.PromptVersion != a.PromptVersion+int64(i)+1 {
			t.Fatalf("change %d not saved: version %d", i, out.PromptVersion)
		}
		var ch *executor.ManageChange
		for j := range r.Manage.Changes {
			if r.Manage.Changes[j].Field == "prompt" {
				ch = &r.Manage.Changes[j]
			}
		}
		if ch == nil || ch.From == nil || ch.To == nil {
			t.Fatalf("change %d: no prompt change on the card: %+v", i, r.Manage.Changes)
		}
		if !strings.HasPrefix(*ch.From, "…") || !strings.HasPrefix(*ch.To, "…") || !strings.HasSuffix(*ch.To, ending) || len(*ch.To) > 1024 {
			t.Fatalf("change %d: the card should show the end that changes: from %q to %q", i, *ch.From, *ch.To)
		}
		long, prev = next, ending
	}
}

// Creates of one project arriving at once: one is made, the others are refused, and the folder the made one bound
// stays (a refused create never removes a folder it did not make).
func TestCreateProjectAtOnceKeepsTheFolder(t *testing.T) {
	m := newManageEnv(t)
	folder := filepath.Join(t.TempDir(), "double-submit")
	var wg sync.WaitGroup
	codes := make(chan int, 8)
	for range 8 {
		wg.Add(1)
		go func() {
			defer wg.Done()
			code, _, _ := m.do("POST", "/projects", map[string]any{"name": "double-submit", "folder": folder})
			codes <- code
		}()
	}
	wg.Wait()
	close(codes)
	made := 0
	for c := range codes {
		switch c {
		case 201:
			made++
		case 409:
		default:
			t.Errorf("status %d", c)
		}
	}
	if made != 1 {
		t.Fatalf("made %d projects", made)
	}
	if fi, err := os.Stat(folder); err != nil || !fi.IsDir() {
		t.Fatalf("the made project's folder is gone: %v", err)
	}
	list := decode[apitypes.ProjectList](t, m.expect(200, "GET", "/projects", nil))
	for _, p := range list.Projects {
		if p.Name != "double-submit" {
			continue
		}
		dirs := decode[struct {
			Directories []struct{ Path, Status string } `json:"directories"`
		}](t, m.expect(200, "GET", "/projects/"+p.ID.String()+"/local-directories", nil))
		if len(dirs.Directories) != 1 || dirs.Directories[0].Status != "ok" {
			t.Fatalf("binding: %+v", dirs)
		}
	}
}
