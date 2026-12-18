-- Optional music metadata (artist name and cover image URL) for audio items
-- such as NetEase Cloud Music songs, shown in the player UI.
ALTER TABLE room_files ADD COLUMN artist TEXT;
ALTER TABLE room_files ADD COLUMN cover TEXT;
