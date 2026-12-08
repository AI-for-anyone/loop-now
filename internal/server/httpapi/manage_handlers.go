package httpapi

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/google/uuid"

	"loop-now/internal/server/agentconfig"
	"loop-now/internal/server/apitypes"
	"loop-now/internal/server/apperr"
	"loop-now/internal/server/auth"
	"loop-now/internal/server/browser"
	"loop-now/internal/server/db"
	"loop-now/internal/server/executor"
	"loop-now/internal/server/localmode"
	"loop-now/internal/server/naming"
	"loop-now/internal/server/store"
)

// The Agent API's manage operations: a platform Agent manages projects, their Managers and every Agent; a project's
// Manager manages the Agents of its own project. Each change is checked first, then asked about with a permission
// request of kind manage (unless the calling instance runs in full mode; a delete is always asked about), then made.

// manageWait is how long a manage call waits for the person's answer.
var manageWait = 9 * time.Minute

// Error codes of a manage call that did not change anything.
const (
	codeApprovalDenied  = "approval_denied"
	codeApprovalTimeout = "approval_timeout"
)

// Instances finds the live process of a running instance: its permission mode, runtime and the reply it is in.
type Instances = browser.Callers

// manageCaller is the Agent that calls, as it is now, and the instance (its chat, or a task instance) the call comes
// from.
type manageCaller struct {
	agent     store.Agent
	isManager bool
	instance  uuid.UUID
	live      bool // the instance is in a reply: it can ask, and mode, runtime and run are set
	mode      string
	runtime   string
	run       uuid.UUID
}

func (c manageCaller) platform() bool { return c.agent.ProjectID == nil }

// managerOf: the caller is the current Manager of this project.
func (c manageCaller) managerOf(projectID uuid.UUID) bool {
	return c.isManager && c.agent.ProjectID != nil && *c.agent.ProjectID == projectID
}

// mayManage: the caller may change or delete the target Agent.
func (c manageCaller) mayManage(target store.Agent) bool {
	return c.platform() || (target.ProjectID != nil && c.managerOf(*target.ProjectID))
}

// asker is the caller as a manage request shows it.
func (c manageCaller) asker() executor.ManageAsker {
	a := executor.ManageAsker{AgentID: c.agent.ID, Name: c.agent.Name, ProjectID: c.agent.ProjectID, IsManager: c.isManager, PermissionMode: c.mode}
	if c.agent.ProjectID != nil {
		name := c.agent.ProjectName
		a.ProjectName = &name
	}
	return a
}

var errManageForbidden = apperr.Forbidden("Only a platform Agent, or a project's Manager for the Agents of its own project, can do this.")

func (s *Server) manageCaller(r *http.Request) (manageCaller, error) {
	p := principal(r)
	if p.Kind != auth.KindAgent {
		return manageCaller{}, apperr.Forbidden("Only an Agent uses the manage operations.")
	}
	a, err := s.Store.GetAddressableAgent(r.Context(), p.ID)
	if err != nil {
		return manageCaller{}, unauthenticatedIfNotFound(err)
	}
	c := manageCaller{agent: a, instance: p.ID, mode: a.PermissionMode}
	if p.RuntimeID != [16]byte{} {
		c.instance = p.RuntimeID
	}
	if a.ProjectID != nil {
		proj, err := s.Store.GetProject(r.Context(), *a.ProjectID)
		if err != nil {
			return manageCaller{}, err
		}
		c.isManager = proj.ManagerAgentID != nil && *proj.ManagerAgentID == a.ID
	}
	if s.Instances != nil {
		if live, ok := s.Instances.BrowserCaller(c.instance); ok {
			c.mode, c.runtime = live.Mode, live.Runtime
			if live.RunID != uuid.Nil {
				c.live, c.run = true, live.RunID
			}
		}
	}
	return c, nil
}

// ---- Looking things up ----

// manageProject finds a project by its ID or name (projects of the default organization that are not deleted).
func (s *Server) manageProject(ctx context.Context, ref string) (store.Project, error) {
	if naming.IsUUIDForm(ref) {
		id, err := uuid.Parse(ref)
		if err == nil {
			return s.Store.GetProject(ctx, id)
		}
	}
	ps, err := s.Config.ListProjects(ctx)
	if err != nil {
		return store.Project{}, err
	}
	for _, p := range ps {
		if p.Name == ref {
			return p, nil
		}
	}
	return store.Project{}, apperr.NotFound("Project")
}

func (s *Server) managedAgent(ctx context.Context, a store.Agent) (apitypes.ManagedAgent, error) {
	busy, err := s.Store.AgentBusy(ctx, a.ID)
	if err != nil {
		return apitypes.ManagedAgent{}, err
	}
	return apitypes.FromManagedAgent(a, s.isManager(ctx, a), busy), nil
}

func (s *Server) isManager(ctx context.Context, a store.Agent) bool {
	if a.ProjectID == nil {
		return false
	}
	p, err := s.Store.GetProject(ctx, *a.ProjectID)
	return err == nil && p.ManagerAgentID != nil && *p.ManagerAgentID == a.ID
}

func (s *Server) managedAgentList(ctx context.Context, scope store.Scope) (apitypes.ManagedAgentList, error) {
	items, err := s.Store.ListAgents(ctx, scope)
	if err != nil {
		return apitypes.ManagedAgentList{}, err
	}
	out := apitypes.ManagedAgentList{Agents: make([]apitypes.ManagedAgent, 0, len(items))}
	for _, it := range items {
		out.Agents = append(out.Agents, apitypes.FromManagedAgent(it.Agent, it.IsManager, it.Busy))
	}
	return out, nil
}

// expandHome turns a leading ~/ into the home folder of the person running Loop Now (an Agent's own shell may have
// another HOME, so Loop Now expands it, not the shell) and checks the path is absolute; it is returned cleaned.
func expandHome(field, p string) (string, error) {
	if p == "~" || strings.HasPrefix(p, "~/") {
		home, err := os.UserHomeDir()
		if err != nil {
			return "", apperr.Invalid(field, "The home folder is not known here; give an absolute path.")
		}
		p = filepath.Join(home, strings.TrimPrefix(p, "~"))
	}
	if !filepath.IsAbs(p) {
		return "", apperr.Invalid(field, "Must be an absolute path, or start with ~/ for the home folder.")
	}
	return filepath.Clean(p), nil
}

