-- +goose Up
-- Plugins have only a platform side since 2026-11-28 (plugins/SPEC.md §0): nothing from a plugin reaches an Agent any
-- more, so per-Agent grants, the model providers plugins registered and Pi extension dialogs go. The subscription
-- logins of plugin providers are removed by the server at startup, which deletes their state folders too.
DROP TABLE agent_plugin_grants;

ALTER TABLE plugin_versions DROP COLUMN providers;
ALTER TABLE plugin_versions DROP COLUMN providers_error;
ALTER TABLE plugin_versions DROP COLUMN provider_state;

-- An extension dialog still open would become an ordinary question whose expiry reminds the Agent; Pi gave up on it
-- when its turn ended, so it expires as a dialog does at the end of a turn.
UPDATE inbox_questions SET state = 'expired', expired_reason = 'run_ended', notice_state = 'skipped'
    WHERE state = 'open' AND message_id IN (SELECT question_message_id FROM extension_dialogs);
DROP TABLE extension_dialogs;

-- Error codes only plugin provider logins had.
UPDATE model_auth_operations SET error_code = 'auth_unavailable' WHERE error_code IN ('plugin_unavailable', 'extension_load_failed');
UPDATE project_model_auth_operations SET error_code = 'auth_unavailable' WHERE error_code IN ('plugin_unavailable', 'extension_load_failed');
