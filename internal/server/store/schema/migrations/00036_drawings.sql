-- +goose Up
-- The drawings of the projects. The drawing itself is an .excalidraw file in the folder "drawings" of the project's
-- context folder; a row gives it an id that stays when the file is renamed, or is gone for a while.
-- file is its name in that folder. revision counts the changes of its content. problem says why the file cannot be
-- opened (NULL: it can). file_size and file_time (nanoseconds since 1970) are the file's when it was last read or
-- written here: another program wrote it when they differ. ahead: the content has newer versions of elements than the
-- file. kept_revision is the revision of the copy kept in the platform's folder (NULL: no copy) and kept_pictures the
-- pictures it needs there. A row with deleted_at is a deleted drawing, or with gone one whose file was removed from
-- outside. Agents' names are copied, so they can still be read when the Agent is deleted.
CREATE TABLE drawings (
    id             TEXT NOT NULL,
    project_id     TEXT NOT NULL,
    file           TEXT NOT NULL,
    created_at     INTEGER NOT NULL,
    updated_at     INTEGER NOT NULL,
    by_kind        TEXT NOT NULL CHECK (by_kind IN ('person', 'agent', 'file')),
    by_agent_id    TEXT,
    by_agent_name  TEXT,
    revision       INTEGER NOT NULL,
    element_count  INTEGER NOT NULL,
    problem        TEXT CHECK (problem IN ('unreadable', 'too_large')),
    file_size      INTEGER NOT NULL,
    file_time      INTEGER NOT NULL,
    ahead          INTEGER NOT NULL DEFAULT 0 CHECK (ahead IN (0, 1)),
    kept_revision  INTEGER,
    kept_pictures  TEXT NOT NULL DEFAULT '[]',
    deleted_at     INTEGER,
    gone           INTEGER NOT NULL DEFAULT 0 CHECK (gone IN (0, 1)),
    CONSTRAINT drawings_pkey PRIMARY KEY (id),
    CONSTRAINT drawings_project_id_fkey FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE,
    CONSTRAINT drawings_gone_check CHECK (gone = 0 OR deleted_at IS NOT NULL)
) STRICT;
CREATE UNIQUE INDEX drawings_file_live ON drawings (project_id, file) WHERE deleted_at IS NULL;
CREATE INDEX drawings_by_file ON drawings (project_id, file);

-- Who changed each element of a drawing last, when, and the drawing's revision after it.
CREATE TABLE drawing_elements (
    drawing_id     TEXT NOT NULL,
    element_id     TEXT NOT NULL,
    by_kind        TEXT NOT NULL CHECK (by_kind IN ('person', 'agent', 'file')),
    by_agent_id    TEXT,
    by_agent_name  TEXT,
    changed_at     INTEGER NOT NULL,
    revision       INTEGER NOT NULL,
    CONSTRAINT drawing_elements_pkey PRIMARY KEY (drawing_id, element_id),
    CONSTRAINT drawing_elements_drawing_id_fkey FOREIGN KEY (drawing_id) REFERENCES drawings(id) ON DELETE CASCADE
) STRICT;

-- The old versions of a drawing; the content is in the platform's folder. updated_at and by_* say when and by whom it
-- was last changed, kept_at when it became an old version.
CREATE TABLE drawing_versions (
    id             TEXT NOT NULL,
    drawing_id     TEXT NOT NULL,
    kept_at        INTEGER NOT NULL,
    updated_at     INTEGER NOT NULL,
    by_kind        TEXT NOT NULL CHECK (by_kind IN ('person', 'agent', 'file')),
    by_agent_id    TEXT,
    by_agent_name  TEXT,
    revision       INTEGER NOT NULL,
    element_count  INTEGER NOT NULL,
    pictures       TEXT NOT NULL DEFAULT '[]',
    CONSTRAINT drawing_versions_pkey PRIMARY KEY (id),
    CONSTRAINT drawing_versions_drawing_id_fkey FOREIGN KEY (drawing_id) REFERENCES drawings(id) ON DELETE CASCADE
) STRICT;
CREATE INDEX drawing_versions_by_drawing ON drawing_versions (drawing_id, id);

-- +goose Down
DROP TABLE drawing_versions;
DROP TABLE drawing_elements;
DROP TABLE drawings;
