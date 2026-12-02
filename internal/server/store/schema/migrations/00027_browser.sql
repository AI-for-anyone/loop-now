-- +goose Up
-- Loop Now's browser extension (Agent.chromeAccess now means Loop Now's own extension, for Claude Code and Codex):
-- a permission request about a browser action keeps what it does and on which site (permission_requests.browser, JSON
-- {action, target, site, pageTitle}), and browser_site_grants keeps the sites an Agent may act on without asking
-- ("Allow on this site"), one row per Agent and site, for its chat and its task steps alike.
ALTER TABLE permission_requests ADD COLUMN browser TEXT CHECK (browser IS NULL OR json_valid(browser));

CREATE TABLE browser_site_grants (
    id          TEXT NOT NULL,
    agent_id    TEXT NOT NULL,
    site        TEXT NOT NULL CHECK (site <> ''),
    created_at  INTEGER NOT NULL DEFAULT (now()),
    CONSTRAINT browser_site_grants_pkey PRIMARY KEY (id),
    CONSTRAINT browser_site_grants_agent_id_fkey FOREIGN KEY (agent_id) REFERENCES agents(id) ON DELETE CASCADE
) STRICT;
CREATE UNIQUE INDEX browser_site_grants_agent_site ON browser_site_grants (agent_id, site);

-- +goose Down
DROP TABLE browser_site_grants;
ALTER TABLE permission_requests DROP COLUMN browser;