// ---- Permission modes ----

var modeRank = map[string]int{executor.ModeSupervised: 0, executor.ModeAcceptEdits: 1, executor.ModeAuto: 2, executor.ModeFull: 3}

// looser reports whether mode a lets an Agent do more without asking than mode b.
func looser(a, b string) bool { return modeRank[a] > modeRank[b] }

func tooLoose(mode, caller string) error {
	return apperr.Forbidden(fmt.Sprintf("An Agent cannot give another Agent a looser permission mode than its own (%s): %s is looser.", caller, mode))
}

var errPersonOnly = apperr.Forbidden("Running with the person's own CLI configuration (useLocalConfig) and using their Chrome (chromeAccess) are the person's to give; an Agent cannot set them.")

// ---- Asking ----

// ask asks the person about m (always: even in full mode, as for a delete) and returns the request's ID when approved:
// in full mode, unless always, it is recorded approved without asking. Rejected is approval_denied; no answer before
// the call ended or manageWait passed is approval_timeout. The wait is the loopctl call's, not the reply's: a CLI may
// leave a long command running after its reply ends (Codex does after about 10 seconds), and the person can still
// answer; the CLI then reads the result as it reads any command that ran on.
func (s *Server) ask(ctx context.Context, c manageCaller, m executor.Manage, always bool) (uuid.UUID, error) {
	if !c.live || s.Permissions == nil {
		return uuid.Nil, apperr.Forbidden("This can only be asked for during a reply: the person is asked to approve it, and the call waits for the answer.")
	}
	title, detail := manageText(m)
	q := executor.PermissionAsk{ID: uuid.Must(uuid.NewV7()), AgentID: c.instance, RunID: c.run, Runtime: c.runtime, Kind: executor.PermissionManage,
		Title: title, Detail: detail, Manage: &m}
	if c.mode == executor.ModeFull && !always {
		r, err := s.Permissions.Record(ctx, q)
		return r.ID, err
	}
	wait, cancel := context.WithCancelCause(context.WithoutCancel(ctx))
	defer cancel(nil)
	timer := time.AfterFunc(manageWait, func() { cancel(executor.CancelTimedOut) })
	defer timer.Stop()
	go func() {
		select {
		case <-ctx.Done():
			cancel(executor.CancelCallEnded)
		case <-wait.Done():
		}
	}()
	answer := s.Permissions.AskPermission(wait, q)
	switch {
	case answer.Approved:
		return q.ID, nil
	case answer.Cancelled || wait.Err() != nil:
		why := "the call ended"
		if executor.CancelReason(wait) == executor.CancelTimedOut.Reason {
			why = fmt.Sprintf("%d minutes passed", int(manageWait.Minutes()))
		}
		return uuid.Nil, &apperr.Error{Status: http.StatusConflict, Code: codeApprovalTimeout,
			Message: "No one answered before " + why + ", so nothing changed. Ask again when the person can answer."}
	}
	msg := "The person did not approve this, so nothing changed. Do not try it another way; ask them what they want instead."
	if r := strings.TrimSpace(answer.Reason); r != "" {
		msg = "The person did not approve this, so nothing changed. They said: " + r
	}
	return uuid.Nil, &apperr.Error{Status: http.StatusForbidden, Code: codeApprovalDenied, Message: msg}
}

// manageOp is one manage operation as planned from how things are now.
type manageOp struct {
	// m is what the card shows; always: asked even in full mode (a delete).
	m      executor.Manage
	always bool
	// holds is what else must not change between the card and the write, where the card shows only part of it (the
	// full text of a long Prompt).
	holds string
	// unchanged, when set, is the answer for an operation that would change nothing: nothing is asked or written.
	unchanged func(ctx context.Context) (int, any, error)
	// write makes the change and gives the status and body to answer with (nil: no body); req is the approved request,
	// whose record notes what a create made.
	write func(ctx context.Context, req uuid.UUID) (int, any, error)
}

// managePlan plans an operation for the caller as it is now. It runs again once the person approved.
type managePlan func(ctx context.Context, c manageCaller) (manageOp, error)

// runManage plans an operation, asks the person about it and, once approved, plans it again with the caller and the
// target as they are then, inside the write's own transaction (a write guard, see db.WithWriteGuard: nothing else can
// commit between this check and the write): the change is written only when the card still shows what would happen. So
// an approval never applies to something that changed while the person was asked (the caller's role or permission
// mode, the target, a value it changes): that answers 412 precondition_failed, or whatever the new plan meets (403 when
// the caller may no longer do it, 409 when a name was taken meanwhile), and nothing changes. A write makes its change in
// its first write transaction.
func (s *Server) runManage(w http.ResponseWriter, r *http.Request, plan managePlan) {
	ctx := r.Context()
	c, err := s.manageCaller(r)
	var op manageOp
	if err == nil {
		op, err = plan(ctx, c)
	}
	if err != nil {
		s.fail(w, r, err)
		return
	}
	if op.unchanged != nil {
		s.answerManage(w, r)(op.unchanged(ctx))
		return
	}
	req, err := s.ask(ctx, c, op.m, op.always)
	if err != nil {
		s.fail(w, r, err)
		return
	}
	check := func(gctx context.Context) error {
		c, err := s.manageCaller(r)
		var again manageOp
		if err == nil {
			again, err = plan(gctx, c)
		}
		if err == nil && (again.unchanged != nil || again.always != op.always || again.holds != op.holds || !reflect.DeepEqual(again.m, op.m)) {
			err = apperr.PreconditionFailed("Something the card showed changed while the person was asked (the caller's role or permission mode, the " +
				op.m.Target.Kind + ", or a value), so the approval no longer fits and nothing changed. Read it again and ask again.")
		}
		return err
	}
	s.answerManage(w, r)(op.write(db.WithWriteGuard(ctx, check), req))
}

// answerManage answers a manage call with what its write (or unchanged) gave.
func (s *Server) answerManage(w http.ResponseWriter, r *http.Request) func(status int, body any, err error) {
	return func(status int, body any, err error) {
		switch {
		case err != nil:
			s.fail(w, r, err)
		case body == nil:
			w.WriteHeader(status)
		default:
			writeJSON(w, status, body)
		}
	}
}

