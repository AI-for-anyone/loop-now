-- +goose Up
-- tool_images: the images Loop Now kept of a tool call (Loop Now's browser screenshots), shown with the call in the run
-- record (TimelineTool.images). A row belongs to a run of a regular Agent or to a task turn, with the CLI's id of the
-- call; the bytes are a blob.
CREATE TABLE tool_images (
    id            TEXT NOT NULL,
    run_id        TEXT,
    task_turn_id  TEXT,
    tool_call_id  TEXT NOT NULL CHECK (tool_call_id <> ''),
    blob_sha256   TEXT NOT NULL,
    mime_type     TEXT NOT NULL CHECK (mime_type IN ('image/jpeg', 'image/png')),
    width         INTEGER,
    height        INTEGER,
    created_at    INTEGER NOT NULL DEFAULT (now()),
    CONSTRAINT tool_images_pkey PRIMARY KEY (id),
    CONSTRAINT tool_images_run_id_fkey FOREIGN KEY (run_id) REFERENCES runs(id) ON DELETE CASCADE,
    CONSTRAINT tool_images_task_turn_id_fkey FOREIGN KEY (task_turn_id) REFERENCES task_turns(id) ON DELETE CASCADE,
    CONSTRAINT tool_images_blob_sha256_fkey FOREIGN KEY (blob_sha256) REFERENCES blobs(sha256),
    CONSTRAINT tool_images_one_owner CHECK ((run_id IS NULL) <> (task_turn_id IS NULL))
) STRICT;
CREATE INDEX tool_images_by_run ON tool_images (run_id, created_at) WHERE (run_id IS NOT NULL);
CREATE INDEX tool_images_by_turn ON tool_images (task_turn_id, created_at) WHERE (task_turn_id IS NOT NULL);

-- +goose Down
DROP TABLE tool_images;
