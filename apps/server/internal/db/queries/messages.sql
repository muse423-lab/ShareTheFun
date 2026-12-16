-- name: CreateMessage :one
INSERT INTO messages (room_id, user_id, kind, content)
VALUES (
    sqlc.arg(room_id),
    sqlc.narg(user_id),
    sqlc.arg(kind),
    sqlc.arg(content)::jsonb
)
RETURNING *;

-- name: ListMessages :many
SELECT m.id,
       m.room_id,
       m.user_id,
       m.kind,
       m.content,
       m.created_at,
       m.deleted_at,
       u.username,
       u.display_name,
       u.avatar_url
FROM messages m
LEFT JOIN users u ON u.id = m.user_id
WHERE m.room_id = sqlc.arg(room_id)
  AND (sqlc.narg(before_id)::bigint IS NULL OR m.id < sqlc.narg(before_id)::bigint)
  AND m.deleted_at IS NULL
ORDER BY m.id DESC
LIMIT sqlc.arg(row_limit);

-- name: GetMessageByID :one
SELECT m.id,
       m.room_id,
       m.user_id,
       m.kind,
       m.content,
       m.created_at,
       m.deleted_at,
       u.username,
       u.display_name,
       u.avatar_url
FROM messages m
LEFT JOIN users u ON u.id = m.user_id
WHERE m.id = sqlc.arg(id) AND m.room_id = sqlc.arg(room_id);
