package httpapi

import (
	"context"
	"encoding/json"
	"net/http"
	"slices"
	"strconv"
	"time"

	"github.com/google/uuid"

	"loop-now/internal/server/agentactivity"
	"loop-now/internal/server/agentconfig"
	"loop-now/internal/server/apitypes"
	"loop-now/internal/server/apperr"
	"loop-now/internal/server/auth"
	"loop-now/internal/server/coord"
	"loop-now/internal/server/store"
)

// ---- Projects ----

func (s *Server) listProjects(w http.ResponseWriter, r *http.Request) {
	ps, err := s.Config.ListProjects(r.Context())
	if err != nil {
		s.fail(w, r, err)
		return
	}
	out := apitypes.ProjectList{Projects: make([]apitypes.Project, 0, len(ps))}
	for _, p := range ps {
		out.Projects = append(out.Projects, apitypes.FromProject(p))
	}
	writeJSON(w, http.StatusOK, out)
}

// setProjectOrder puts the projects in the order given (each of them once) and answers with the list in that order.
func (s *Server) setProjectOrder(w http.ResponseWriter, r *http.Request) {
	var in struct {
		ProjectIDs []uuid.UUID `json:"projectIds"`
	}
	if err := readJSON(w, r, jsonLimit, &in); err != nil {
		s.fail(w, r, err)
		return
	}
	if in.ProjectIDs == nil {
		s.fail(w, r, apperr.Invalid("projectIds", "Required. List the ID of every project in the order to show them."))
		return
	}
	if err := s.Config.SetProjectOrder(r.Context(), in.ProjectIDs); err != nil {
		s.fail(w, r, err)
		return
	}
	s.listProjects(w, r)
}

func (s *Server) createProject(w http.ResponseWriter, r *http.Request) {
	var in struct {
		Name   string  `json:"name"`
		Folder *string `json:"folder"`
	}
	if err := readJSON(w, r, jsonLimit, &in); err != nil {
		s.fail(w, r, err)
		return
	}
	var folder string
	if in.Folder != nil {
		// The folder is checked first, so a bad one leaves no project behind.
		f, _, err := s.checkNewProject(r.Context(), in.Name, in.Folder)
		if err != nil {
			s.fail(w, r, err)
			return
		}
		folder = f
	}
	p, err := s.createProjectWithFolder(r.Context(), in.Name, folder)
	if err != nil {
		s.fail(w, r, err)
		return
	}
	writeJSON(w, http.StatusCreated, apitypes.FromProject(p))
}

