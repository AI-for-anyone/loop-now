-- The drawing that was shown beside the conversation when the person sent a message: kept with the message, as it may
-- wait in the queue. shown_drawing_seen: the Agent got the message in a turn that would have said which drawing is
-- shown, so the next one need not say the same again. A drawing that is deleted later stays named here.

-- +goose Up
ALTER TABLE conversation_messages ADD COLUMN shown_drawing_id TEXT;
ALTER TABLE conversation_messages ADD COLUMN shown_drawing_seen INTEGER NOT NULL DEFAULT 0 CHECK (shown_drawing_seen IN (0, 1));
ALTER TABLE task_node_inbox_messages ADD COLUMN shown_drawing_id TEXT;
ALTER TABLE task_node_inbox_messages ADD COLUMN shown_drawing_seen INTEGER NOT NULL DEFAULT 0 CHECK (shown_drawing_seen IN (0, 1));

-- The drawing's revision after an Agent's last change of it: what others change later is marked when it reads it.
-- drawing_elements does not say that, as it has only the last change of each element.
CREATE TABLE drawing_agents (
    drawing_id     TEXT NOT NULL,
    agent_id       TEXT NOT NULL,
    revision       INTEGER NOT NULL,
    CONSTRAINT drawing_agents_pkey PRIMARY KEY (drawing_id, agent_id),
    CONSTRAINT drawing_agents_drawing_id_fkey FOREIGN KEY (drawing_id) REFERENCES drawings(id) ON DELETE CASCADE
) STRICT;

-- +goose Down
DROP TABLE drawing_agents;
ALTER TABLE task_node_inbox_messages DROP COLUMN shown_drawing_seen;
ALTER TABLE task_node_inbox_messages DROP COLUMN shown_drawing_id;
ALTER TABLE conversation_messages DROP COLUMN shown_drawing_seen;
ALTER TABLE conversation_messages DROP COLUMN shown_drawing_id;
