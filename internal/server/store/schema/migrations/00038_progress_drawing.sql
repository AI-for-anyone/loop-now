-- The progress drawing: Loop Now itself draws in the project's progress drawing, as the kind of author "platform".
-- drawings: progress says that it is the one of its project; a deleted one keeps that until another is made. worker is
-- who changed the drawing last apart from the platform, as kind and id (empty: nobody), for which old versions are kept.
-- restored is the revision with which it last went back to an old version (0: never).
-- project_progress is what the platform knows of a project's progress drawing: the rows, columns and words given to it,
-- and what it drew last. It is read and written as a whole (internal/server/progress).
-- SQLite cannot change a CHECK, so the three tables that name a kind of author are rebuilt with foreign keys off, as in
-- migration 17.

-- +goose NO TRANSACTION

-- +goose Up
PRAGMA foreign_keys = OFF;
BEGIN IMMEDIATE;
CREATE TABLE drawings_new (
    id             TEXT NOT NULL,
    project_id     TEXT NOT NULL,
    file           TEXT NOT NULL,
    created_at     INTEGER NOT NULL,
    updated_at     INTEGER NOT NULL,
    by_kind        TEXT NOT NULL CHECK (by_kind IN ('person', 'agent', 'file', 'platform')),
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
    worker         TEXT NOT NULL DEFAULT '',
    restored       INTEGER NOT NULL DEFAULT 0,
    progress       INTEGER NOT NULL DEFAULT 0 CHECK (progress IN (0, 1)),
    CONSTRAINT drawings_pkey PRIMARY KEY (id),
    CONSTRAINT drawings_project_id_fkey FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE,
    CONSTRAINT drawings_gone_check CHECK (gone = 0 OR deleted_at IS NOT NULL)
) STRICT;
INSERT INTO drawings_new SELECT id, project_id, file, created_at, updated_at, by_kind, by_agent_id, by_agent_name, revision, element_count, problem, file_size, file_time, ahead, kept_revision,
    kept_pictures, deleted_at, gone,
    by_kind || coalesce(' ' || by_agent_id, ''), 0, 0 FROM drawings;
DROP TABLE drawings;
ALTER TABLE drawings_new RENAME TO drawings;
CREATE UNIQUE INDEX drawings_file_live ON drawings (project_id, file) WHERE deleted_at IS NULL;
CREATE INDEX drawings_by_file ON drawings (project_id, file);
CREATE UNIQUE INDEX drawings_progress ON drawings (project_id) WHERE progress = 1;
CREATE TABLE drawing_elements_new (
    drawing_id     TEXT NOT NULL,
    element_id     TEXT NOT NULL,
    by_kind        TEXT NOT NULL CHECK (by_kind IN ('person', 'agent', 'file', 'platform')),
    by_agent_id    TEXT,
    by_agent_name  TEXT,
    changed_at     INTEGER NOT NULL,
    revision       INTEGER NOT NULL,
    CONSTRAINT drawing_elements_pkey PRIMARY KEY (drawing_id, element_id),
    CONSTRAINT drawing_elements_drawing_id_fkey FOREIGN KEY (drawing_id) REFERENCES drawings(id) ON DELETE CASCADE
) STRICT;
INSERT INTO drawing_elements_new SELECT * FROM drawing_elements;
DROP TABLE drawing_elements;
ALTER TABLE drawing_elements_new RENAME TO drawing_elements;
CREATE TABLE drawing_versions_new (
    id             TEXT NOT NULL,
    drawing_id     TEXT NOT NULL,
    kept_at        INTEGER NOT NULL,
    updated_at     INTEGER NOT NULL,
    by_kind        TEXT NOT NULL CHECK (by_kind IN ('person', 'agent', 'file', 'platform')),
    by_agent_id    TEXT,
    by_agent_name  TEXT,
    revision       INTEGER NOT NULL,
    element_count  INTEGER NOT NULL,
    pictures       TEXT NOT NULL DEFAULT '[]',
    CONSTRAINT drawing_versions_pkey PRIMARY KEY (id),
    CONSTRAINT drawing_versions_drawing_id_fkey FOREIGN KEY (drawing_id) REFERENCES drawings(id) ON DELETE CASCADE
) STRICT;
INSERT INTO drawing_versions_new SELECT * FROM drawing_versions;
DROP TABLE drawing_versions;
ALTER TABLE drawing_versions_new RENAME TO drawing_versions;
CREATE INDEX drawing_versions_by_drawing ON drawing_versions (drawing_id, id);
CREATE TABLE project_progress (
    project_id     TEXT NOT NULL,
    state          TEXT NOT NULL CHECK (json_type(state) = 'object'),
    updated_at     INTEGER NOT NULL DEFAULT (now()),
    CONSTRAINT project_progress_pkey PRIMARY KEY (project_id),
    CONSTRAINT project_progress_project_id_fkey FOREIGN KEY (project_id) REFERENCES projects(id) ON DELETE CASCADE
) STRICT;
-- The finished tasks whose cards are still in the drawing.
CREATE INDEX task_records_finished ON task_records (project_id, ended_at DESC) WHERE status = 'completed';
COMMIT;
PRAGMA foreign_keys = ON;

-- +goose Down
PRAGMA foreign_keys = OFF;
BEGIN IMMEDIATE;
DROP INDEX task_records_finished;
DROP TABLE project_progress;
UPDATE drawings SET by_kind = 'file' WHERE by_kind = 'platform';
UPDATE drawing_elements SET by_kind = 'file' WHERE by_kind = 'platform';
UPDATE drawing_versions SET by_kind = 'file' WHERE by_kind = 'platform';
CREATE TABLE drawings_old (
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
INSERT INTO drawings_old SELECT id, project_id, file, created_at, updated_at, by_kind, by_agent_id, by_agent_name, revision, element_count, problem, file_size, file_time, ahead, kept_revision,
    kept_pictures, deleted_at, gone FROM drawings;
DROP TABLE drawings;
ALTER TABLE drawings_old RENAME TO drawings;
CREATE UNIQUE INDEX drawings_file_live ON drawings (project_id, file) WHERE deleted_at IS NULL;
CREATE INDEX drawings_by_file ON drawings (project_id, file);
CREATE TABLE drawing_elements_old (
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
INSERT INTO drawing_elements_old SELECT * FROM drawing_elements;
DROP TABLE drawing_elements;
ALTER TABLE drawing_elements_old RENAME TO drawing_elements;
CREATE TABLE drawing_versions_old (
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
INSERT INTO drawing_versions_old SELECT * FROM drawing_versions;
DROP TABLE drawing_versions;
ALTER TABLE drawing_versions_old RENAME TO drawing_versions;
CREATE INDEX drawing_versions_by_drawing ON drawing_versions (drawing_id, id);
COMMIT;
PRAGMA foreign_keys = ON;
