-- +goose Up
-- Indexes for lookups that read whole tables growing with every reply: the usage and stop checks of a task turn (run
-- when a reply ends, some inside task write transactions), the turns of a task, and the daily pruning of the logs in
-- events.db by time. Each index is built once from the existing rows; the tables they cover are small next to the
-- task events and archives, so building them takes seconds on a large database.
CREATE INDEX usage_records_by_turn ON usage_records (task_turn_id) WHERE (task_turn_id IS NOT NULL);
CREATE INDEX task_turns_task ON task_turns (task_id);
CREATE INDEX ev.lifecycle_events_by_turn ON lifecycle_events (task_turn_id) WHERE (task_turn_id IS NOT NULL);
CREATE INDEX ev.lifecycle_events_by_time ON lifecycle_events (at);
CREATE INDEX ev.run_tool_events_by_time ON run_tool_events (at);

-- task_archives.format: 1 is the archive as JSON with the session base64 inside (every archive kept so far); 2 is gzip
-- of the archive's JSON line followed by the session as it was. Clean-up writes format 2; maintenance rewrites the
-- archives of format 1 one at a time in the background.
ALTER TABLE task_archives ADD COLUMN format INTEGER NOT NULL DEFAULT 1 CHECK (format IN (1, 2));

-- +goose Down
ALTER TABLE task_archives DROP COLUMN format;
DROP INDEX ev.run_tool_events_by_time;
DROP INDEX ev.lifecycle_events_by_time;
DROP INDEX ev.lifecycle_events_by_turn;
DROP INDEX task_turns_task;
DROP INDEX usage_records_by_turn;
