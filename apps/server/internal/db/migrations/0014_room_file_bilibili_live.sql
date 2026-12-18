-- Bilibili live room items store the live room id; playback resolves a fresh
-- live stream URL (FLV) on demand.
ALTER TABLE room_files ADD COLUMN live_room_id BIGINT;
