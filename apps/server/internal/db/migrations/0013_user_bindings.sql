-- Third-party platform bindings (Bilibili / NetEase Cloud Music) per user.
-- Credentials (cookies) are stored AES-GCM encrypted in `credential`.
CREATE TABLE user_bindings (
    user_id       UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    platform      TEXT NOT NULL CHECK (platform IN ('bilibili', 'netease')),
    platform_uid  TEXT NOT NULL,
    display_name  TEXT NOT NULL DEFAULT '',
    avatar_url    TEXT,
    credential    TEXT NOT NULL,
    created_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
    updated_at    TIMESTAMPTZ NOT NULL DEFAULT now(),
    PRIMARY KEY (user_id, platform),
    UNIQUE (platform, platform_uid)
);
