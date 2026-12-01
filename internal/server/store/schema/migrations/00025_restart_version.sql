-- +goose Up
-- agents.restart_version: the config version of the Agent's last change that needs its runtime process restarted.
-- A change of only the model, the thinking level or the service tier moves config_version but not this one, so a live
-- process can switch to it instead of restarting. Every change before this version needed a restart.
ALTER TABLE agents ADD COLUMN restart_version INTEGER NOT NULL DEFAULT 1;
UPDATE agents SET restart_version = config_version;

-- +goose Down
ALTER TABLE agents DROP COLUMN restart_version;
