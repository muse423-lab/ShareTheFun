-- name: CreateNotification :one
INSERT INTO notifications (
    id, user_id, type, actor_id, actor_name, room_code, room_name, invite_id, role
)
VALUES (
    sqlc.arg(id),
    sqlc.arg(user_id),
    sqlc.arg(type),
    sqlc.narg(actor_id),
    sqlc.arg(actor_name),
    sqlc.arg(room_code),
    sqlc.arg(room_name),
    sqlc.narg(invite_id),
    sqlc.arg(role)
)
RETURNING *;

-- name: CreateInviteNotification :one
INSERT INTO notifications (
    id, user_id, type, actor_id, actor_name, room_code, room_name, invite_id, role
)
VALUES (
    sqlc.arg(id),
    sqlc.arg(user_id),
    'room_invite',
    sqlc.narg(actor_id),
    sqlc.arg(actor_name),
    sqlc.arg(room_code),
    sqlc.arg(room_name),
    sqlc.narg(invite_id),
    ''
)
ON CONFLICT DO NOTHING
RETURNING *;

-- name: ListNotifications :many
SELECT
    n.id,
    n.user_id,
    n.type,
    n.actor_id,
    n.actor_name,
    n.room_code,
    n.room_name,
    n.invite_id,
    n.role,
    n.read_at,
    n.created_at,
    (
        n.room_code <> ''
        AND EXISTS (SELECT 1 FROM rooms r WHERE r.code = n.room_code)
    )::boolean AS room_active
FROM notifications n
WHERE n.user_id = sqlc.arg(user_id)
ORDER BY n.created_at DESC, n.id DESC
LIMIT 200;

-- name: CountUnreadNotifications :one
SELECT COUNT(*)::int
FROM notifications
WHERE user_id = sqlc.arg(user_id) AND read_at IS NULL;

-- name: MarkNotificationRead :execrows
UPDATE notifications
SET read_at = COALESCE(read_at, now())
WHERE id = sqlc.arg(id) AND user_id = sqlc.arg(user_id);

-- name: MarkAllNotificationsRead :execrows
UPDATE notifications
SET read_at = now()
WHERE user_id = sqlc.arg(user_id) AND read_at IS NULL;

-- name: MarkInviteNotificationsRead :exec
UPDATE notifications
SET read_at = COALESCE(read_at, now())
WHERE user_id = sqlc.arg(user_id)
  AND type = 'room_invite'
  AND invite_id = sqlc.arg(invite_id);

-- name: DeleteReadNotifications :execrows
DELETE FROM notifications
WHERE user_id = sqlc.arg(user_id) AND read_at IS NOT NULL;

-- name: PruneNotifications :exec
DELETE FROM notifications n
WHERE n.user_id = sqlc.arg(user_id)
  AND n.id IN (
      SELECT older.id FROM notifications older
      WHERE older.user_id = sqlc.arg(user_id)
      ORDER BY older.created_at DESC, older.id DESC
      OFFSET 200
  );