// manageText is a manage request's title and detail as plain text, for the Inbox question and notifications.
func manageText(m executor.Manage) (string, string) {
	who, name := m.Asker.Name, m.Target.Name
	in := "on the platform"
	if m.Target.ProjectName != nil {
		in = "in the project " + *m.Target.ProjectName
	}
	var title string
	switch m.Action {
	case "create_project":
		title = fmt.Sprintf("%s wants to create the project %s", who, name)
	case "rename_project":
		title = fmt.Sprintf("%s wants to rename the project %s", who, name)
	case "delete_project":
		title = fmt.Sprintf("%s wants to delete the project %s", who, name)
	case "set_manager":
		title = fmt.Sprintf("%s wants to change the Manager of the project %s", who, name)
	case "clear_manager":
		title = fmt.Sprintf("%s wants to remove the Manager of the project %s", who, name)
	case "create_agent":
		title = fmt.Sprintf("%s wants to create the Agent %s %s", who, name, in)
		for _, ch := range m.Changes {
			if ch.Field == "manager" {
				title += " as its Manager"
			}
		}
	case "update_agent":
		title = fmt.Sprintf("%s wants to change the Agent %s %s", who, name, in)
	case "delete_agent":
		title = fmt.Sprintf("%s wants to delete the Agent %s %s", who, name, in)
	}
	var b strings.Builder
	for _, ch := range m.Changes {
		label := ch.Field
		switch ch.Field {
		case "permissionMode":
			label = "permission mode"
		case "workingDirectory":
			label = "working folder"
		case "thinkingLevel":
			label = "thinking level"
		case "serviceTier":
			label = "service tier"
		}
		val := func(p *string) string {
			if p == nil {
				return "none"
			}
			return *p
		}
		switch {
		case ch.Field == "prompt" && ch.From != nil && ch.To != nil:
			fmt.Fprintf(&b, "prompt, the part that changes:\nbefore:\n%s\nafter:\n%s\n", *ch.From, *ch.To)
		case ch.Field == "prompt":
			fmt.Fprintf(&b, "prompt:\n%s\n", val(ch.To))
		case ch.From == nil:
			fmt.Fprintf(&b, "%s: %s\n", label, val(ch.To))
		case ch.To == nil && strings.HasPrefix(m.Action, "delete_"):
			fmt.Fprintf(&b, "%s: %s\n", label, val(ch.From))
		default:
			fmt.Fprintf(&b, "%s: %s -> %s\n", label, val(ch.From), val(ch.To))
		}
	}
	if m.CreatesFolder {
		b.WriteString("The folder does not exist yet and is created.\n")
	}
	if strings.HasPrefix(m.Action, "delete_") {
		b.WriteString("Deleting is always asked about.\n")
	}
	return title, strings.TrimSpace(b.String())
}

func str(s string) *string { return &s }

// change is a change from one value to another; equal values are no change (false).
func change(field string, from, to *string) (executor.ManageChange, bool) {
	if (from == nil && to == nil) || (from != nil && to != nil && *from == *to) {
		return executor.ManageChange{}, false
	}
	return executor.ManageChange{Field: field, From: from, To: to}, true
}

// promptLines is how many unchanged lines a changed Prompt keeps on each side of the part that differs, and
// promptContext the most bytes of them on a side.
const (
	promptLines   = 3
	promptContext = 512
)

// promptChange is a Prompt as a request shows it (see PermissionManageChange.prompt): a new or removed Prompt is its
// text, at most 16 KiB; a changed one only the part that differs, with up to promptLines unchanged lines around it, so
// the change shows however long the Prompt is. Text left out at either end is marked "…". The caller decides whether
// the Prompt changes by its full text.
func promptChange(from, to *string) (*string, *string) {
	if from == nil || to == nil {
		return clipPrompt(from, false, false), clipPrompt(to, false, false)
	}
	f, t := *from, *to
	// The common start and end, at character boundaries; the end never reaches into the start in either text.
	p := 0
	for p < len(f) && p < len(t) && f[p] == t[p] {
		p++
	}
	for p > 0 && p < len(f) && !utf8.RuneStart(f[p]) {
		p--
	}
	end := 0
	for end < len(f)-p && end < len(t)-p && f[len(f)-1-end] == t[len(t)-1-end] {
		end++
	}
	for end > 0 && !utf8.RuneStart(f[len(f)-end]) {
		end--
	}
	start := contextBefore(f, p)
	keep := contextAfter(f[len(f)-end:])
	fromPart, toPart := f[start:len(f)-end+keep], t[start:len(t)-end+keep]
	cutStart, cutEnd := start > 0, keep < end
	return clipPrompt(&fromPart, cutStart, cutEnd), clipPrompt(&toPart, cutStart, cutEnd)
}

// contextBefore is where the shown part of s starts for a difference at p: the start of p's line and up to promptLines
// lines before it, at most promptContext bytes before p.
func contextBefore(s string, p int) int {
	i := strings.LastIndexByte(s[:p], '\n') + 1
	for n := 0; n < promptLines && i > 0; n++ {
		i = strings.LastIndexByte(s[:i-1], '\n') + 1
	}
	if p-i > promptContext {
		i = p - promptContext
		for i < p && !utf8.RuneStart(s[i]) {
			i++
		}
	}
	return i
}

// contextAfter is how much of rest, the unchanged text after a difference, is shown: the rest of its line and up to
// promptLines lines after it, at most promptContext bytes.
func contextAfter(rest string) int {
	i := 0
	for n := 0; n <= promptLines && i < len(rest); n++ {
		j := strings.IndexByte(rest[i:], '\n')
		if j < 0 {
			i = len(rest)
			break
		}
		i += j + 1
	}
	if i > promptContext {
		i = promptContext
		for i > 0 && !utf8.RuneStart(rest[i]) {
			i--
		}
	}
	return i
}

// clipPrompt is p for a request: marked "…" where text was left out before or after it, and cut to at most 16 KiB in
// all (then marked "…" at its end too).
func clipPrompt(p *string, cutStart, cutEnd bool) *string {
	if p == nil {
		return nil
	}
	const mark = "…"
	s := *p
	if room := executor.MaxPermissionDetail - 2*len(mark); len(s) > room {
		s = s[:room]
		for !utf8.ValidString(s) {
			s = s[:len(s)-1]
		}
		cutEnd = true
	}
	if cutStart {
		s = mark + s
	}
	if cutEnd {
		s += mark
	}
	return &s
}

