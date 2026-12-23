-- name: CreateRoomInvite :one
INSERT INTO room_invites (id, room_id, inviter_id, token_hash, expires_at)
VALUES (
    sqlc.arg(id),
    sqlc.arg(room_id),
    sqlc.arg(inviter_id),
    sqlc.arg(token_hash),
    sqlc.arg(expires_at)
)
RETURNING *;

-- name: GetRoomInviteByTokenHash :one
SELECT
    i.id,
    i.room_id,
    i.inviter_id,
    i.token_hash,
    i.expires_at,
    i.created_at,
    u.display_name AS inviter_name,
    u.username AS inviter_username,
    u.avatar_url AS inviter_avatar_url
FROM room_invites i
JOIN users u ON u.id = i.inviter_id
WHERE i.token_hash = sqlc.arg(token_hash);
