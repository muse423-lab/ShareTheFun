-- Allow .lrc lyric entries in the room media library ("listen" tree). Lyric
-- items are stored like media links/relay uploads (url points at the text
-- file) and are matched to songs by name on the client.
ALTER TABLE room_files DROP CONSTRAINT room_files_media_type_check;
ALTER TABLE room_files
    ADD CONSTRAINT room_files_media_type_check
    CHECK (media_type IN ('vod', 'live', 'audio', 'lyric'));
