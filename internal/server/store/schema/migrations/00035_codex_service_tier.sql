-- agents.service_tier is also the speed of an Agent on the Codex CLI (provider codex-cli), not only on Pi's openai-codex.
-- NULL there means as in the person's own Codex settings. Every row fits the wider rule already.

-- +goose Up
ALTER TABLE agents DROP CONSTRAINT agents_check;
ALTER TABLE agents ADD CONSTRAINT agents_check CHECK (((service_tier IS NULL) OR (model_provider IN ('openai-codex', 'codex-cli'))));

-- +goose Down
UPDATE agents SET service_tier = NULL WHERE model_provider = 'codex-cli';
ALTER TABLE agents DROP CONSTRAINT agents_check;
ALTER TABLE agents ADD CONSTRAINT agents_check CHECK (((service_tier IS NULL) OR (model_provider = 'openai-codex')));
