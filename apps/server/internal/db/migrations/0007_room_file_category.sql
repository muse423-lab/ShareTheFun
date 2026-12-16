-- File management is split into two independent trees: "watch" (video/live
-- items for 一起看) and "listen" (audio items for 一起听). Existing rows default
-- to watch; existing audio items become listen entries and are moved to the
-- listen root since their old parent folders belong to the watch tree.
ALTER TABLE room_files
    ADD COLUMN category TEXT NOT NULL DEFAULT 'watch'
    CHECK (category IN ('watch', 'listen'));

UPDATE room_files
SET category = 'listen', parent_id = NULL
WHERE kind = 'item' AND media_type = 'audio';
