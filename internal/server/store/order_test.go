package store_test

import (
	"slices"
	"testing"

	"github.com/google/uuid"

	"loop-now/internal/server/apperr"
	"loop-now/internal/server/store"
)

func (e *projEnv) projectIDs() []uuid.UUID {
	e.t.Helper()
	ps, err := e.s.ListProjects(e.ctx, e.dc.Organization.ID)
	if err != nil {
		e.t.Fatal(err)
	}
	ids := make([]uuid.UUID, len(ps))
	for i, p := range ps {
		ids[i] = p.ID
	}
	return ids
}

func (e *projEnv) agentIDs(scope store.Scope) []uuid.UUID {
	e.t.Helper()
	items, err := e.s.ListAgents(e.ctx, scope)
	if err != nil {
		e.t.Fatal(err)
	}
	ids := make([]uuid.UUID, len(items))
	for i, it := range items {
		ids[i] = it.ID
	}
	return ids
}

func wantOrder(t *testing.T, what string, got, want []uuid.UUID) {
	t.Helper()
	if !slices.Equal(got, want) {
		t.Fatalf("%s: got %v, want %v", what, got, want)
	}
}

// TestProjectOrder: projects keep the order set for them; a new one comes last whatever its name; a list that is not
// exactly the current projects changes nothing.
func TestProjectOrder(t *testing.T) {
	e := newProjEnv(t)
	def := e.dc.Project.ID
	zeta, alpha, mid := e.project("Zeta"), e.project("Alpha"), e.project("Mid")
	wantOrder(t, "new projects come last, not by name", e.projectIDs(), []uuid.UUID{def, zeta.ID, alpha.ID, mid.ID})

	order := []uuid.UUID{mid.ID, def, alpha.ID, zeta.ID}
	if err := e.s.SetProjectOrder(e.ctx, e.dc.Organization.ID, order); err != nil {
		t.Fatal(err)
	}
	wantOrder(t, "set order (the default project moves too)", e.projectIDs(), order)

	for name, ids := range map[string][]uuid.UUID{
		"one missing":  {mid.ID, def, alpha.ID},
		"one unknown":  {mid.ID, def, alpha.ID, zeta.ID, uuid.Must(uuid.NewV7())},
		"one replaced": {mid.ID, def, alpha.ID, uuid.Must(uuid.NewV7())},
		"empty":        {},
	} {
		wantErrCode(t, e.s.SetProjectOrder(e.ctx, e.dc.Organization.ID, ids), apperr.CodePreconditionFailed)
		wantOrder(t, name+" changes nothing", e.projectIDs(), order)
	}
	wantErrCode(t, e.s.SetProjectOrder(e.ctx, e.dc.Organization.ID, []uuid.UUID{mid.ID, def, alpha.ID, alpha.ID}), apperr.CodeValidationFailed)

	// Deleting one keeps the others in place; a list still naming it is out of date; a new project comes last.
	if _, err := e.s.DeleteProject(e.ctx, alpha.ID); err != nil {
		t.Fatal(err)
	}
	wantOrder(t, "after a delete", e.projectIDs(), []uuid.UUID{mid.ID, def, zeta.ID})
	wantErrCode(t, e.s.SetProjectOrder(e.ctx, e.dc.Organization.ID, order), apperr.CodePreconditionFailed)
	beta := e.project("Beta")
	wantOrder(t, "a new project after a reorder", e.projectIDs(), []uuid.UUID{mid.ID, def, zeta.ID, beta.ID})
}

