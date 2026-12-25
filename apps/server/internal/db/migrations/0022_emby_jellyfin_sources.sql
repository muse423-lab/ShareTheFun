-- Emby / Jellyfin read-only media server connections and extra room-file
-- metadata (storage kind snapshot for playback features, album for audio).
ALTER TABLE cloud_storages DROP CONSTRAINT IF EXISTS cloud_storages_kind_check;
ALTER TABLE cloud_storages
    ADD CONSTRAINT cloud_storages_kind_check
    CHECK (kind IN ('minio', 'webdav', 'openlist', 'emby', 'jellyfin'));

ALTER TABLE room_files
    ADD COLUMN storage_kind TEXT,
    ADD COLUMN album TEXT;
