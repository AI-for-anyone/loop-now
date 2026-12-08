-- +goose Up
-- model_calls: the model calls of a reply as the runtime's CLI reports them, for the line under the message box and the
-- run record: when each began, gave its first output and ended, and its token counts. A figure the CLI does not give
-- is NULL (never estimated). A row belongs to a run of a regular Agent or to a task turn, numbered from 1 in it (seq);
-- a call is written when it starts giving output and again when it ends. provider and model_id are the model the reply
-- was sent with (its selection), whose context window the model list gives when the CLI states none.
CREATE TABLE model_calls (
    id              TEXT NOT NULL,
    agent_id        TEXT NOT NULL,
    run_id          TEXT,
    task_turn_id    TEXT,
    seq             INTEGER NOT NULL CHECK (seq >= 1),
    provider        TEXT,
    model_id        TEXT,
    started_at      INTEGER,
    first_token_at  INTEGER,
    ended_at        INTEGER,
    input           INTEGER CHECK (input >= 0),
    cache_read      INTEGER CHECK (cache_read >= 0),
    cache_write     INTEGER CHECK (cache_write >= 0),
    output          INTEGER CHECK (output >= 0),
    context         INTEGER CHECK (context >= 0),
    context_window  INTEGER CHECK (context_window >= 0),
    updated_at      INTEGER NOT NULL DEFAULT (now()),
    CONSTRAINT model_calls_pkey PRIMARY KEY (id),
    CONSTRAINT model_calls_agent_id_fkey FOREIGN KEY (agent_id) REFERENCES agents(id) ON DELETE CASCADE,
    CONSTRAINT model_calls_run_id_fkey FOREIGN KEY (run_id) REFERENCES runs(id) ON DELETE CASCADE,
    CONSTRAINT model_calls_task_turn_id_fkey FOREIGN KEY (task_turn_id) REFERENCES task_turns(id) ON DELETE CASCADE,
    CONSTRAINT model_calls_one_owner CHECK ((run_id IS NULL) <> (task_turn_id IS NULL))
) STRICT;
CREATE UNIQUE INDEX model_calls_by_run ON model_calls (run_id, seq) WHERE (run_id IS NOT NULL);
CREATE UNIQUE INDEX model_calls_by_turn ON model_calls (task_turn_id, seq) WHERE (task_turn_id IS NOT NULL);
CREATE INDEX model_calls_by_agent ON model_calls (agent_id, run_id) WHERE (run_id IS NOT NULL);

-- +goose Down
DROP TABLE model_calls;
