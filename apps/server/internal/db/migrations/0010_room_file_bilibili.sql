-- Bilibili-sourced video items store only their bvid/cid metadata; signed
-- stream URLs are resolved on demand at playback time because they expire.
ALTER TABLE room_files
    ADD COLUMN source TEXT NOT NULL DEFAULT 'url' CHECK (source IN ('url', 'bilibili')),
    ADD COLUMN bvid TEXT,
    ADD COLUMN cid BIGINT;
