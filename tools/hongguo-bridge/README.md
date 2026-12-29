# Hongguo App bridge

`bridge.py` is a small loopback-only helper used by the ShareTheFun Go server
to fetch complete episode lists, login via SMS code and resolve/prepare mobile
playback tracks for Hongguo dramas through the official mobile API. It
replaces the website's anonymous 5-episode limit for episode listing and makes
full-episode playback possible.

## Components

- `bridge.py` (this repository): supervisor + loopback HTTP API wrapper.
  - starts the packaged runtime signer (`jre` + `sign/*.jar` + `capture/domestic`)
  - persists an anonymous device identity in the configured data directory
  - exposes over `127.0.0.1` with a per-launch random bearer token:
    - `GET /episodes?seriesId=<id>`
    - `POST /play`
    - `POST /prepare` and `GET`/`HEAD /media/<token>` (decrypted/transcoded MP4 cache with Range support)
    - `POST /account`, `POST /account/(send-code|login|mfa/verify)`
    - `POST /account/profile` (returns bounded `uid`, `userName` and `avatar` for a
      signed-in cookie/token pair; used to backfill legacy bindings)
    - `POST /account/qr/start`, `POST /account/qr/status` (official App QR login for
      additional security verification; attempts and credentials stay in memory)
  - login success responses (`/account/login`, `/account/mfa/verify` and confirmed
    `/account/qr/status`) include a validated `avatar` URL when the upstream profile
    provides one (`expand_avatar_url` preferred, then `avatar_url`; `http://` is
    normalized to `https://`, invalid or oversized values are dropped)
  - prints one JSON ready line `{ "ready": true, "port": ..., "token": ... }`
    on stdout; all other diagnostics go to stderr without credentials/tokens
  - exits and stops the signer when stdin closes (parent process gone)
- Reference service modules under `tools/hongguo-bridge/service/` are adapted
  from `github.com/dddmiku/hongguo-desktop` (GPL-3.0-only, see
  `tools/hongguo-bridge/LICENSE`), synced with the 7.4.7.32 native-sign +
  `klink_egdi` device-registration implementation. They include
  `device_identity.py`, `device_registration.py`, `network.py`, `qr_login.py`,
  `rank_metadata.py`, `search_protocol.py`, `vendor/hongguo.py`,
  `vendor/desktop_account.py`, `vendor/decrypt.py`, `vendor/unwrap_spade.py`,
  `vendor/mp4_samples.py`, `vendor/safeguards.py` and
  `legacy-device-hashes.json`.

## Runtime archive

The packaged runtime archive (Windows x64) is not committed to git. Obtain it
from the `github.com/dddmiku/hongguo-desktop` release whose `runtime-manifest.json`
matches the reference service, verify its published checksum, and extract it to
`.runtime/hongguo` (ignored by git) or any directory referenced by
`HONGGUO_RUNTIME_DIR`. The directory must contain:

```
.runtime/hongguo/
  python/python.exe
  jre/bin/java.exe
  sign/domestic-sign.jar
  sign/unidbg-sign.jar
  capture/domestic/{libmetasec_ml.so,libc++_shared.so,sdk-metadata.bin}
```

## Server configuration

- `HONGGUO_RUNTIME_DIR` — runtime directory above; when empty the server
  auto-detects `./.runtime/hongguo` (relative to repo/cwd/executable paths).
- `HONGGUO_BRIDGE_SERVICE_DIR` — optional override for the reference modules.
- `HONGGUO_BRIDGE_DATA_DIR` — persistent device identity and prepared media
  cache directory (default `.runtime/hongguo-data`).
- `HONGGUO_APP_BRIDGE_URL` (+ optional `HONGGUO_APP_BRIDGE_TOKEN`) — talk to an
  externally managed loopback bridge instead of spawning `bridge.py`.
- When the runtime/script/service components are unavailable, the server keeps
  the website-only behavior (first 5 episodes playable, rest locked).

## Playback

The Go provider first tries the official website playback endpoints
(`fallback-play-info`, then `play-info`) for numeric mobile vids. When both are
rejected (typically HTTP 403 for episodes beyond the free preview), it calls
`POST /play` on this bridge with the bound account cookie/token. The bridge
installs that session on the SDK and calls `get_video_tracks(force=True)`,
returning normalized tracks with `main_url`, `backup_urls`, `encrypt`,
`spade_a` and media metadata.

Encrypted mobile tracks are prepared through `POST /prepare`: the bridge
downloads the track, unwraps `spade_a` to the content key, decrypts the MP4
samples with AES-128-CTR, and transcodes/remuxes to a browser-playable H.264/AAC
MP4 cached under `<data-dir>/media/`. The Go server relays it through
`GET /api/v1/hongguo/media/<token>` with Range support.

Hongguo binding uses mobile SMS code login (`/api/v1/auth/me/bindings/hongguo/sms/*`);
QR-code login has been removed. When upstream requires additional security
verification, `/account/login` returns an in-memory MFA challenge and
`POST /account/mfa/verify` completes the manual up-SMS verification; challenge
contexts are never written to disk or logs.

When risk control requires scanning a QR code with the Hongguo App, the Go
server uses the dedicated MFA QR endpoints
(`/api/v1/auth/me/bindings/hongguo/sms/mfa/qr*`). The bridge keeps a single
in-memory QR attempt (`POST /account/qr/start` creates a new 32-hex attempt and
cancels any previous one; `POST /account/qr/status` polls it with the opaque
`attemptId`). The QR image is returned as a bounded `data:image/...;base64,`
URL; official polling tokens, redirect tickets and cookies stay in memory and
are never written to disk or logs. After the App confirms, the bridge verifies
the mobile account session through the existing signer and commits it to the
in-memory account only if the origin session identity is unchanged. A confirmed
session is returned once to the authenticated loopback Go server and the
attempt is then treated as expired, so credentials cannot be replayed or reused
across users.