func (s *Server) getProject(w http.ResponseWriter, r *http.Request) {
	id, err := pathUUID(r, "projectId")
	if err != nil {
		s.fail(w, r, err)
		return
	}
	p, err := s.Store.GetProject(r.Context(), id)
	if err != nil {
		s.fail(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, apitypes.FromProject(p))
}

func (s *Server) updateProject(w http.ResponseWriter, r *http.Request) {
	id, err := pathUUID(r, "projectId")
	if err != nil {
		s.fail(w, r, err)
		return
	}
	var in apitypes.ProjectCreate
	if err := readJSON(w, r, jsonLimit, &in); err != nil {
		s.fail(w, r, err)
		return
	}
	p, err := s.Config.RenameProject(r.Context(), id, in.Name)
	if err != nil {
		s.fail(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, apitypes.FromProject(p))
}

func (s *Server) deleteProject(w http.ResponseWriter, r *http.Request) {
	id, err := pathUUID(r, "projectId")
	if err != nil {
		s.fail(w, r, err)
		return
	}
	if err := s.Config.DeleteProject(r.Context(), id); err != nil {
		s.fail(w, r, err)
		return
	}
	w.WriteHeader(http.StatusNoContent)
}

func (s *Server) setProjectManager(w http.ResponseWriter, r *http.Request) {
	id, err := pathUUID(r, "projectId")
	if err != nil {
		s.fail(w, r, err)
		return
	}
	var in struct {
		AgentID *uuid.UUID `json:"agentId"`
	}
	if err := readJSON(w, r, jsonLimit, &in); err != nil {
		s.fail(w, r, err)
		return
	}
	if in.AgentID == nil {
		s.fail(w, r, apperr.Invalid("agentId", "Required. Give the ID of the Agent to make the project Manager."))
		return
	}
	p, err := s.Config.SetProjectManager(r.Context(), id, *in.AgentID)
	if err != nil {
		s.fail(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, apitypes.FromProject(p))
}

func (s *Server) clearProjectManager(w http.ResponseWriter, r *http.Request) {
	id, err := pathUUID(r, "projectId")
	if err != nil {
		s.fail(w, r, err)
		return
	}
	p, err := s.Config.ClearProjectManager(r.Context(), id)
	if err != nil {
		s.fail(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, apitypes.FromProject(p))
}

// ---- Listing and creating Agents by scope ----

// projectScope parses the project in the path and checks that it is not deleted.
func (s *Server) projectScope(r *http.Request) (store.Scope, error) {
	id, err := pathUUID(r, "projectId")
	if err != nil {
		return store.Scope{}, err
	}
	if _, err := s.Store.GetProject(r.Context(), id); err != nil {
		return store.Scope{}, err
	}
	return store.ProjectScope(id), nil
}

func (s *Server) listProjectAgents(w http.ResponseWriter, r *http.Request) {
	scope, err := s.projectScope(r)
	if err != nil {
		s.fail(w, r, err)
		return
	}
	s.writeAgentList(w, r, scope)
}

func (s *Server) createProjectAgent(w http.ResponseWriter, r *http.Request) {
	id, err := pathUUID(r, "projectId")
	if err != nil {
		s.fail(w, r, err)
		return
	}
	s.createAgentIn(w, r, store.ProjectScope(id))
}

func (s *Server) setProjectAgentOrder(w http.ResponseWriter, r *http.Request) {
	id, err := pathUUID(r, "projectId")
	if err != nil {
		s.fail(w, r, err)
		return
	}
	s.setAgentOrder(w, r, store.ProjectScope(id))
}

func (s *Server) setPlatformAgentOrder(w http.ResponseWriter, r *http.Request) {
	s.setAgentOrder(w, r, store.PlatformScope())
}

// setAgentOrder puts the Agents of a scope in the order given (each of them once) and answers with the list in that
// order.
func (s *Server) setAgentOrder(w http.ResponseWriter, r *http.Request, scope store.Scope) {
	var in struct {
		AgentIDs []uuid.UUID `json:"agentIds"`
	}
	if err := readJSON(w, r, jsonLimit, &in); err != nil {
		s.fail(w, r, err)
		return
	}
	if in.AgentIDs == nil {
		s.fail(w, r, apperr.Invalid("agentIds", "Required. List the ID of every Agent of the list in the order to show them."))
		return
	}
	if err := s.Store.SetAgentOrder(r.Context(), scope, in.AgentIDs); err != nil {
		s.fail(w, r, err)
		return
	}
	s.writeAgentList(w, r, scope)
}

func (s *Server) listPlatformAgents(w http.ResponseWriter, r *http.Request) {
	s.writeAgentList(w, r, store.PlatformScope())
}

func (s *Server) createPlatformAgent(w http.ResponseWriter, r *http.Request) {
	s.createAgentIn(w, r, store.PlatformScope())
}

func (s *Server) writeAgentList(w http.ResponseWriter, r *http.Request, scope store.Scope) {
	items, err := s.Store.ListAgents(r.Context(), scope)
	if err != nil {
		s.fail(w, r, err)
		return
	}
	out, err := s.agentList(r.Context(), items)
	if err != nil {
		s.fail(w, r, err)
		return
	}
	writeJSON(w, http.StatusOK, out)
}

// agentList is the answer that lists the Agents, each with what it does now or did last and its steps in tasks. A plugin
// sees of that what its scopes allow: the words of a run need runs.read, the steps need tasks.read.
func (s *Server) agentList(ctx context.Context, items []store.AgentListItem) (apitypes.AgentList, error) {
	ids := make([]uuid.UUID, len(items))
	for i, it := range items {
		ids[i] = it.ID
	}
	activities, steps, err := s.Store.AgentActivities(ctx, ids)
	if err != nil {
		return apitypes.AgentList{}, err
	}
	p, _ := auth.From(ctx)
	hidden := func(scope string) bool { return p.Kind == auth.KindPlugin && !slices.Contains(p.Scopes, scope) }
	out := apitypes.AgentList{Agents: make([]apitypes.AgentListItem, 0, len(items))}
	for _, it := range items {
		a := activities[it.ID]
		if hidden("runs.read") {
			a.Text = ""
			if a.State == agentactivity.StateBusy {
				a.Kind = "" // it names what the text says
			}
		}
		if hidden("tasks.read") {
			delete(steps, it.ID)
		}
		out.Agents = append(out.Agents, apitypes.FromAgentListItem(it, a, steps[it.ID]))
	}
	return out, nil
}

func (s *Server) createAgentIn(w http.ResponseWriter, r *http.Request, scope store.Scope) {
	var in struct {
		Name          string          `json:"name"`
		ThinkingLevel json.RawMessage `json:"thinkingLevel"`
		ServiceTier   json.RawMessage `json:"serviceTier"`
		Model         *modelInput     `json:"model"`
		Prompt        string          `json:"prompt"`
		// The working folder, the person's own configuration, the permission mode and Chrome; omitted: none, off, the
		// default, off.
		WorkingDirectory *string `json:"workingDirectory"`
		UseLocalConfig   *bool   `json:"useLocalConfig"`
		PermissionMode   *string `json:"permissionMode"`
		ChromeAccess     *bool   `json:"chromeAccess"`
		// Manager: the new Agent becomes its project's Manager too.
		Manager *bool `json:"manager"`
	}
	if err := readJSON(w, r, jsonLimit, &in); err != nil {
		s.fail(w, r, err)
		return
	}
	if in.Model == nil {
		in.Model = &modelInput{}
	}
	manager := in.Manager != nil && *in.Manager
	if manager && scope.Platform {
		s.fail(w, r, apperr.Invalid("manager", "Only an Agent in a project can be its Manager."))
		return
	}
	var thinking *string
	if len(in.ThinkingLevel) > 0 {
		if err := json.Unmarshal(in.ThinkingLevel, &thinking); err != nil {
			s.fail(w, r, apperr.Invalid("thinkingLevel", "Must be a thinking level string or null."))
			return
		}
	}
	var tier *string
	if len(in.ServiceTier) > 0 {
		if err := json.Unmarshal(in.ServiceTier, &tier); err != nil {
			s.fail(w, r, apperr.Invalid("serviceTier", "Must be a service tier string or null."))
			return
		}
	}
	a, err := s.Config.CreateAgentWithSettings(r.Context(), scope, in.Name, in.Model.Provider, in.Model.ModelID, in.Prompt, thinking, tier,
		agentconfig.AgentSettings{WorkingDirectory: in.WorkingDirectory, UseLocalConfig: in.UseLocalConfig, PermissionMode: in.PermissionMode,
			ChromeAccess: in.ChromeAccess, Manager: manager})
	if err != nil {
		s.fail(w, r, err)
		return
	}
	s.writeAgent(w, r, http.StatusCreated, a.ID)
}

// ---- Scope of the overview, usage and anomalies ----

// scopeFilter parses the projectId and platform query parameters: at most one of them; neither means everything;
// projectId must be a project that is not deleted.
func (s *Server) scopeFilter(r *http.Request) (store.ScopeFilter, error) {
	q := r.URL.Query()
	var f store.ScopeFilter
	if v := q.Get("platform"); v != "" {
		b, err := strconv.ParseBool(v)
		if err != nil {
			return f, apperr.Invalid("platform", "Must be true or false.")
		}
		f.Platform = b
	}
	if v := q.Get("projectId"); v != "" {
		id, err := uuid.Parse(v)
		if err != nil {
			return f, apperr.Invalid("projectId", "Must be a valid UUID.")
		}
		if f.Platform {
			return f, apperr.Invalid("projectId", "Give either projectId or platform=true, not both.")
		}
		if _, err := s.Store.GetProject(r.Context(), id); err != nil {
			return f, err
		}
		f.ProjectID = &id
	}
	return f, nil
}

// overviewKeep returns the filter for overview events: keep only events of Agents in scope; keep everything when not
// filtering.
func overviewKeep(f store.ScopeFilter) func(coord.Event) bool {
	if f.ProjectID == nil && !f.Platform {
		return nil
	}
	return func(ev coord.Event) bool {
		var scope struct {
			Scope     string     `json:"scope"`
			ProjectID *uuid.UUID `json:"projectId"`
			Agent     *struct {
				Scope     string     `json:"scope"`
				ProjectID *uuid.UUID `json:"projectId"`
			} `json:"agent"`
		}
		if err := json.Unmarshal(ev.Data, &scope); err != nil {
			return false
		}
		pid := scope.ProjectID
		if scope.Agent != nil {
			pid = scope.Agent.ProjectID
		}
		if f.Platform {
			return pid == nil
		}
		return pid != nil && *pid == *f.ProjectID
	}
}

// readOverview reads overview events (at most 100 per call). It does not filter: the overview stream handler passes
// these events through coordFollow with overviewKeep, so events outside the scope are dropped there and still
// advance the cursor.
func (s *Server) readOverview(ctx context.Context, after string, block time.Duration) ([]coord.Event, error) {
	return s.Coord.ReadOverview(ctx, after, 100, block)
}