func modelOf(provider, model string) *string { return str(provider + "/" + model) }

// ---- Projects ----

// createManagedProject is the Agent API's POST /projects.
func (s *Server) createManagedProject(w http.ResponseWriter, r *http.Request) {
	var in struct {
		Name   string  `json:"name"`
		Folder *string `json:"folder"`
	}
	if err := readJSON(w, r, jsonLimit, &in); err != nil {
		s.fail(w, r, err)
		return
	}
	s.runManage(w, r, func(ctx context.Context, c manageCaller) (manageOp, error) {
		if !c.platform() {
			return manageOp{}, apperr.Forbidden("Only a platform Agent can create projects.")
		}
		folder, creates, err := s.checkNewProject(ctx, in.Name, in.Folder)
		if err != nil {
			return manageOp{}, err
		}
		m := executor.Manage{Action: "create_project", Target: executor.ManageTarget{Kind: "project", Name: in.Name}, Asker: c.asker(),
			Changes: []executor.ManageChange{{Field: "name", To: str(in.Name)}}, CreatesFolder: creates}
		if folder != "" {
			m.Changes = append(m.Changes, executor.ManageChange{Field: "folder", To: str(folder)})
		}
		return manageOp{m: m, write: func(ctx context.Context, req uuid.UUID) (int, any, error) {
			p, err := s.createProjectWithFolder(ctx, in.Name, folder)
			if err != nil {
				return 0, nil, err
			}
			s.noteTarget(ctx, req, p.ID)
			return http.StatusCreated, apitypes.FromProject(p), nil
		}}, nil
	})
}

// checkNewProject checks a new project's name and folder before anyone is asked: the folder expanded, and whether it
// has to be created.
func (s *Server) checkNewProject(ctx context.Context, name string, folder *string) (string, bool, error) {
	if err := agentconfig.CheckProjectName(name); err != nil {
		return "", false, err
	}
	ps, err := s.Config.ListProjects(ctx)
	if err != nil {
		return "", false, err
	}
	for _, p := range ps {
		if p.Name == name {
			return "", false, apperr.Conflict(apperr.CodeNameConflict, "A project named "+name+" already exists.")
		}
	}
	if folder == nil {
		return "", false, nil
	}
	dir, err := expandHome("folder", *folder)
	if err == nil {
		_, err = folderEntries(dir)
	}
	if err != nil {
		return "", false, err
	}
	switch fi, err := os.Stat(dir); {
	case err == nil && !fi.IsDir():
		return "", false, apperr.Invalid("folder", dir+" exists and is not a folder.")
	case err == nil:
		return dir, false, nil
	case os.IsNotExist(err):
		return dir, true, nil
	default:
		return "", false, apperr.Invalid("folder", "The folder cannot be read: "+err.Error())
	}
}

// createProjectWithFolder creates a project and binds folder (created when missing) as its local directory, in one
// write: the folder is made inside it, so the project, its binding and the folder are made together or not at all; ""
// binds none. When that write does not commit, the folders it made are removed again; a folder that was there before,
// or that another create made, is left alone.
func (s *Server) createProjectWithFolder(ctx context.Context, name, folder string) (store.Project, error) {
	var dirs []store.LocalDirectoryEntry
	var ready func() (func(), error)
	if folder != "" {
		var err error
		if dirs, err = folderEntries(folder); err != nil {
			return store.Project{}, err
		}
		ready = func() (func(), error) {
			// Writes run one at a time, so what is missing now is what this write makes.
			made := missingDirs(folder)
			undo := func() {
				for _, d := range made {
					_ = os.Remove(d) // only empty folders go
				}
			}
			if err := os.MkdirAll(folder, 0o755); err != nil {
				return undo, apperr.Invalid("folder", "The folder could not be created: "+err.Error())
			}
			return undo, nil
		}
	}
	return s.Config.CreateProjectWithDirectories(ctx, name, dirs, ready)
}

// folderEntries is a project folder as its local directory binding stores it, checked by the binding's own rules (an
// error names the field folder).
func folderEntries(folder string) ([]store.LocalDirectoryEntry, error) {
	dirs, err := localmode.Validate([]localmode.DirectoryInput{{Path: folder}})
	if err != nil {
		msg := err.Error()
		if ae, ok := apperr.As(err); ok && len(ae.Fields) > 0 {
			msg = ae.Fields[0].Message
		}
		return nil, apperr.Invalid("folder", msg)
	}
	return dirs, nil
}

// missingDirs are the folders on the way to dir that do not exist yet, deepest first.
func missingDirs(dir string) []string {
	var out []string
	for d := dir; ; d = filepath.Dir(d) {
		if _, err := os.Lstat(d); !os.IsNotExist(err) {
			return out
		}
		out = append(out, d)
		if filepath.Dir(d) == d {
			return out
		}
	}
}

// noteTarget records what an approved create made, for the request's record.
func (s *Server) noteTarget(ctx context.Context, req, target uuid.UUID) {
	if err := s.Store.SetPermissionManageTarget(ctx, req, target); err != nil {
		s.Log.Warn("could not record what a manage request created", "request", req, "err", err)
	}
}

func projectTarget(p store.Project) executor.ManageTarget {
	id := p.ID
	return executor.ManageTarget{Kind: "project", ID: &id, Name: p.Name, ProjectID: &id, ProjectName: str(p.Name)}
}

// platformProject is the project in the path, for an operation only a platform Agent may do.
func (s *Server) platformProject(ctx context.Context, c manageCaller, r *http.Request) (store.Project, error) {
	if !c.platform() {
		return store.Project{}, apperr.Forbidden("Only a platform Agent can change projects and their Managers.")
	}
	return s.manageProject(ctx, r.PathValue("projectId"))
}

