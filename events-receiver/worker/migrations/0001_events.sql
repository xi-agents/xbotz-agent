-- Buffered xbotz events awaiting consumer ack.
-- id is the replay cursor; event_id is UNIQUE so redeliveries dedupe
-- at insert time (INSERT OR IGNORE). Acked rows are deleted, so this
-- table only ever holds events the consumer has not yet spooled.
CREATE TABLE IF NOT EXISTS events (
    id         INTEGER PRIMARY KEY AUTOINCREMENT,
    event_id   TEXT    NOT NULL UNIQUE,
    payload    TEXT    NOT NULL,
    created_at INTEGER NOT NULL
);
