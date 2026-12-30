-- The avatars chosen for Agents: another of the console's little monsters (face_kind and face_color, the names of
-- web/src/lib/avatar.ts), or a picture (a blob and its type). An Agent without a row has the monster its id gives. Not
-- columns of agents, as an avatar is no setting: choosing one changes neither the Agent's version nor its process. A
-- deleted Agent keeps its row, for its old messages.

-- +goose Up
CREATE TABLE agent_avatars (
    agent_id      TEXT NOT NULL,
    face_kind     TEXT,
    face_color    TEXT,
    blob_sha256   TEXT,
    mime_type     TEXT CHECK (mime_type IN ('image/png', 'image/jpeg', 'image/webp')),
    CONSTRAINT agent_avatars_pkey PRIMARY KEY (agent_id),
    CONSTRAINT agent_avatars_agent_id_fkey FOREIGN KEY (agent_id) REFERENCES agents(id) ON DELETE CASCADE,
    CONSTRAINT agent_avatars_blob_sha256_fkey FOREIGN KEY (blob_sha256) REFERENCES blobs(sha256),
    CONSTRAINT agent_avatars_face_or_picture CHECK (
        (face_kind IS NOT NULL AND face_color IS NOT NULL AND blob_sha256 IS NULL AND mime_type IS NULL)
        OR (face_kind IS NULL AND face_color IS NULL AND blob_sha256 IS NOT NULL AND mime_type IS NOT NULL))
) STRICT;

-- +goose Down
DROP TABLE agent_avatars;
