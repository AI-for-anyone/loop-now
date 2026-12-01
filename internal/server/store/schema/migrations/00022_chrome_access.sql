-- +goose Up
-- agents.chrome_access: the Agent may use the person's own Chrome through the Claude in Chrome extension (Claude Code
-- only); off for every Agent that exists, as before.
ALTER TABLE agents ADD COLUMN chrome_access INTEGER NOT NULL DEFAULT 0 CHECK (chrome_access IN (0, 1));

-- +goose Down
ALTER TABLE agents DROP COLUMN chrome_access;
