-- QQ Music audio items store the song mid; fresh signed stream URLs are
-- resolved on demand at playback time.
ALTER TABLE room_files ADD COLUMN qq_mid TEXT;
ALTER TABLE room_files DROP CONSTRAINT IF EXISTS room_files_source_check;
ALTER TABLE room_files
    ADD CONSTRAINT room_files_source_check
    CHECK (source IN ('url', 'bilibili', 'netease', 'qq'));
