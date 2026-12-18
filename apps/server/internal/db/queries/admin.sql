-- name: AdminListUsers :many
SELECT id, username, email, display_name, avatar_url, is_superadmin, status, created_at
FROM users
WHERE (
    sqlc.arg(search)::text = ''
    OR username ILIKE '%' || sqlc.arg(search)::text || '%'
    OR display_name ILIKE '%' || sqlc.arg(search)::text || '%'
    OR COALESCE(email, '') ILIKE '%' || sqlc.arg(search)::text || '%'
)
ORDER BY created_at DESC
LIMIT sqlc.arg(row_limit) OFFSET sqlc.arg(row_offset);

-- name: AdminSetUserStatus :one
UPDATE users
SET status = sqlc.arg(status), updated_at = now()
WHERE id = sqlc.arg(id)
RETURNING id, username, email, display_name, avatar_url, is_superadmin, status, created_at;

-- name: AdminListRooms :many
SELECT r.*,
       u.display_name AS owner_name,
       (SELECT COUNT(*) FROM room_members m WHERE m.room_id = r.id)::int AS member_count
FROM rooms r
JOIN users u ON u.id = r.owner_id
WHERE (
    sqlc.arg(search)::text = ''
    OR r.name ILIKE '%' || sqlc.arg(search)::text || '%'
    OR r.code ILIKE '%' || sqlc.arg(search)::text || '%'
    OR u.display_name ILIKE '%' || sqlc.arg(search)::text || '%'
)
ORDER BY r.last_active_at DESC, r.created_at DESC
LIMIT sqlc.arg(row_limit) OFFSET sqlc.arg(row_offset);

-- name: AdminDeleteUser :exec
DELETE FROM users WHERE id = sqlc.arg(id);

-- name: ListRoomsByOwner :many
SELECT id, code FROM rooms WHERE owner_id = sqlc.arg(owner_id);
