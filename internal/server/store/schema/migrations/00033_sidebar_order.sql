-- +goose Up
-- The order the person gives the projects of an organization and the Agents of a project (or of the platform) in the
-- console's sidebar: lists sort by sort_order, smallest first. A new project or Agent takes the place after the last
-- one of its list; deleting one leaves the others where they are. The rows that exist get the order their lists had
-- until now, so nothing moves on upgrade: projects the default project first and then by name, Agents by creation time.
ALTER TABLE projects ADD COLUMN sort_order INTEGER;
ALTER TABLE agents ADD COLUMN sort_order INTEGER;

UPDATE projects SET sort_order = n.position
FROM (SELECT id, row_number() OVER (PARTITION BY organization_id
        ORDER BY deleted_at IS NOT NULL, is_default DESC, name COLLATE NOCASE, name, id) AS position FROM projects) AS n
WHERE n.id = projects.id;

UPDATE agents SET sort_order = n.position
FROM (SELECT id, row_number() OVER (PARTITION BY project_id ORDER BY deleted_at IS NOT NULL, created_at, id) AS position FROM agents) AS n
WHERE n.id = agents.id;

-- +goose Down
ALTER TABLE agents DROP COLUMN sort_order;
ALTER TABLE projects DROP COLUMN sort_order;
