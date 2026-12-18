-- name: CreateRoom :one
INSERT INTO rooms (code, name, description, owner_id, visibility, password_hash, max_members, tags, theme_color)
VALUES (
    sqlc.arg(code),
    sqlc.arg(name),
    sqlc.arg(description),
    sqlc.arg(owner_id),
    sqlc.arg(visibility),
    sqlc.narg(password_hash),
    sqlc.arg(max_members),
    sqlc.arg(tags),
    sqlc.arg(theme_color)
)
RETURNING *;

-- name: GetRoomByCode :one
SELECT *
FROM rooms
WHERE code = sqlc.arg(code);

-- name: GetRoomByID :one
SELECT *
FROM rooms
WHERE id = sqlc.arg(id);

-- name: ListPublicRooms :many
SELECT r.*,
       u.display_name AS owner_name,
       (SELECT COUNT(*) FROM room_members m WHERE m.room_id = r.id)::int AS member_count
FROM rooms r
JOIN users u ON u.id = r.owner_id
WHERE r.visibility = 'public'
  AND (
    sqlc.arg(search)::text = ''
    OR r.name ILIKE '%' || sqlc.arg(search)::text || '%'
    OR r.description ILIKE '%' || sqlc.arg(search)::text || '%'
    OR EXISTS (
      SELECT 1 FROM unnest(r.tags) AS tg
      WHERE tg ILIKE '%' || sqlc.arg(search)::text || '%'
    )
  )
ORDER BY r.last_active_at DESC, r.created_at DESC
LIMIT sqlc.arg(row_limit) OFFSET sqlc.arg(row_offset);

-- name: ListUserRooms :many
SELECT r.*,
       u.display_name AS owner_name,
       m.role AS my_role,
       (SELECT COUNT(*) FROM room_members mm WHERE mm.room_id = r.id)::int AS member_count
FROM rooms r
JOIN users u ON u.id = r.owner_id
JOIN room_members m ON m.room_id = r.id AND m.user_id = sqlc.arg(user_id)
ORDER BY r.last_active_at DESC, r.created_at DESC
LIMIT sqlc.arg(row_limit) OFFSET sqlc.arg(row_offset);

-- name: UpdateRoom :one
UPDATE rooms
SET name          = sqlc.arg(name),
    description   = sqlc.arg(description),
    visibility    = sqlc.arg(visibility),
    password_hash = sqlc.narg(password_hash),
    max_members   = sqlc.arg(max_members),
    tags          = sqlc.arg(tags),
    theme_color   = sqlc.arg(theme_color),
    updated_at    = now()
WHERE id = sqlc.arg(id)
RETURNING *;

-- name: TouchRoomActivity :exec
UPDATE rooms
SET last_active_at = now(), updated_at = now()
WHERE id = sqlc.arg(id);

-- name: DeleteRoom :exec
DELETE FROM rooms WHERE id = sqlc.arg(id);

-- name: UpdateRoomOwner :exec
UPDATE rooms
SET owner_id = sqlc.arg(owner_id), updated_at = now()
WHERE id = sqlc.arg(id);

-- name: AddRoomMember :exec
INSERT INTO room_members (room_id, user_id, role)
VALUES (sqlc.arg(room_id), sqlc.arg(user_id), sqlc.arg(role))
ON CONFLICT (room_id, user_id) DO NOTHING;

-- name: GetRoomMember :one
SELECT *
FROM room_members
WHERE room_id = sqlc.arg(room_id) AND user_id = sqlc.arg(user_id);

-- name: ListRoomMembers :many
SELECT m.room_id,
       m.user_id,
       m.role,
       m.is_controller,
       m.joined_at,
       m.last_seen_at,
       u.username,
       u.display_name,
       u.avatar_url
FROM room_members m
JOIN users u ON u.id = m.user_id
WHERE m.room_id = sqlc.arg(room_id)
ORDER BY CASE m.role WHEN 'owner' THEN 0 WHEN 'admin' THEN 1 ELSE 2 END, m.joined_at ASC;

-- name: CountRoomMembers :one
SELECT COUNT(*)::int
FROM room_members
WHERE room_id = sqlc.arg(room_id);

-- name: RemoveRoomMember :exec
DELETE FROM room_members
WHERE room_id = sqlc.arg(room_id) AND user_id = sqlc.arg(user_id);

-- name: UpdateMemberRole :exec
UPDATE room_members
SET role = sqlc.arg(role)
WHERE room_id = sqlc.arg(room_id) AND user_id = sqlc.arg(user_id);

-- name: UpsertRoomSnapshot :exec
INSERT INTO room_snapshots (room_id, seq, state, updated_at)
VALUES (sqlc.arg(room_id), sqlc.arg(seq), sqlc.arg(state)::jsonb, now())
ON CONFLICT (room_id) DO UPDATE
SET seq = EXCLUDED.seq, state = EXCLUDED.state, updated_at = now();

-- name: GetRoomSnapshot :one
SELECT *
FROM room_snapshots
WHERE room_id = sqlc.arg(room_id);
