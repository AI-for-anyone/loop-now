package store

import (
	"context"
	"time"

	"github.com/google/uuid"

	"loop-now/internal/server/db"
)

// BrowserSiteGrant is a site an Agent may act on in the person's Chrome without being asked ("Allow on this site").
type BrowserSiteGrant struct {
	ID, AgentID uuid.UUID
	AgentName   string
	Site        string
	CreatedAt   time.Time
}

// GrantBrowserSite lets an Agent act on a site without asking; granting a site it already has keeps the first grant.
func (s *Store) GrantBrowserSite(ctx context.Context, agentID uuid.UUID, site string) (BrowserSiteGrant, error) {
	if _, err := s.Pool.Exec(ctx, `INSERT INTO browser_site_grants (id, agent_id, site) VALUES ($1, $2, $3) ON CONFLICT (agent_id, site) DO NOTHING`,
		uuid.Must(uuid.NewV7()), agentID, site); err != nil {
		return BrowserSiteGrant{}, err
	}
	var g BrowserSiteGrant
	err := s.Pool.QueryRow(ctx, `SELECT g.id, g.agent_id, a.name, g.site, g.created_at FROM browser_site_grants g JOIN agents a ON a.id = g.agent_id
		WHERE g.agent_id = $1 AND g.site = $2`, agentID, site).Scan(&g.ID, &g.AgentID, &g.AgentName, &g.Site, &g.CreatedAt)
	return g, err
}

// HasBrowserSiteGrant reports whether an Agent may act on a site without asking.
func (s *Store) HasBrowserSiteGrant(ctx context.Context, agentID uuid.UUID, site string) (bool, error) {
	var ok bool
	err := s.Pool.QueryRow(ctx, `SELECT EXISTS(SELECT 1 FROM browser_site_grants WHERE agent_id = $1 AND site = $2)`, agentID, site).Scan(&ok)
	return ok, err
}

// BrowserSiteGrants lists the grants of Agents that are not deleted, newest first.
func (s *Store) BrowserSiteGrants(ctx context.Context) ([]BrowserSiteGrant, error) {
	rows, err := s.Pool.Query(ctx, `SELECT g.id, g.agent_id, a.name, g.site, g.created_at FROM browser_site_grants g JOIN agents a ON a.id = g.agent_id
		WHERE a.deleted_at IS NULL ORDER BY g.created_at DESC, g.id DESC`)
	if err != nil {
		return nil, err
	}
	out, err := db.CollectRows(rows, func(row db.CollectableRow) (BrowserSiteGrant, error) {
		var g BrowserSiteGrant
		err := row.Scan(&g.ID, &g.AgentID, &g.AgentName, &g.Site, &g.CreatedAt)
		return g, err
	})
	if out == nil {
		out = []BrowserSiteGrant{}
	}
	return out, err
}

// RevokeBrowserSiteGrant removes a grant; NotFound when there is none.
func (s *Store) RevokeBrowserSiteGrant(ctx context.Context, id uuid.UUID) error {
	tag, err := s.Pool.Exec(ctx, `DELETE FROM browser_site_grants WHERE id = $1`, id)
	if err != nil {
		return err
	}
	if tag.RowsAffected() == 0 {
		return notFoundIfNoRows(db.ErrNoRows, "Site grant")
	}
	return nil
}

// ChromeAgent is an Agent whose chromeAccess is on.
type ChromeAgent struct {
	ID            uuid.UUID
	ProjectID     *uuid.UUID
	ProjectName   string
	Name          string
	ModelProvider string
}

// ChromeAgents lists the Agents that are not deleted and have chromeAccess on, by project name then Agent name.
func (s *Store) ChromeAgents(ctx context.Context) ([]ChromeAgent, error) {
	rows, err := s.Pool.Query(ctx, `SELECT a.id, a.project_id, coalesce(p.name, ''), a.name, a.model_provider FROM agents a
		LEFT JOIN projects p ON p.id = a.project_id WHERE a.chrome_access = 1 AND a.deleted_at IS NULL ORDER BY coalesce(p.name, ''), a.name, a.id`)
	if err != nil {
		return nil, err
	}
	out, err := db.CollectRows(rows, func(row db.CollectableRow) (ChromeAgent, error) {
		var a ChromeAgent
		err := row.Scan(&a.ID, &a.ProjectID, &a.ProjectName, &a.Name, &a.ModelProvider)
		return a, err
	})
	if out == nil {
		out = []ChromeAgent{}
	}
	return out, err
}

// BrowserOwner is who a browser tab belongs to: an Agent's chat, or a task step instance of it.
type BrowserOwner struct {
	AgentID    uuid.UUID
	AgentName  string
	TaskID     *uuid.UUID
	TaskNumber *int64
	// Live: the Agent is not deleted and, for a task instance, its task has not ended; tabs of an owner that is not
	// live are closed.
	Live bool
}

// BrowserOwner finds the owner of a running instance: a task instance (its Agent and task) or a regular Agent.
// NotFound when it is neither.
func (s *Store) BrowserOwner(ctx context.Context, instance uuid.UUID) (BrowserOwner, error) {
	var o BrowserOwner
	var task uuid.UUID
	var number int64
	var ended, deleted bool
	err := s.Pool.QueryRow(ctx, `SELECT i.agent_id, coalesce(a.name, i.agent_name), i.task_id, t.number, t.ended_at IS NOT NULL OR i.retired = 1,
			a.id IS NULL OR a.deleted_at IS NOT NULL
		FROM task_instances i JOIN task_records t ON t.id = i.task_id LEFT JOIN agents a ON a.id = i.agent_id WHERE i.id = $1`, instance).
		Scan(&o.AgentID, &o.AgentName, &task, &number, &ended, &deleted)
	if err == nil {
		o.TaskID, o.TaskNumber, o.Live = &task, &number, !ended && !deleted
		return o, nil
	}
	if !IsNotFound(notFoundIfNoRows(err, "Task instance")) {
		return o, err
	}
	err = s.Pool.QueryRow(ctx, `SELECT id, name, deleted_at IS NOT NULL FROM agents WHERE id = $1`, instance).Scan(&o.AgentID, &o.AgentName, &deleted)
	if err != nil {
		return o, notFoundIfNoRows(err, "Agent")
	}
	o.Live = !deleted
	return o, nil
}
