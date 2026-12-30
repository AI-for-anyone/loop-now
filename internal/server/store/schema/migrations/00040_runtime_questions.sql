-- A form requested by a runtime can wait in any permission mode. Rebuild the table as in migration 30 to
-- extend the kind constraint, keeping the form and the answer as JSON beside the existing Inbox link.

-- +goose NO TRANSACTION

-- +goose Up
PRAGMA foreign_keys = OFF;
BEGIN IMMEDIATE;
CREATE TABLE permission_requests_new (
    id                   TEXT NOT NULL,
    agent_id             TEXT NOT NULL,
    run_id               TEXT,
    task_turn_id         TEXT,
    task_id              TEXT,
    node_run_id          TEXT,
    runtime              TEXT NOT NULL,
    kind                 TEXT NOT NULL CHECK (kind IN ('command', 'file_change', 'tool', 'network', 'other', 'manage', 'question')),
    title                TEXT NOT NULL,
    detail               TEXT,
    created_at           INTEGER NOT NULL DEFAULT (now()),
    state                TEXT NOT NULL DEFAULT 'pending' CHECK (state IN ('pending', 'approved', 'rejected', 'cancelled')),
    answered_at          INTEGER,
    reason               TEXT,
    question_message_id  TEXT,
    browser              TEXT CHECK (browser IS NULL OR json_valid(browser)),
    manage               TEXT CHECK (manage IS NULL OR json_valid(manage)),
    answered_via         TEXT CHECK (answered_via IN ('this_computer', 'remote', 'inbox', 'full_mode')),
    question             TEXT CHECK (question IS NULL OR json_valid(question)),
    question_answer      TEXT CHECK (question_answer IS NULL OR json_valid(question_answer)),
    CONSTRAINT permission_requests_pkey PRIMARY KEY (id),
    CONSTRAINT permission_requests_agent_id_fkey FOREIGN KEY (agent_id) REFERENCES agents(id) ON DELETE CASCADE,
    CONSTRAINT permission_requests_run_id_fkey FOREIGN KEY (run_id) REFERENCES runs(id) ON DELETE CASCADE,
    CONSTRAINT permission_requests_task_turn_id_fkey FOREIGN KEY (task_turn_id) REFERENCES task_turns(id) ON DELETE CASCADE,
    CONSTRAINT permission_requests_question_fkey FOREIGN KEY (question_message_id) REFERENCES inbox_messages(id),
    CONSTRAINT permission_requests_one_owner CHECK ((run_id IS NULL) <> (task_turn_id IS NULL)),
    CONSTRAINT permission_requests_task_check CHECK ((task_turn_id IS NULL) = (task_id IS NULL)),
    CONSTRAINT permission_requests_answered_check CHECK ((state = 'pending') = (answered_at IS NULL)),
    CONSTRAINT permission_requests_manage_check CHECK ((kind = 'manage') = (manage IS NOT NULL)),
    CONSTRAINT permission_requests_runtime_question_check CHECK ((kind = 'question') = (question IS NOT NULL)),
    CONSTRAINT permission_requests_question_answer_check CHECK (question_answer IS NULL OR kind = 'question')
) STRICT;
INSERT INTO permission_requests_new (id, agent_id, run_id, task_turn_id, task_id, node_run_id, runtime, kind, title, detail,
    created_at, state, answered_at, reason, question_message_id, browser, manage, answered_via)
    SELECT id, agent_id, run_id, task_turn_id, task_id, node_run_id, runtime, kind, title, detail, created_at, state,
        answered_at, reason, question_message_id, browser, manage, answered_via FROM permission_requests;
DROP TABLE permission_requests;
ALTER TABLE permission_requests_new RENAME TO permission_requests;
CREATE INDEX permission_requests_pending ON permission_requests (agent_id, created_at) WHERE (state = 'pending');
CREATE INDEX permission_requests_by_run ON permission_requests (run_id, created_at) WHERE (run_id IS NOT NULL);
CREATE INDEX permission_requests_by_turn ON permission_requests (task_turn_id, created_at) WHERE (task_turn_id IS NOT NULL);
CREATE INDEX permission_requests_by_node ON permission_requests (node_run_id, created_at) WHERE (node_run_id IS NOT NULL AND state = 'pending');
CREATE UNIQUE INDEX permission_requests_question ON permission_requests (question_message_id) WHERE (question_message_id IS NOT NULL);
COMMIT;
PRAGMA foreign_keys = ON;

