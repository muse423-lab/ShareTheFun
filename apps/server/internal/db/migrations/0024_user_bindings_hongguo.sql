-- Allow Hongguo/Douyin in third-party account bindings.
ALTER TABLE user_bindings DROP CONSTRAINT IF EXISTS user_bindings_platform_check;
ALTER TABLE user_bindings
    ADD CONSTRAINT user_bindings_platform_check
    CHECK (platform IN ('bilibili', 'netease', 'qq', 'hongguo'));
