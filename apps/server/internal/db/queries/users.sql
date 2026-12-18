-- name: CreateUser :one
INSERT INTO users (username, email, password_hash, display_name)
VALUES (lower(sqlc.arg(username)::text), sqlc.narg(email), sqlc.arg(password_hash), sqlc.arg(display_name))
RETURNING *;

-- name: CreateSuperadmin :one
INSERT INTO users (username, email, password_hash, display_name, is_superadmin)
VALUES (lower(sqlc.arg(username)::text), sqlc.narg(email), sqlc.arg(password_hash), sqlc.arg(display_name), TRUE)
RETURNING *;

-- name: PromoteToSuperadmin :exec
UPDATE users
SET is_superadmin = TRUE, updated_at = now()
WHERE id = sqlc.arg(id);

-- name: GetUserByIdentifier :one
SELECT *
FROM users
WHERE lower(username) = lower(sqlc.arg(identifier)::text)
   OR (email IS NOT NULL AND lower(email) = lower(sqlc.arg(identifier)::text))
LIMIT 1;

-- name: GetUserByID :one
SELECT *
FROM users
WHERE id = sqlc.arg(id);

-- name: GetUserByUsername :one
SELECT *
FROM users
WHERE lower(username) = lower(sqlc.arg(username)::text)
LIMIT 1;

-- name: GetUserByEmail :one
SELECT *
FROM users
WHERE email IS NOT NULL AND lower(email) = lower(sqlc.arg(email)::text)
LIMIT 1;

-- name: UpdateUserPassword :exec
UPDATE users
SET password_hash = sqlc.arg(password_hash), updated_at = now()
WHERE id = sqlc.arg(id);

-- name: SetUserStatus :exec
UPDATE users
SET status = sqlc.arg(status), updated_at = now()
WHERE id = sqlc.arg(id);

-- name: UpdateUserProfile :one
UPDATE users
SET display_name = sqlc.arg(display_name),
    email = sqlc.narg(email),
    avatar_url = sqlc.narg(avatar_url),
    updated_at = now()
WHERE id = sqlc.arg(id)
RETURNING *;