// TestAgentOrder: Agents keep the order set for them within their project (or the platform); they cannot be ordered
// into another list; the overview lists them project by project in the projects' order, platform Agents last.
func TestAgentOrder(t *testing.T) {
	e := newProjEnv(t)
	other := e.project("Other")
	in := store.ProjectScope(e.dc.Project.ID)
	a1, a2, a3 := e.agent(in, "A1"), e.agent(in, "A2"), e.agent(in, "A3")
	o1, o2 := e.agent(store.ProjectScope(other.ID), "O1"), e.agent(store.ProjectScope(other.ID), "O2")
	p1, p2 := e.agent(store.PlatformScope(), "P1"), e.agent(store.PlatformScope(), "P2")
	wantOrder(t, "by creation at first", e.agentIDs(in), []uuid.UUID{a1.ID, a2.ID, a3.ID})

	if err := e.s.SetAgentOrder(e.ctx, in, []uuid.UUID{a3.ID, a1.ID, a2.ID}); err != nil {
		t.Fatal(err)
	}
	wantOrder(t, "set order", e.agentIDs(in), []uuid.UUID{a3.ID, a1.ID, a2.ID})
	wantOrder(t, "the other project is untouched", e.agentIDs(store.ProjectScope(other.ID)), []uuid.UUID{o1.ID, o2.ID})

	// An Agent of another project, or of the platform, is not part of the list.
	wantErrCode(t, e.s.SetAgentOrder(e.ctx, in, []uuid.UUID{a3.ID, a1.ID, a2.ID, o1.ID}), apperr.CodePreconditionFailed)
	wantErrCode(t, e.s.SetAgentOrder(e.ctx, in, []uuid.UUID{a3.ID, a1.ID, p1.ID}), apperr.CodePreconditionFailed)
	wantErrCode(t, e.s.SetAgentOrder(e.ctx, in, []uuid.UUID{a3.ID, a1.ID, a1.ID}), apperr.CodeValidationFailed)
	wantOrder(t, "refused lists change nothing", e.agentIDs(in), []uuid.UUID{a3.ID, a1.ID, a2.ID})

	if err := e.s.SetAgentOrder(e.ctx, store.PlatformScope(), []uuid.UUID{p2.ID, p1.ID}); err != nil {
		t.Fatal(err)
	}
	wantOrder(t, "platform order", e.agentIDs(store.PlatformScope()), []uuid.UUID{p2.ID, p1.ID})

	a4 := e.agent(in, "A4")
	wantOrder(t, "a new Agent comes last", e.agentIDs(in), []uuid.UUID{a3.ID, a1.ID, a2.ID, a4.ID})
	if err := e.s.SoftDeleteAgent(e.ctx, a1.ID); err != nil {
		t.Fatal(err)
	}
	wantOrder(t, "after a delete", e.agentIDs(in), []uuid.UUID{a3.ID, a2.ID, a4.ID})

	// The overview follows the sidebar: projects in their order, platform Agents last.
	if err := e.s.SetProjectOrder(e.ctx, e.dc.Organization.ID, []uuid.UUID{other.ID, e.dc.Project.ID}); err != nil {
		t.Fatal(err)
	}
	all, err := e.s.ListAgentsFiltered(e.ctx, store.ScopeFilter{})
	if err != nil {
		t.Fatal(err)
	}
	got := make([]uuid.UUID, len(all))
	for i, it := range all {
		got[i] = it.ID
	}
	wantOrder(t, "overview", got, []uuid.UUID{o1.ID, o2.ID, a3.ID, a2.ID, a4.ID, p2.ID, p1.ID})

	if _, err := e.s.DeleteProject(e.ctx, other.ID); err != nil {
		t.Fatal(err)
	}
	wantErrCode(t, e.s.SetAgentOrder(e.ctx, store.ProjectScope(other.ID), []uuid.UUID{}), apperr.CodeNotFound)
}

// TestProjectFirstAgents: a project names its first three Agents in the order the person gave them, wherever it is read;
// deleted Agents and the platform's are not among them.
func TestProjectFirstAgents(t *testing.T) {
	e := newProjEnv(t)
	p, other := e.project("Zeta"), e.project("Alpha")
	want := func(what string, ids ...uuid.UUID) {
		t.Helper()
		got, err := e.s.GetProject(e.ctx, p.ID)
		if err != nil {
			t.Fatal(err)
		}
		if got.FirstAgentIDs == nil {
			t.Fatalf("%s: nil, want a list", what)
		}
		wantOrder(t, what, got.FirstAgentIDs, ids)
		all, err := e.s.ListProjects(e.ctx, e.dc.Organization.ID)
		if err != nil {
			t.Fatal(err)
		}
		for _, listed := range all {
			if listed.ID == p.ID {
				wantOrder(t, what+" (list)", listed.FirstAgentIDs, ids)
			}
		}
	}
	want("no Agents")
	scope := store.ProjectScope(p.ID)
	a, b := e.agent(scope, "a"), e.agent(scope, "b")
	e.agent(store.ProjectScope(other.ID), "elsewhere")
	e.agent(store.PlatformScope(), "platform")
	want("two Agents", a.ID, b.ID)
	c, d := e.agent(scope, "c"), e.agent(scope, "d")
	want("three of four", a.ID, b.ID, c.ID)
	if err := e.s.SetAgentOrder(e.ctx, scope, []uuid.UUID{d.ID, c.ID, a.ID, b.ID}); err != nil {
		t.Fatal(err)
	}
	want("the person's order", d.ID, c.ID, a.ID)
	if err := e.s.SoftDeleteAgent(e.ctx, c.ID); err != nil {
		t.Fatal(err)
	}
	want("one deleted", d.ID, a.ID, b.ID)
}
