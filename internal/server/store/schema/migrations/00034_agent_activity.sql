-- +goose Up
-- The last reply of an Agent's conversation and how far the person has seen it, for the one line lists show of it. The
-- lists are read every few seconds by every open console, so this is one small row per Agent instead of a search in its
-- runs. A row is written when a reply ends, or when the person sees a conversation before any reply ended (run_id and
-- state are then NULL).
-- text is the beginning of the reply, or of the reason it failed, as it was written; the line is made from it when read.
-- reply_seq and seen_seq are places in the conversation (conversation_messages.seq): the reply's, and the newest one the
-- person has seen; a reply after it is unseen.
CREATE TABLE agent_activity (
    agent_id   TEXT NOT NULL,
    run_id     TEXT,
    state      TEXT,
    ended_at   INTEGER,
    text       TEXT,
    reply_seq  INTEGER NOT NULL DEFAULT 0,
    seen_seq   INTEGER NOT NULL DEFAULT 0,
    CONSTRAINT agent_activity_pkey PRIMARY KEY (agent_id),
    CONSTRAINT agent_activity_agent_id_fkey FOREIGN KEY (agent_id) REFERENCES agents(id) ON DELETE CASCADE,
    CONSTRAINT agent_activity_run_id_fkey FOREIGN KEY (run_id) REFERENCES runs(id) ON DELETE CASCADE,
    CONSTRAINT agent_activity_state_check CHECK (state IN ('failed', 'done')),
    CONSTRAINT agent_activity_whole CHECK ((run_id IS NULL) = (state IS NULL) AND (run_id IS NULL) = (ended_at IS NULL))
) STRICT;

-- The last reply of every Agent, already seen: an upgrade marks nothing as new. Turns that never ran are no replies,
-- and /compact has no messages.
INSERT INTO agent_activity (agent_id, run_id, state, ended_at, text, reply_seq, seen_seq)
SELECT m.agent_id, r.id,
       CASE WHEN r.status = 'failed' OR r.end_reason = 'server_restart' THEN 'failed' ELSE 'done' END,
       coalesce(r.ended_at, m.created_at),
       CASE WHEN r.status = 'failed' THEN substr(r.error_message, 1, 2000)
            WHEN r.end_reason = 'server_restart' THEN 'The server restarted before the reply ended.'
            ELSE substr(m.text, 1, 2000) END,
       m.seq, m.seq
FROM agents a
JOIN conversation_messages m ON m.id = (
    SELECT x.id FROM conversation_messages x JOIN runs y ON y.id = x.run_id
    WHERE x.agent_id = a.id AND x.role = 'assistant'
      AND (y.end_reason IS NULL OR y.end_reason NOT IN ('user_cancelled', 'merged_into_interrupt', 'no_pending_messages', 'merged_into_reply', 'sleep_superseded', 'sleep_invalidated'))
    ORDER BY x.seq DESC LIMIT 1)
JOIN runs r ON r.id = m.run_id;

-- The run (or a task's turn) that asked a question; NULL when none did. Questions that are still open get theirs from
-- when they were asked.
ALTER TABLE inbox_questions ADD COLUMN asked_run_id TEXT;

UPDATE inbox_questions SET asked_run_id = (
    SELECT CASE WHEN m.from_runtime_id IS NULL
        THEN (SELECT r.id FROM conversation_messages c JOIN runs r ON r.id = c.run_id
              WHERE c.agent_id = m.from_agent_id AND c.role = 'user' AND r.started_at <= m.created_at AND (r.ended_at IS NULL OR r.ended_at >= m.created_at)
              ORDER BY c.seq DESC LIMIT 1)
        ELSE (SELECT t.id FROM task_turns t
              WHERE t.task_id = (SELECT i.task_id FROM task_instances i WHERE i.id = m.from_runtime_id) AND t.runtime_id = m.from_runtime_id
                AND t.started_at <= m.created_at AND (t.ended_at IS NULL OR t.ended_at >= m.created_at)
              ORDER BY t.started_at DESC LIMIT 1)
        END
    FROM inbox_messages m WHERE m.id = inbox_questions.message_id)
WHERE state = 'open';

-- +goose Down
ALTER TABLE inbox_questions DROP COLUMN asked_run_id;
DROP TABLE agent_activity;
