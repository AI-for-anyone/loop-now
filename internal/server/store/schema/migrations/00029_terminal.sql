-- +goose Up
-- The terminal switch (one row, off at first): whether the console and allowed devices may run a shell of this
-- computer's user. Turning it on needs the person's confirmation (checked by the server, not here).
CREATE TABLE terminal_settings (
    singleton   INTEGER NOT NULL DEFAULT 1 CHECK (singleton IN (0, 1)),
    enabled     INTEGER NOT NULL DEFAULT 0 CHECK (enabled IN (0, 1)),
    updated_at  INTEGER NOT NULL DEFAULT (now()),
    CONSTRAINT terminal_settings_pkey PRIMARY KEY (singleton),
    CONSTRAINT terminal_settings_singleton_check CHECK (singleton)
) STRICT;

INSERT INTO terminal_settings DEFAULT VALUES;

-- How a device paired: 'account' when the relay asked for its pairing code for a browser signed in to this computer's
-- Loop Now account (paired_account_id is that account), 'code' with a code made on this computer (and every device
-- paired before this was recorded). terminal_allowed is the person's permission for it to use the terminal.
ALTER TABLE device_sessions ADD COLUMN paired_via TEXT NOT NULL DEFAULT 'code' CHECK (paired_via IN ('account', 'code'));
ALTER TABLE device_sessions ADD COLUMN paired_account_id TEXT;
ALTER TABLE device_sessions ADD COLUMN terminal_allowed INTEGER NOT NULL DEFAULT 0 CHECK (terminal_allowed IN (0, 1));

-- The terminal usage record: who did what and when, kept 30 days (pruned by the server); never what was typed or
-- shown. Names are copied so an entry still reads after its device is removed.
CREATE TABLE terminal_usage (
    id               TEXT NOT NULL,
    at               INTEGER NOT NULL,
    kind             TEXT NOT NULL CHECK (kind IN ('enabled', 'disabled', 'device_allowed', 'device_disallowed', 'opened', 'attached', 'closed', 'ended')),
    by_kind          TEXT CHECK (by_kind IN ('computer', 'device', 'configuration')),
    by_device_id     TEXT,
    by_device_name   TEXT,
    terminal_id      TEXT,
    terminal_number  INTEGER CHECK (terminal_number >= 1),
    device_id        TEXT,
    device_name      TEXT,
    end_reason       TEXT CHECK (end_reason IN ('exited', 'closed', 'idle', 'switched_off')),
    CONSTRAINT terminal_usage_pkey PRIMARY KEY (id)
) STRICT;
CREATE INDEX terminal_usage_by_at ON terminal_usage (at DESC);

-- +goose Down
DROP TABLE terminal_usage;
ALTER TABLE device_sessions DROP COLUMN terminal_allowed;
ALTER TABLE device_sessions DROP COLUMN paired_account_id;
ALTER TABLE device_sessions DROP COLUMN paired_via;
DROP TABLE terminal_settings;
