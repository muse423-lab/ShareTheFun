-- Media links support two playback modes: streamed through the server proxy
-- (default, direct = false) or connected to directly by the client
-- (direct = true, e.g. LAN/private media servers the proxy's SSRF guard rejects).
ALTER TABLE room_files
    ADD COLUMN direct BOOLEAN NOT NULL DEFAULT FALSE;
