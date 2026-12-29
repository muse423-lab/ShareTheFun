-- Allow fnOS (飞牛 fnOS) as a single cloud storage connection kind.
-- A fnos connection exposes both 飞牛影视 (watch) and 飞牛音乐 (listen).
ALTER TABLE cloud_storages DROP CONSTRAINT IF EXISTS cloud_storages_kind_check;
ALTER TABLE cloud_storages
    ADD CONSTRAINT cloud_storages_kind_check
    CHECK (kind IN ('minio', 'webdav', 'openlist', 'emby', 'jellyfin', 'fnos'));
