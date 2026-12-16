-- name: CreateRoomFolder :one
INSERT INTO room_files (room_id, parent_id, kind, name, category, created_by)
VALUES (
    sqlc.arg(room_id),
    sqlc.narg(parent_id),
    'folder',
    sqlc.arg(name),
    sqlc.arg(category),
    sqlc.narg(created_by)
)
RETURNING *;

-- name: CreateRoomItem :one
INSERT INTO room_files (room_id, parent_id, kind, name, category, media_type, url, duration, created_by)
VALUES (
    sqlc.arg(room_id),
    sqlc.narg(parent_id),
    'item',
    sqlc.arg(name),
    sqlc.arg(category),
    sqlc.arg(media_type),
    sqlc.arg(url),
    sqlc.arg(duration),
    sqlc.narg(created_by)
)
RETURNING *;

-- name: ListRoomFiles :many
SELECT *
FROM room_files
WHERE room_id = sqlc.arg(room_id)
ORDER BY CASE kind WHEN 'folder' THEN 0 ELSE 1 END, lower(name), created_at ASC;

-- name: GetRoomFile :one
SELECT *
FROM room_files
WHERE id = sqlc.arg(id) AND room_id = sqlc.arg(room_id);

-- name: RenameRoomFile :one
UPDATE room_files
SET name = sqlc.arg(name), updated_at = now()
WHERE id = sqlc.arg(id) AND room_id = sqlc.arg(room_id)
RETURNING *;

-- name: DeleteRoomFile :execrows
DELETE FROM room_files
WHERE id = sqlc.arg(id) AND room_id = sqlc.arg(room_id);
