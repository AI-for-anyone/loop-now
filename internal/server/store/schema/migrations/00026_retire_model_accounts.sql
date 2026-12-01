-- +goose Up
-- Pi is installed by the person since 2026-12-01 and runs with its own login, models and settings (its agent directory,
-- ~/.pi/agent), like Claude Code and Codex: the platform keeps no model accounts or keys for any runtime. What it kept
-- can no longer be used, so it is removed: the project model accounts with their keys and logins, the Agents' own model
-- keys and logins, the login operations, the account choices for models, and the models.json text. CLI credentials (gh,
-- gcloud, lark-cli, database connections and the other template CLIs) stay as they are.
-- model_accounts_retired keeps how many were removed: the server logs it once at startup and then empties it.
-- model_auth_versions stays, empty: project_credential_accounts still has a foreign key to it.
CREATE TABLE model_accounts_retired (
    singleton        INTEGER NOT NULL PRIMARY KEY CHECK (singleton = 1),
    project_accounts INTEGER NOT NULL,
    agent_keys       INTEGER NOT NULL,
    agent_logins     INTEGER NOT NULL,
    models_json      INTEGER NOT NULL
) STRICT;
-- A database that had none of them (a new install) gets no row, so nothing is logged.
INSERT INTO model_accounts_retired (singleton, project_accounts, agent_keys, agent_logins, models_json)
    SELECT 1, a, k, l, m FROM (SELECT
        (SELECT count(*) FROM project_credential_accounts WHERE purpose = 'model' AND deleted_at IS NULL) AS a,
        (SELECT count(*) FROM agent_credentials WHERE purpose = 'model') AS k,
        (SELECT count(*) FROM agent_model_auth WHERE version_id IS NOT NULL) AS l,
        (SELECT count(*) FROM model_settings WHERE replace(replace(replace(models_json, ' ', ''), char(10), ''), char(9), '') NOT IN ('', '{"providers":{}}')) AS m)
    WHERE a + k + l + m > 0;

UPDATE project_credential_accounts SET current_model_version_id = NULL WHERE current_model_version_id IS NOT NULL;
DELETE FROM agent_credential_selections WHERE purpose = 'model';
DELETE FROM credential_pending_wipes WHERE account_id IN (SELECT id FROM project_credential_accounts WHERE purpose = 'model');
DROP TABLE project_model_legacy_bindings;
DROP TABLE project_model_auth_operations;
DROP TABLE agent_model_auth;
DROP TABLE model_auth_operations;
DROP TABLE agent_model_legacy_cleared;
DELETE FROM model_auth_versions;
DELETE FROM project_credential_accounts WHERE purpose = 'model';
DELETE FROM agent_credentials WHERE purpose = 'model';
DROP TABLE model_settings;

-- Task snapshots (the bytes of JSON text) lose the model binding, the copied model key and the models.json fragment:
-- every step runs with its runtime's own login. snapshot_sha is the frozen capture identity and does not change.
UPDATE task_instances
    SET snapshot = CAST(json_remove(CAST(snapshot AS TEXT), '$.credentials.modelAuth', '$.credentials.model', '$.configuration.modelsJson') AS BLOB)
    WHERE json_valid(CAST(snapshot AS TEXT))
        AND (json_type(CAST(snapshot AS TEXT), '$.credentials.modelAuth') IS NOT NULL
            OR json_type(CAST(snapshot AS TEXT), '$.credentials.model') IS NOT NULL
            OR json_type(CAST(snapshot AS TEXT), '$.configuration.modelsJson') IS NOT NULL);