-- +goose Down
PRAGMA foreign_keys = OFF;
BEGIN IMMEDIATE;
CREATE TABLE permission_requests_old (
    id                   TEXT NOT NULL,
    agent_id             TEXT NOT NULL,
    run_id               TEXT,
    task_turn_id         TEXT,
    task_id              TEXT,
    node_run_id          TEXT,
    runtime              TEXT NOT NULL,
    kind                 TEXT NOT NULL CHECK (kind IN ('command', 'file_change', 'tool', 'network', 'other', 'manage')),
    title                TEXT NOT NULL,
    detail               TEXT,
    created_at           INTEGER NOT NULL DEFAULT (now()),
    state                TEXT NOT NULL DEFAULT 'pending' CHECK (state IN ('pending', 'approved', 'rejected', 'cancelled')),
    answered_at          INTEGER,
    reason               TEXT,
    question_message_id  TEXT,
    browser              TEXT CHECK (browser IS NULL OR json_valid(browser)),
    manage               TEXT CHECK (manage IS NULL OR json_valid(manage)),
    answered_via         TEXT CHECK (answered_via IN ('this_computer', 'remote', 'inbox', 'full_mode')),
    CONSTRAINT permission_requests_pkey PRIMARY KEY (id),
    CONSTRAINT permission_requests_agent_id_fkey FOREIGN KEY (agent_id) REFERENCES agents(id) ON DELETE CASCADE,
    CONSTRAINT permission_requests_run_id_fkey FOREIGN KEY (run_id) REFERENCES runs(id) ON DELETE CASCADE,
    CONSTRAINT permission_requests_task_turn_id_fkey FOREIGN KEY (task_turn_id) REFERENCES task_turns(id) ON DELETE CASCADE,
    CONSTRAINT permission_requests_question_fkey FOREIGN KEY (question_message_id) REFERENCES inbox_messages(id),
    CONSTRAINT permission_requests_one_owner CHECK ((run_id IS NULL) <> (task_turn_id IS NULL)),
    CONSTRAINT permission_requests_task_check CHECK ((task_turn_id IS NULL) = (task_id IS NULL)),
    CONSTRAINT permission_requests_answered_check CHECK ((state = 'pending') = (answered_at IS NULL)),
    CONSTRAINT permission_requests_manage_check CHECK ((kind = 'manage') = (manage IS NOT NULL))
) STRICT;
INSERT INTO permission_requests_old (id, agent_id, run_id, task_turn_id, task_id, node_run_id, runtime, kind, title, detail,
    created_at, state, answered_at, reason, question_message_id, browser, manage, answered_via)
    SELECT id, agent_id, run_id, task_turn_id, task_id, node_run_id, runtime, kind, title, detail, created_at, state,
        answered_at, reason, question_message_id, browser, manage, answered_via FROM permission_requests WHERE kind <> 'question';
DROP TABLE permission_requests;
ALTER TABLE permission_requests_old RENAME TO permission_requests;
CREATE INDEX permission_requests_pending ON permission_requests (agent_id, created_at) WHERE (state = 'pending');
CREATE INDEX permission_requests_by_run ON permission_requests (run_id, created_at) WHERE (run_id IS NOT NULL);
CREATE INDEX permission_requests_by_turn ON permission_requests (task_turn_id, created_at) WHERE (task_turn_id IS NOT NULL);
CREATE INDEX permission_requests_by_node ON permission_requests (node_run_id, created_at) WHERE (node_run_id IS NOT NULL AND state = 'pending');
CREATE UNIQUE INDEX permission_requests_question ON permission_requests (question_message_id) WHERE (question_message_id IS NOT NULL);
COMMIT;
PRAGMA foreign_keys = ON;
