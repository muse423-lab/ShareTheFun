-- Remote storage connections (MinIO/S3, WebDAV, OpenList) and room-file
-- references into them. Credentials are AES-GCM encrypted in `credential`.
CREATE TABLE cloud_storages (
    id              UUID PRIMARY KEY,
    user_id         UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    name            TEXT NOT NULL,
    kind            TEXT NOT NULL CHECK (kind IN ('minio', 'webdav', 'openlist')),
    endpoint        TEXT NOT NULL,
    bucket          TEXT NOT NULL DEFAULT '',
    root_path       TEXT NOT NULL DEFAULT '',
    public_base_url TEXT NOT NULL DEFAULT '',
    credential      TEXT NOT NULL,
    status          TEXT NOT NULL DEFAULT 'untested' CHECK (status IN ('valid', 'invalid', 'untested')),
    status_message  TEXT NOT NULL DEFAULT '',
    last_checked_at TIMESTAMPTZ,
    created_at      TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at      TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX cloud_storages_user_id_idx ON cloud_storages (user_id);

ALTER TABLE room_files
    ADD COLUMN storage_id UUID REFERENCES cloud_storages(id) ON DELETE SET NULL,
    ADD COLUMN storage_name TEXT,
    ADD COLUMN remote_path TEXT;

ALTER TABLE room_files DROP CONSTRAINT IF EXISTS room_files_source_check;
ALTER TABLE room_files
    ADD CONSTRAINT room_files_source_check
    CHECK (source IN ('url', 'bilibili', 'netease', 'qq', 'storage'));
