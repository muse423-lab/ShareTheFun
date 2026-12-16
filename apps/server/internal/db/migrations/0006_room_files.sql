-- Room media library ("文件管理"): a per-room tree of folders and playable media
-- items (URLs, live streams, relayed local uploads) used to switch content in
-- the watch / listen activities. parent_id NULL means the library root.
CREATE TABLE room_files (
    id           UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    room_id      UUID NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
    parent_id    UUID REFERENCES room_files(id) ON DELETE CASCADE,
    kind         TEXT NOT NULL CHECK (kind IN ('folder', 'item')),
    name         TEXT NOT NULL,
    media_type   TEXT CHECK (media_type IN ('vod', 'live', 'audio')),
    url          TEXT,
    duration     DOUBLE PRECISION NOT NULL DEFAULT 0,
    created_by   UUID REFERENCES users(id) ON DELETE SET NULL,
    created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
    CHECK (
        (kind = 'folder' AND media_type IS NULL AND url IS NULL)
        OR (kind = 'item' AND media_type IS NOT NULL AND url IS NOT NULL)
    )
);

CREATE INDEX room_files_room_parent_idx ON room_files (room_id, parent_id, created_at);
