-- NetEase Cloud Music song items store the song id; signed stream URLs are
-- resolved on demand at playback time.
ALTER TABLE room_files ADD COLUMN netease_id BIGINT;
ALTER TABLE room_files DROP CONSTRAINT IF EXISTS room_files_source_check;
ALTER TABLE room_files
    ADD CONSTRAINT room_files_source_check
    CHECK (source IN ('url', 'bilibili', 'netease'));
