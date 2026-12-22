-- name: ListCloudStorages :many
SELECT
    s.*,
    (SELECT COUNT(*) FROM room_files rf WHERE rf.storage_id = s.id AND rf.kind = 'item')::bigint AS reference_count
FROM cloud_storages s
WHERE s.user_id = sqlc.arg(user_id)
ORDER BY s.created_at, lower(s.name);

-- name: GetCloudStorage :one
SELECT
    s.*,
    (SELECT COUNT(*) FROM room_files rf WHERE rf.storage_id = s.id AND rf.kind = 'item')::bigint AS reference_count
FROM cloud_storages s
WHERE s.id = sqlc.arg(id) AND s.user_id = sqlc.arg(user_id);

-- name: GetCloudStorageByID :one
SELECT *
FROM cloud_storages
WHERE id = sqlc.arg(id);

-- name: CreateCloudStorage :one
INSERT INTO cloud_storages (
    id, user_id, name, kind, endpoint, bucket, root_path, public_base_url, credential
)
VALUES (
    sqlc.arg(id),
    sqlc.arg(user_id),
    sqlc.arg(name),
    sqlc.arg(kind),
    sqlc.arg(endpoint),
    sqlc.arg(bucket),
    sqlc.arg(root_path),
    sqlc.arg(public_base_url),
    sqlc.arg(credential)
)
RETURNING *;

-- name: UpdateCloudStorage :one
UPDATE cloud_storages
SET name = sqlc.arg(name),
    kind = sqlc.arg(kind),
    endpoint = sqlc.arg(endpoint),
    bucket = sqlc.arg(bucket),
    root_path = sqlc.arg(root_path),
    public_base_url = sqlc.arg(public_base_url),
    credential = sqlc.arg(credential),
    updated_at = now()
WHERE id = sqlc.arg(id) AND user_id = sqlc.arg(user_id)
RETURNING *;

-- name: UpdateCloudStorageStatus :one
UPDATE cloud_storages
SET status = sqlc.arg(status),
    status_message = sqlc.arg(status_message),
    last_checked_at = sqlc.narg(last_checked_at),
    updated_at = now()
WHERE id = sqlc.arg(id) AND user_id = sqlc.arg(user_id)
RETURNING *;

-- name: DeleteCloudStorage :execrows
DELETE FROM cloud_storages
WHERE id = sqlc.arg(id) AND user_id = sqlc.arg(user_id);
