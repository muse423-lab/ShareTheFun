-- Room invitation links (token is stored hashed; links expire after 7 days
-- and are only valid while the inviter is still a room member) and persisted
-- in-app notifications.
CREATE TABLE room_invites (
    id         UUID PRIMARY KEY,
    room_id    UUID NOT NULL REFERENCES rooms(id) ON DELETE CASCADE,
    inviter_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    token_hash TEXT NOT NULL UNIQUE,
    expires_at TIMESTAMPTZ NOT NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX room_invites_room_idx ON room_invites (room_id);
CREATE INDEX room_invites_inviter_idx ON room_invites (inviter_id);

CREATE TABLE notifications (
    id          UUID PRIMARY KEY,
    user_id     UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    type        TEXT NOT NULL CHECK (type IN (
                    'room_invite',
                    'invite_accepted',
                    'member_role_changed',
                    'kicked',
                    'owner_transferred',
                    'room_dissolved'
                )),
    actor_id    UUID REFERENCES users(id) ON DELETE SET NULL,
    actor_name  TEXT NOT NULL DEFAULT '',
    room_code   TEXT NOT NULL DEFAULT '',
    room_name   TEXT NOT NULL DEFAULT '',
    invite_id   UUID,
    role        TEXT NOT NULL DEFAULT '',
    read_at     TIMESTAMPTZ,
    created_at  TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX notifications_user_created_idx ON notifications (user_id, created_at DESC, id DESC);
CREATE UNIQUE INDEX notifications_room_invite_uniq
    ON notifications (user_id, invite_id)
    WHERE type = 'room_invite';
