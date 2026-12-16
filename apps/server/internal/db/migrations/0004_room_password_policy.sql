-- Rule: public rooms must not have a password. Clear passwords left on any
-- pre-existing public rooms so they comply.
UPDATE rooms
SET password_hash = NULL, updated_at = now()
WHERE visibility = 'public' AND password_hash IS NOT NULL;
