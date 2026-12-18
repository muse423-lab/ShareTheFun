-- name: ListUserBindings :many
SELECT *
FROM user_bindings
WHERE user_id = sqlc.arg(user_id)
ORDER BY platform;

-- name: GetUserBinding :one
SELECT *
FROM user_bindings
WHERE user_id = sqlc.arg(user_id) AND platform = sqlc.arg(platform);

-- name: UpsertUserBinding :one
INSERT INTO user_bindings (user_id, platform, platform_uid, display_name, avatar_url, credential)
VALUES (
    sqlc.arg(user_id),
    sqlc.arg(platform),
    sqlc.arg(platform_uid),
    sqlc.arg(display_name),
    sqlc.narg(avatar_url),
    sqlc.arg(credential)
)
ON CONFLICT (user_id, platform) DO UPDATE
SET platform_uid = EXCLUDED.platform_uid,
    display_name = EXCLUDED.display_name,
    avatar_url = EXCLUDED.avatar_url,
    credential = EXCLUDED.credential,
    updated_at = now()
RETURNING *;

-- name: DeleteUserBinding :execrows
DELETE FROM user_bindings
WHERE user_id = sqlc.arg(user_id) AND platform = sqlc.arg(platform);
