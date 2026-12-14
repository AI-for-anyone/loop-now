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

-- +goose Down
DROP INDEX ev.run_tool_events_by_time;
DROP INDEX ev.lifecycle_events_by_time;
DROP INDEX ev.lifecycle_events_by_turn;
DROP INDEX task_turns_task;
DROP INDEX usage_records_by_turn;
