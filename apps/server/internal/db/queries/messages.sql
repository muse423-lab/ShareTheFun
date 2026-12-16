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

-- name: GetMessageBasic :one
SELECT id, room_id, user_id, kind, created_at, deleted_at
FROM messages
WHERE id = sqlc.arg(id);

-- name: RecallMessage :execrows
UPDATE messages
SET deleted_at = now()
WHERE id = sqlc.arg(id)
  AND room_id = sqlc.arg(room_id)
  AND user_id = sqlc.arg(user_id)
  AND deleted_at IS NULL
  AND created_at > now() - interval '2 minutes';

-- name: AddMessageReaction :exec
INSERT INTO message_reactions (message_id, user_id, emoji)
VALUES (sqlc.arg(message_id), sqlc.arg(user_id), sqlc.arg(emoji))
ON CONFLICT (message_id, user_id, emoji) DO NOTHING;

-- name: DeleteMessageReaction :execrows
DELETE FROM message_reactions
WHERE message_id = sqlc.arg(message_id)
  AND user_id = sqlc.arg(user_id)
  AND emoji = sqlc.arg(emoji);

-- name: ListReactionsForMessages :many
SELECT message_id, emoji, user_id
FROM message_reactions
WHERE message_id = ANY(sqlc.arg(message_ids)::bigint[])
ORDER BY created_at ASC, emoji ASC;
