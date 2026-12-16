-- Indexes to support chat history pagination by message id.
CREATE INDEX IF NOT EXISTS messages_room_id_desc_idx ON messages (room_id, id DESC);
