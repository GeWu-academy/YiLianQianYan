CREATE TABLE IF NOT EXISTS native_icon_layout_snapshots (
    scope TEXT NOT NULL,
    snapshot_id TEXT NOT NULL,
    captured_at INTEGER NOT NULL,
    signature TEXT NOT NULL,
    icon_count INTEGER NOT NULL,
    payload TEXT NOT NULL,
    PRIMARY KEY (scope, snapshot_id)
);
CREATE INDEX IF NOT EXISTS native_icon_layout_history
    ON native_icon_layout_snapshots(scope, captured_at DESC, snapshot_id DESC);

CREATE TABLE IF NOT EXISTS desktop_organizer_proposals (
    scope TEXT NOT NULL,
    proposal_id TEXT NOT NULL,
    digest TEXT NOT NULL,
    expires_at INTEGER NOT NULL,
    payload TEXT NOT NULL,
    PRIMARY KEY (scope, proposal_id)
);

CREATE TABLE IF NOT EXISTS desktop_organizer_operations (
    scope TEXT NOT NULL,
    operation_id TEXT NOT NULL,
    proposal_id TEXT NOT NULL,
    proposal_digest TEXT NOT NULL,
    grant_digest TEXT UNIQUE,
    grant_expires_at INTEGER NOT NULL,
    created_at INTEGER NOT NULL,
    consumed_at INTEGER,
    status TEXT NOT NULL,
    receipt TEXT,
    PRIMARY KEY (scope, operation_id)
);
CREATE INDEX IF NOT EXISTS desktop_organizer_operation_history
    ON desktop_organizer_operations(scope, created_at DESC);

CREATE TABLE IF NOT EXISTS desktop_virtual_folders (
    id TEXT PRIMARY KEY,
    title TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS desktop_virtual_references (
    folder_id TEXT NOT NULL,
    id TEXT NOT NULL,
    title TEXT NOT NULL,
    path TEXT NOT NULL,
    file_identity TEXT NOT NULL,
    position INTEGER NOT NULL,
    PRIMARY KEY (folder_id, id),
    UNIQUE (folder_id, path, file_identity)
);
CREATE TABLE IF NOT EXISTS desktop_organizer_usage (
    scope TEXT NOT NULL,
    file_key TEXT NOT NULL,
    total INTEGER NOT NULL,
    last_opened_at INTEGER NOT NULL,
    PRIMARY KEY (scope, file_key)
);
