-- Private rooms must be password protected. Legacy private rooms without a
-- password were effectively open-by-code, so surface them as public rooms.
UPDATE rooms
SET visibility = 'public', updated_at = now()
WHERE visibility = 'private' AND password_hash IS NULL;
