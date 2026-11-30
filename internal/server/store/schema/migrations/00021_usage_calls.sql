-- +goose Up
-- How many model calls a usage record covers (calls) and the sum of the context each of them was sent (call_context:
-- input including cache reads and writes, per call), so the stats page can average context per model call. Pi and Codex
-- record one row per call; Claude Code and Grok record one row per turn (per model), summed over its calls, and say
-- how many calls there were; Antigravity says nothing per call. Rows written before have neither: their call count is
-- unknown, so they stay out of the per-call averages; their token counts are unchanged.
ALTER TABLE usage_records ADD COLUMN calls INTEGER CHECK (calls >= 0);
ALTER TABLE usage_records ADD COLUMN call_context INTEGER CHECK (call_context >= 0 AND (calls IS NULL) = (call_context IS NULL));

-- +goose Down
ALTER TABLE usage_records DROP COLUMN call_context;
ALTER TABLE usage_records DROP COLUMN calls;
