-- Hongguo short-drama references for room library items.
ALTER TABLE room_files
    ADD COLUMN hongguo_drama_id TEXT,
    ADD COLUMN hongguo_episode_id TEXT;

ALTER TABLE room_files DROP CONSTRAINT IF EXISTS room_files_source_check;
ALTER TABLE room_files
    ADD CONSTRAINT room_files_source_check
    CHECK (source IN ('url', 'bilibili', 'netease', 'qq', 'storage', 'hongguo'));