// getManagedProject is the Agent API's GET /projects/{projectId}.
func (s *Server) getManagedProject(w http.ResponseWriter, r *http.Request) {
	c, err := s.manageCaller(r)
	var p store.Project
	if err == nil {
		p, err = s.manageProject(r.Context(), r.PathValue("projectId"))
	}
	if err == nil && !c.platform() && !c.managerOf(p.ID) {
		err = errManageForbidden
	}
	if err != nil {
		s.fail(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, apitypes.FromProject(p))
}

// renameManagedProject is the Agent API's PATCH /projects/{projectId}.
func (s *Server) renameManagedProject(w http.ResponseWriter, r *http.Request) {
	var in struct {
		Name string `json:"name"`
	}
	err := readJSON(w, r, jsonLimit, &in)
	if err == nil {
		err = agentconfig.CheckProjectName(in.Name)
	}
	if err != nil {
		s.fail(w, r, err)
		return
	}
	s.runManage(w, r, func(ctx context.Context, c manageCaller) (manageOp, error) {
		p, err := s.platformProject(ctx, c, r)
		if err != nil {
			return manageOp{}, err
		}
		ch, changed := change("name", str(p.Name), str(in.Name))
		if !changed {
			return manageOp{unchanged: projectNow(p)}, nil
		}
		return manageOp{m: executor.Manage{Action: "rename_project", Target: projectTarget(p), Asker: c.asker(), Changes: []executor.ManageChange{ch}},
			write: func(ctx context.Context, _ uuid.UUID) (int, any, error) {
				out, err := s.Config.RenameProject(ctx, p.ID, in.Name)
				return http.StatusOK, apitypes.FromProject(out), err
			}}, nil
	})
}

// projectNow answers with the project as it is, for a call that changes nothing.
func projectNow(p store.Project) func(context.Context) (int, any, error) {
	return func(context.Context) (int, any, error) { return http.StatusOK, apitypes.FromProject(p), nil }
}

// deleteManagedProject is the Agent API's DELETE /projects/{projectId}: always asked about.
func (s *Server) deleteManagedProject(w http.ResponseWriter, r *http.Request) {
	s.runManage(w, r, func(ctx context.Context, c manageCaller) (manageOp, error) {
		p, err := s.platformProject(ctx, c, r)
		if err == nil && p.IsDefault {
			err = apperr.Invalid("projectId", "The default project cannot be deleted.")
		}
		if err == nil {
			err = s.projectIdle(ctx, p.ID)
		}
		if err != nil {
			return manageOp{}, err
		}
		m := executor.Manage{Action: "delete_project", Target: projectTarget(p), Asker: c.asker(),
			Changes: []executor.ManageChange{{Field: "name", From: str(p.Name)}}}
		return manageOp{m: m, always: true, write: func(ctx context.Context, _ uuid.UUID) (int, any, error) {
			return http.StatusNoContent, nil, s.Config.DeleteProject(ctx, p.ID)
		}}, nil
	})
}

// projectIdle is agent_not_idle, as deleting the project would answer, when one of its Agents is busy.
func (s *Server) projectIdle(ctx context.Context, projectID uuid.UUID) error {
	items, err := s.Store.ListAgents(ctx, store.ProjectScope(projectID))
	if err != nil {
		return err
	}
	var busy []map[string]any
	for _, it := range items {
		if it.Busy {
			busy = append(busy, map[string]any{"id": it.ID, "name": it.Name})
		}
	}
	if len(busy) == 0 {
		return nil
	}
	return &apperr.Error{Status: http.StatusConflict, Code: apperr.CodeAgentNotIdle, Message: "Every Agent of the project must be idle to delete it.",
		Details: map[string]any{"agents": busy}}
}

// setManagedProjectManager is the Agent API's PUT /projects/{projectId}/manager.
func (s *Server) setManagedProjectManager(w http.ResponseWriter, r *http.Request) {
	var in struct {
		AgentID *uuid.UUID `json:"agentId"`
	}
	err := readJSON(w, r, jsonLimit, &in)
	if err == nil && in.AgentID == nil {
		err = apperr.Invalid("agentId", "Required. Give the ID of the Agent to make the project Manager.")
	}
	if err != nil {
		s.fail(w, r, err)
		return
	}
	s.runManage(w, r, func(ctx context.Context, c manageCaller) (manageOp, error) {
		p, err := s.platformProject(ctx, c, r)
		var a store.Agent
		if err == nil {
			a, err = s.Store.GetAddressableAgent(ctx, *in.AgentID)
			if store.IsNotFound(err) || (err == nil && (a.ProjectID == nil || *a.ProjectID != p.ID)) {
				err = apperr.Invalid("agentId", "Must be an Agent of this project.")
			}
		}
		if err != nil {
			return manageOp{}, err
		}
		ch, changed := change("manager", s.managerName(ctx, p), str(a.Name))
		if !changed {
			return manageOp{unchanged: projectNow(p)}, nil
		}
		return manageOp{m: executor.Manage{Action: "set_manager", Target: projectTarget(p), Asker: c.asker(), Changes: []executor.ManageChange{ch}},
			write: func(ctx context.Context, _ uuid.UUID) (int, any, error) {
				out, err := s.Config.SetProjectManager(ctx, p.ID, a.ID)
				return http.StatusOK, apitypes.FromProject(out), err
			}}, nil
	})
}

// clearManagedProjectManager is the Agent API's DELETE /projects/{projectId}/manager; with no Manager nothing is asked.
func (s *Server) clearManagedProjectManager(w http.ResponseWriter, r *http.Request) {
	s.runManage(w, r, func(ctx context.Context, c manageCaller) (manageOp, error) {
		p, err := s.platformProject(ctx, c, r)
		if err != nil {
			return manageOp{}, err
		}
		current := s.managerName(ctx, p)
		if current == nil {
			return manageOp{unchanged: projectNow(p)}, nil
		}
		return manageOp{m: executor.Manage{Action: "clear_manager", Target: projectTarget(p), Asker: c.asker(),
			Changes: []executor.ManageChange{{Field: "manager", From: current}}},
			write: func(ctx context.Context, _ uuid.UUID) (int, any, error) {
				out, err := s.Config.ClearProjectManager(ctx, p.ID)
				return http.StatusOK, apitypes.FromProject(out), err
			}}, nil
	})
}

// managerName is the name of the project's current Manager; nil when it has none.
func (s *Server) managerName(ctx context.Context, p store.Project) *string {
	if p.ManagerAgentID == nil {
		return nil
	}
	a, err := s.Store.GetAddressableAgent(ctx, *p.ManagerAgentID)
	if err != nil {
		return nil
	}
	return str(a.Name)
}

// ---- Agents ----

// listManagedProjectAgents is the Agent API's GET /projects/{projectId}/agents.
func (s *Server) listManagedProjectAgents(w http.ResponseWriter, r *http.Request) {
	c, err := s.manageCaller(r)
	var p store.Project
	if err == nil {
		p, err = s.manageProject(r.Context(), r.PathValue("projectId"))
	}
	if err == nil && !c.platform() && !c.managerOf(p.ID) {
		err = errManageForbidden
	}
	var out apitypes.ManagedAgentList
	if err == nil {
		out, err = s.managedAgentList(r.Context(), store.ProjectScope(p.ID))
	}
	if err != nil {
		s.fail(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, out)
}

// listManagedPlatformAgents is the Agent API's GET /platform/agents.
func (s *Server) listManagedPlatformAgents(w http.ResponseWriter, r *http.Request) {
	c, err := s.manageCaller(r)
	if err == nil && !c.platform() {
		err = errManageForbidden
	}
	var out apitypes.ManagedAgentList
	if err == nil {
		out, err = s.managedAgentList(r.Context(), store.PlatformScope())
	}
	if err != nil {
		s.fail(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, out)
}

// managedAgentInput is an AgentCreate or AgentUpdate body as the manage operations read it.
type managedAgentInput struct {
	Name             *string         `json:"name"`
	Model            *modelInput     `json:"model"`
	Prompt           json.RawMessage `json:"prompt"`
	Expected         json.RawMessage `json:"expectedPromptVersion"`
	ThinkingLevel    json.RawMessage `json:"thinkingLevel"`
	ServiceTier      json.RawMessage `json:"serviceTier"`
	WorkingDirectory json.RawMessage `json:"workingDirectory"`
	PermissionMode   *string         `json:"permissionMode"`
	UseLocalConfig   *bool           `json:"useLocalConfig"`
	ChromeAccess     *bool           `json:"chromeAccess"`
	Manager          *bool           `json:"manager"`
}

// nullableString reads a field that may be a string or null: set when present.
func nullableString(raw json.RawMessage, field, what string) (v *string, set bool, err error) {
	if len(raw) == 0 {
		return nil, false, nil
	}
	if err := json.Unmarshal(raw, &v); err != nil {
		return nil, false, apperr.Invalid(field, "Must be "+what+" or null.")
	}
	return v, true, nil
}

// createManagedProjectAgent is the Agent API's POST /projects/{projectId}/agents.
func (s *Server) createManagedProjectAgent(w http.ResponseWriter, r *http.Request) {
	s.createManagedAgent(w, r, func(ctx context.Context, c manageCaller) (*store.Project, error) {
		p, err := s.manageProject(ctx, r.PathValue("projectId"))
		if err == nil && !c.platform() && !c.managerOf(p.ID) {
			err = errManageForbidden
		}
		return &p, err
	})
}

// createManagedPlatformAgent is the Agent API's POST /platform/agents.
func (s *Server) createManagedPlatformAgent(w http.ResponseWriter, r *http.Request) {
	s.createManagedAgent(w, r, func(_ context.Context, c manageCaller) (*store.Project, error) {
		if !c.platform() {
			return nil, apperr.Forbidden("Only a platform Agent can create platform Agents.")
		}
		return nil, nil
	})
}

// newAgentInput is an AgentCreate body as read once, before the operation is planned.
type newAgentInput struct {
	managedAgentInput
	prompt, level, tier, dir *string
}

// createManagedAgent creates an Agent, once approved, in the project where finds for the caller (nil: on the platform),
// which also refuses a caller that may not create there.
func (s *Server) createManagedAgent(w http.ResponseWriter, r *http.Request, where func(context.Context, manageCaller) (*store.Project, error)) {
	in, err := readNewAgent(w, r)
	if err != nil {
		s.fail(w, r, err)
		return
	}
	s.runManage(w, r, func(ctx context.Context, c manageCaller) (manageOp, error) {
		project, err := where(ctx, c)
		if err != nil {
			return manageOp{}, err
		}
		return s.planNewAgent(ctx, c, project, in)
	})
}

// readNewAgent reads an AgentCreate body: what does not depend on who asks or on the state of things.
func readNewAgent(w http.ResponseWriter, r *http.Request) (newAgentInput, error) {
	var in newAgentInput
	if err := readJSON(w, r, jsonLimit, &in.managedAgentInput); err != nil {
		return in, err
	}
	in.Name = orEmpty(in.Name)
	if in.Model == nil {
		in.Model = &modelInput{}
	}
	var err error
	if in.prompt, err = promptText(in.Prompt); err != nil {
		return in, err
	}
	if in.level, _, err = nullableString(in.ThinkingLevel, "thinkingLevel", "a thinking level string"); err != nil {
		return in, err
	}
	if in.tier, _, err = nullableString(in.ServiceTier, "serviceTier", "a service tier string"); err != nil {
		return in, err
	}
	if in.dir, _, err = nullableString(in.WorkingDirectory, "workingDirectory", "a folder path"); err == nil && in.dir != nil {
		var d string
		d, err = expandHome("workingDirectory", *in.dir)
		in.dir = &d
	}
	return in, err
}

// planNewAgent plans creating an Agent in project (nil: on the platform) for c.
func (s *Server) planNewAgent(ctx context.Context, c manageCaller, project *store.Project, in newAgentInput) (manageOp, error) {
	var err error
	switch {
	case in.UseLocalConfig != nil || in.ChromeAccess != nil:
		err = errPersonOnly
	case in.Manager != nil && *in.Manager && project == nil:
		err = apperr.Invalid("manager", "Only an Agent in a project can be its Manager.")
	case in.Manager != nil && *in.Manager && !c.platform():
		err = apperr.Forbidden("Only a platform Agent can make an Agent a project's Manager.")
	}
	var mode string
	if err == nil {
		mode, err = s.Config.ModeFor(ctx, in.Model.Provider, in.PermissionMode)
	}
	if err == nil && looser(mode, c.mode) {
		if in.PermissionMode != nil {
			err = tooLoose(mode, c.mode)
		} else {
			mode = c.mode // the default is looser than the caller: the new Agent gets the caller's mode
		}
	}
	if err == nil {
		err = s.Config.CheckNewAgent(*in.Name, in.Model.Provider, in.Model.ModelID, in.dir, mode)
	}
	scope := store.PlatformScope()
	if project != nil {
		scope = store.ProjectScope(project.ID)
	}
	if err == nil {
		err = s.nameFree(ctx, scope, *in.Name, uuid.Nil)
	}
	if err != nil {
		return manageOp{}, err
	}
	target := executor.ManageTarget{Kind: "agent", Name: *in.Name}
	changes := []executor.ManageChange{{Field: "name", To: str(*in.Name)}}
	if project != nil {
		pid := project.ID
		target.ProjectID, target.ProjectName = &pid, str(project.Name)
		changes = append(changes, executor.ManageChange{Field: "project", To: str(project.Name)})
	}
	changes = append(changes, executor.ManageChange{Field: "model", To: modelOf(in.Model.Provider, in.Model.ModelID)},
		executor.ManageChange{Field: "permissionMode", To: str(mode)})
	if in.dir != nil {
		changes = append(changes, executor.ManageChange{Field: "workingDirectory", To: in.dir})
	}
	if in.level != nil {
		changes = append(changes, executor.ManageChange{Field: "thinkingLevel", To: in.level})
	}
	if in.tier != nil {
		changes = append(changes, executor.ManageChange{Field: "serviceTier", To: in.tier})
	}
	manager := in.Manager != nil && *in.Manager
	if manager {
		changes = append(changes, executor.ManageChange{Field: "manager", From: s.managerName(ctx, *project), To: str(*in.Name)})
	}
	if in.prompt != nil && *in.prompt != "" {
		_, to := promptChange(nil, in.prompt)
		changes = append(changes, executor.ManageChange{Field: "prompt", To: to})
	}
	m := executor.Manage{Action: "create_agent", Target: target, Asker: c.asker(), Changes: changes}
	return manageOp{m: m, write: func(ctx context.Context, req uuid.UUID) (int, any, error) {
		a, err := s.Config.CreateAgentWithSettings(ctx, scope, *in.Name, in.Model.Provider, in.Model.ModelID, *orEmpty(in.prompt), in.level, in.tier,
			agentconfig.AgentSettings{WorkingDirectory: in.dir, PermissionMode: &mode, Manager: manager})
		if err != nil {
			return 0, nil, err
		}
		s.noteTarget(ctx, req, a.ID)
		return s.managedAgentNow(ctx, http.StatusCreated, a.ID)
	}}, nil
}

func orEmpty(s *string) *string {
	if s == nil {
		return str("")
	}
	return s
}

// nameFree is name_conflict when another Agent of the scope (not except) has the name.
func (s *Server) nameFree(ctx context.Context, scope store.Scope, name string, except uuid.UUID) error {
	items, err := s.Store.ListAgents(ctx, scope)
	if err != nil {
		return err
	}
	for _, it := range items {
		if it.Name == name && it.ID != except {
			return apperr.Conflict(apperr.CodeNameConflict, "An Agent named "+name+" already exists there.")
		}
	}
	return nil
}

func (s *Server) writeManagedAgent(w http.ResponseWriter, r *http.Request, status int, id uuid.UUID) {
	s.answerManage(w, r)(s.managedAgentNow(r.Context(), status, id))
}

// managedAgentNow answers with the Agent as it is now.
func (s *Server) managedAgentNow(ctx context.Context, status int, id uuid.UUID) (int, any, error) {
	a, err := s.Store.GetAddressableAgent(ctx, id)
	if err != nil {
		return 0, nil, err
	}
	out, err := s.managedAgent(ctx, a)
	return status, out, err
}

// targetAgent reads the caller and the Agent in the path, which the caller must be allowed to manage.
func (s *Server) targetAgent(r *http.Request) (manageCaller, store.Agent, error) {
	c, err := s.manageCaller(r)
	if err != nil {
		return c, store.Agent{}, err
	}
	a, err := s.managedTarget(r.Context(), c, r)
	return c, a, err
}

// managedTarget is the Agent in the path, which c must be allowed to manage.
func (s *Server) managedTarget(ctx context.Context, c manageCaller, r *http.Request) (store.Agent, error) {
	id, err := pathUUID(r, "agentId")
	if err != nil {
		return store.Agent{}, err
	}
	a, err := s.Store.GetAddressableAgent(ctx, id)
	if err != nil {
		return a, err
	}
	if !c.mayManage(a) {
		return a, errManageForbidden
	}
	return a, nil
}

func agentTarget(a store.Agent) executor.ManageTarget {
	id := a.ID
	t := executor.ManageTarget{Kind: "agent", ID: &id, Name: a.Name, ProjectID: a.ProjectID}
	if a.ProjectID != nil {
		t.ProjectName = str(a.ProjectName)
	}
	return t
}

// findManagedAgents is the Agent API's GET /agents: an Agent the caller may manage, by its address. A short name is
// looked up in the caller's project (on the platform for a platform Agent).
func (s *Server) findManagedAgents(w http.ResponseWriter, r *http.Request) {
	c, err := s.manageCaller(r)
	addr := r.URL.Query().Get("address")
	if err == nil && addr == "" {
		err = apperr.Invalid("address", "Give the address of the Agent to look up.")
	}
	if err != nil {
		s.fail(w, r, err)
		return
	}
	if !strings.Contains(addr, "/") && !naming.IsUUIDForm(addr) && c.agent.ProjectID != nil {
		addr = c.agent.ProjectName + "/" + addr
	}
	out := apitypes.ManagedAgentList{Agents: []apitypes.ManagedAgent{}}
	a, err := s.Inbox.FindAgent(r.Context(), addr)
	if err == nil && a != nil && c.mayManage(*a) {
		var m apitypes.ManagedAgent
		if m, err = s.managedAgent(r.Context(), *a); err == nil {
			out.Agents = append(out.Agents, m)
		}
	}
	if err != nil {
		s.fail(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, out)
}

// getManagedAgent is the Agent API's GET /agents/{agentId}.
func (s *Server) getManagedAgent(w http.ResponseWriter, r *http.Request) {
	_, a, err := s.targetAgent(r)
	if err != nil {
		s.fail(w, r, err)
		return
	}
	s.writeManagedAgent(w, r, http.StatusOK, a.ID)
}

// updateManagedAgent is the Agent API's PATCH /agents/{agentId}.
func (s *Server) updateManagedAgent(w http.ResponseWriter, r *http.Request) {
	var in managedAgentInput
	err := readJSON(w, r, jsonLimit, &in)
	if err == nil && (in.UseLocalConfig != nil || in.ChromeAccess != nil) {
		err = errPersonOnly
	}
	if err == nil && in.Manager != nil {
		err = apperr.Invalid("manager", "Use the project's manager to change who its Manager is.")
	}
	prompt, err2 := promptText(in.Prompt)
	var version *int64
	if err2 == nil {
		version, err2 = promptVersion(in.Expected, prompt != nil)
	}
	level, levelSet, err3 := nullableString(in.ThinkingLevel, "thinkingLevel", "a thinking level string")
	tier, tierSet, err4 := nullableString(in.ServiceTier, "serviceTier", "a service tier string")
	dir, dirSet, err5 := nullableString(in.WorkingDirectory, "workingDirectory", "a folder path")
	for _, e := range []error{err2, err3, err4, err5} {
		if err == nil {
			err = e
		}
	}
	if err == nil && dir != nil {
		var d string
		d, err = expandHome("workingDirectory", *dir)
		dir = &d
	}
	if err != nil {
		s.fail(w, r, err)
		return
	}
	s.runManage(w, r, func(ctx context.Context, c manageCaller) (manageOp, error) {
		a, err := s.managedTarget(ctx, c, r)
		if err == nil && version != nil && *version != a.PromptVersion {
			err = apperr.PreconditionFailed("The Prompt was changed since version " + fmt.Sprint(*version) + "; read it again with agent get.")
		}
		// The Agent's mode after the change may not be looser than the caller's: neither a new mode, nor changing an Agent
		// that already runs in a looser one (its Prompt or model would then act with more than the caller may).
		mode := a.PermissionMode
		if in.PermissionMode != nil {
			mode = *in.PermissionMode
		}
		if err == nil && looser(mode, c.mode) {
			err = tooLoose(mode, c.mode)
		}
		provider, model := a.ModelProvider, a.ModelID
		if in.Model != nil {
			provider, model = in.Model.Provider, in.Model.ModelID
		}
		finalDir := a.WorkingDirectory
		if dirSet {
			finalDir = dir
		}
		if err == nil {
			var p, m *string
			if in.Model != nil {
				p, m = &in.Model.Provider, &in.Model.ModelID
			}
			err = s.Config.CheckAgentChange(in.Name, p, m, provider, finalDir, mode)
		}
		if err == nil && in.Name != nil {
			scope := store.PlatformScope()
			if a.ProjectID != nil {
				scope = store.ProjectScope(*a.ProjectID)
			}
			err = s.nameFree(ctx, scope, *in.Name, a.ID)
		}
		if err != nil {
			return manageOp{}, err
		}
		var changes []executor.ManageChange
		add := func(ch executor.ManageChange, ok bool) {
			if ok {
				changes = append(changes, ch)
			}
		}
		if in.Name != nil {
			add(change("name", str(a.Name), in.Name))
		}
		add(change("model", modelOf(a.ModelProvider, a.ModelID), modelOf(provider, model)))
		add(change("permissionMode", str(a.PermissionMode), str(mode)))
		if dirSet {
			add(change("workingDirectory", a.WorkingDirectory, dir))
		}
		if levelSet {
			add(change("thinkingLevel", a.ThinkingLevel, level))
		}
		if tierSet {
			add(change("serviceTier", a.ServiceTier, tier))
		}
		// Whether the Prompt changes is decided by its full text; the card shows the part that differs.
		if prompt != nil && *prompt != a.Prompt {
			var from, to *string
			if a.Prompt != "" {
				from = &a.Prompt
			}
			if *prompt != "" {
				to = prompt
			}
			from, to = promptChange(from, to)
			changes = append(changes, executor.ManageChange{Field: "prompt", From: from, To: to})
		}
		if len(changes) == 0 {
			return manageOp{unchanged: func(ctx context.Context) (int, any, error) { return s.managedAgentNow(ctx, http.StatusOK, a.ID) }}, nil
		}
		m := executor.Manage{Action: "update_agent", Target: agentTarget(a), Asker: c.asker(), Changes: changes}
		return manageOp{m: m, holds: a.Prompt, write: func(ctx context.Context, _ uuid.UUID) (int, any, error) {
			p := agentconfig.AgentPatch{Name: in.Name, Prompt: prompt, ExpectedPromptVersion: version, ThinkingLevel: level, ThinkingLevelSet: levelSet,
				ServiceTier: tier, ServiceTierSet: tierSet, WorkingDirectory: dir, WorkingDirectorySet: dirSet, PermissionMode: in.PermissionMode}
			if in.Model != nil {
				p.Provider, p.ModelID = &in.Model.Provider, &in.Model.ModelID
			}
			if _, err := s.Config.UpdateAgent(ctx, a.ID, p); err != nil {
				return 0, nil, err
			}
			return s.managedAgentNow(ctx, http.StatusOK, a.ID)
		}}, nil
	})
}

// deleteManagedAgent is the Agent API's DELETE /agents/{agentId}: always asked about; never the caller itself.
func (s *Server) deleteManagedAgent(w http.ResponseWriter, r *http.Request) {
	s.runManage(w, r, func(ctx context.Context, c manageCaller) (manageOp, error) {
		a, err := s.managedTarget(ctx, c, r)
		if err == nil && a.ID == c.agent.ID {
			err = apperr.Forbidden("An Agent cannot delete itself (and a Manager cannot remove itself as its project's Manager).")
		}
		if err == nil {
			var busy bool
			if busy, err = s.Store.AgentBusy(ctx, a.ID); err == nil && busy {
				err = apperr.Conflict(apperr.CodeAgentNotIdle, "The Agent is busy; it can be deleted once it is idle.")
			}
		}
		if err != nil {
			return manageOp{}, err
		}
		changes := []executor.ManageChange{{Field: "name", From: str(a.Name)}}
		if a.ProjectID != nil {
			changes = append(changes, executor.ManageChange{Field: "project", From: str(a.ProjectName)})
		}
		m := executor.Manage{Action: "delete_agent", Target: agentTarget(a), Asker: c.asker(), Changes: changes}
		return manageOp{m: m, always: true, write: func(ctx context.Context, _ uuid.UUID) (int, any, error) {
			return http.StatusNoContent, nil, s.Config.DeleteAgent(ctx, a.ID)
		}}, nil
	})
}
