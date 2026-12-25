#!/usr/bin/env python3
"""Loopback Hongguo App bridge (episodes only).

This is a small supervisor/wrapper that reuses the user-supplied reference
service modules from github.com/dddmiku/hongguo-desktop (GPL-3.0-only) to query
the official mobile multi_video_detail endpoint for full episode lists.

It binds only 127.0.0.1 on a random port, requires a per-launch bearer token for
every request, never prints cookies/tokens/device secrets, and exits together
with the packaged runtime signer when its parent closes stdin.
"""
from __future__ import annotations

import argparse
import base64
import binascii
import ctypes
import hashlib
import ipaddress
import json
import os
import re
import secrets
import shutil
import signal
import socket
import struct
import subprocess
import sys
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlsplit

APP_CONFIG = {
    "api_host": "api5-normal-sinfonlinea.fqnovel.com",
    "base_query": {
        "device_platform": "android", "os": "android", "ssmix": "a",
        "channel": "seo_laxin_pc_android", "aid": "8662", "app_name": "novelread",
        "version_code": "74732", "version_name": "7.4.7.32",
        "manifest_version_code": "74732", "update_version_code": "74732",
        "resolution": "1440*2560", "dpi": "640", "device_type": "V2364A",
        "device_brand": "vivo", "language": "zh", "os_api": "35", "os_version": "15",
        "ac": "wifi", "is_64_runtime": "true", "is_64_device": "true",
        "host_abi": "arm64-v8a", "dragon_device_type": "phone", "pv_player": "74732",
        "is_x86_device": "false", "compliance_status": "0",
        "need_personal_recommend": "1", "player_so_load": "1",
        "is_android_pad_screen": "0", "rom_version": "V417IR release-keys",
    },
    "session_headers": {
        "user-agent": "com.phoenix.read/74732 (Linux; U; Android 15; zh_CN_#Hans; V2364A; Build/V417IR;tt-ok/3.12.13.20)",
        "x-tt-store-region": "cn-sc", "x-tt-store-region-src": "uid",
        "passport-sdk-version": "5051452",
    },
}

SERIES_RE = re.compile(r"^[A-Za-z0-9_-]{1,64}$")
EPISODE_ID_RE = re.compile(r"^[A-Za-z0-9_-]{1,64}$")
PORT_RE = re.compile(r"(?:127\.0\.0\.1|localhost):([1-9][0-9]{0,4})")
MEDIA_TOKEN_RE = re.compile(r"^[0-9a-f]{32,64}$")
MEDIA_MAX_BYTES = 512 * 1024 * 1024
MEDIA_CACHE_MAX_FILES = 12
MEDIA_CACHE_MAX_BYTES = 1536 * 1024 * 1024


def log_safe(message: str) -> None:
    # Only fixed, non-sensitive diagnostics are written to stderr.
    sys.stderr.write("hongguo-bridge: " + message + "\n")
    sys.stderr.flush()


class SignerError(RuntimeError):
    pass


class TcpRow(ctypes.Structure):
    _fields_ = [(name, ctypes.c_uint32) for name in (
        "state", "address", "port", "remote_address", "remote_port", "pid")]


def windows_listener_port(pid: int):
    if os.name != "nt":
        return None
    try:
        library = ctypes.WinDLL("iphlpapi.dll", winmode=0x00000800)
        query = library.GetExtendedTcpTable
        query.argtypes = [ctypes.c_void_p, ctypes.POINTER(ctypes.c_uint32), ctypes.c_int,
                          ctypes.c_uint32, ctypes.c_int, ctypes.c_uint32]
        query.restype = ctypes.c_uint32
        size = ctypes.c_uint32()
        code = query(None, ctypes.byref(size), False, socket.AF_INET, 3, 0)
        if code not in (0, 122) or not 4 <= size.value <= 1024 * 1024:
            return None
        for _ in range(4):
            buffer = ctypes.create_string_buffer(size.value)
            code = query(buffer, ctypes.byref(size), False, socket.AF_INET, 3, 0)
            if code == 122:
                continue
            if code != 0:
                return None
            count = ctypes.c_uint32.from_buffer_copy(buffer).value
            stride = ctypes.sizeof(TcpRow)
            if 4 + count * stride > len(buffer):
                return None
            ports = []
            for index in range(count):
                row = TcpRow.from_buffer_copy(buffer, 4 + index * stride)
                if row.pid == pid:
                    address = socket.inet_ntoa(struct.pack("=I", row.address))
                    if address != "127.0.0.1":
                        raise SignerError("signer_endpoint_invalid")
                    ports.append(socket.ntohs(row.port & 65535))
            if len(ports) > 1:
                return None
            return ports[0] if ports else None
    except SignerError:
        raise
    except Exception:
        return None
    return None


class OwnedSigner:
    def __init__(self, runtime_dir: Path, data_dir: Path):
        self.runtime = runtime_dir
        self.data = data_dir / "signer-data"
        self.temp = data_dir / "signer-temp"
        self.process = None
        self.url = None
        self.token = None
        self._stdout_port = None

    @staticmethod
    def _terminate(process):
        if process is None:
            return
        try:
            if process.poll() is None:
                process.terminate()
            process.wait(timeout=2)
        except subprocess.TimeoutExpired:
            try:
                process.kill()
                process.wait(timeout=2)
            except Exception:
                pass
        except Exception:
            pass

    def alive(self) -> bool:
        return self.process is not None and self.process.poll() is None

    def start(self, timeout: float = 45.0) -> str:
        self.stop()
        java = self.runtime / "jre" / "bin" / ("java.exe" if os.name == "nt" else "java")
        jar = self.runtime / "sign" / "unidbg-sign.jar"
        domestic = self.runtime / "sign" / "domestic-sign.jar"
        assets = self.runtime / "capture" / "domestic"
        required = [java, jar, domestic] + [
            assets / name for name in ("libmetasec_ml.so", "libc++_shared.so", "sdk-metadata.bin")]
        if any(not path.is_file() for path in required):
            raise SignerError("runtime_missing")
        self.data.mkdir(parents=True, exist_ok=True)
        self.temp.mkdir(parents=True, exist_ok=True)
        token = secrets.token_hex(32)
        command = [
            str(java), "-Djava.net.preferIPv4Stack=true", "--add-opens",
            "java.base/java.lang=ALL-UNNAMED", "-Xmx512m", "-XX:+ExitOnOutOfMemoryError",
            "-Djava.io.tmpdir=" + str(self.temp), "-Djna.tmpdir=" + str(self.temp),
            "-Dhongguo.sign.data=" + str(self.data), "-cp",
            os.pathsep.join((str(domestic), str(jar))),
            "com.hongguo.sign.DomesticSigner", str(assets), str(self.data),
        ]
        process = subprocess.Popen(
            command, cwd=str(jar.parent), stdin=subprocess.PIPE, stdout=subprocess.PIPE,
            stderr=subprocess.STDOUT, creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0))
        self.process = process
        self.token = token
        self._stdout_port = None
        try:
            process.stdin.write((token + "\n").encode("ascii"))
            process.stdin.flush()
            process.stdin.close()
        except OSError:
            self.stop()
            raise SignerError("signer_start_failed") from None

        def drain():
            try:
                for line in iter(process.stdout.readline, b""):
                    text = line.decode("utf-8", "replace")
                    match = PORT_RE.search(text)
                    if match and self.process is process:
                        self._stdout_port = int(match.group(1))
            except Exception:
                pass

        threading.Thread(target=drain, daemon=True, name="signer-output").start()
        deadline = time.monotonic() + timeout
        try:
            while time.monotonic() < deadline:
                if process.poll() is not None:
                    raise SignerError("signer_process_exited")
                port = (windows_listener_port(process.pid) or self._stdout_port) if os.name == "nt" else self._stdout_port
                if port:
                    try:
                        with socket.create_connection(("127.0.0.1", port), timeout=2):
                            self.url = f"http://127.0.0.1:{port}"
                            return self.url
                    except OSError:
                        pass
                time.sleep(0.05)
            raise SignerError("signer_start_timeout")
        except Exception:
            self.stop()
            raise

    def stop(self) -> None:
        process = self.process
        self.process = None
        self.url = None
        self.token = None
        if process is not None:
            self._terminate(process)


_PROTOCOL_SALT = bytes.fromhex(
    '4dd4c2e6b83162090e52b3c7a6733ba41cb2462b829ab58a196b39db57177524'
    'f49baf7f08e8d68d26a72e37c1a95a2f1f05a51892aef2949732b62a38aadd58'
)


def _decode_playback_envelope(value_base64: str, seed_base64: str):
    if not isinstance(value_base64, str) or not isinstance(seed_base64, str):
        return None
    try:
        from Crypto.Cipher import AES
        cipher = base64.b64decode(''.join(value_base64.split()), validate=True)
        seed = base64.b64decode(''.join(seed_base64.split()), validate=True)
        if len(seed) != 32 or len(cipher) < 20 or (len(cipher) - 4) % 16:
            return None
        if struct.unpack('<HH', cipher[:4]) != (0x00A8, 1):
            return None
        first = hashlib.sha512(seed).digest()
        material = hashlib.sha512(first + _PROTOCOL_SALT).digest()
        plain = AES.new(material[:16], AES.MODE_CBC, material[16:32]).decrypt(cipher[4:])
        pad = plain[-1]
        if not 1 <= pad <= 16 or plain[-pad:] != bytes([pad]) * pad:
            return None
        text = plain[:-pad].decode('utf-8', errors='strict')
        return text or None
    except Exception:
        return None


def _valid_media_url(value) -> bool:
    if not isinstance(value, str) or not value.startswith(('http://', 'https://')):
        return False
    try:
        parsed = urlsplit(value)
        return parsed.scheme in ('http', 'https') and bool(parsed.hostname) and not parsed.username and not parsed.password
    except ValueError:
        return False


def _resolve_track_url(value, key_seed):
    if not isinstance(value, str):
        return None
    value = value.strip()
    if not value:
        return None
    if _valid_media_url(value):
        return value
    try:
        decoded = base64.b64decode(value, validate=True).decode('utf-8')
        if _valid_media_url(decoded):
            return decoded
    except (ValueError, UnicodeError, binascii.Error):
        pass
    if key_seed:
        decoded = _decode_playback_envelope(value, key_seed)
        if _valid_media_url(decoded):
            return decoded
    return None


def _safe_int(value):
    try:
        return int(value or 0)
    except (TypeError, ValueError):
        return 0


def _normalized_video_model_tracks(model):
    """Track normalizer compatible with encrypted URL envelopes (replaces the
    vendor video_model_tracks during bridge playback)."""
    tracks = model.get('video_list', []) if isinstance(model, dict) else model
    if isinstance(tracks, dict):
        tracks = list(tracks.values())
    if not isinstance(tracks, list):
        return []
    key_seed = model.get('key_seed') if isinstance(model, dict) and isinstance(model.get('key_seed'), str) else ""
    out = []
    for source in tracks:
        if not isinstance(source, dict):
            continue
        track = dict(source)
        resolved_any = False
        for field in ("main_url", "backup_url", "backup_url_1", "backup_url_2", "backup_url_3"):
            if field not in source:
                continue
            resolved = _resolve_track_url(source.get(field), key_seed)
            if resolved:
                track[field] = resolved
                resolved_any = True
            else:
                track[field] = ""
        meta = source.get("video_meta") if isinstance(source.get("video_meta"), dict) else {}
        enc = source.get("encrypt_info") if isinstance(source.get("encrypt_info"), dict) else {}
        track["video_meta"] = {
            **{key: source[key] for key in ("size", "definition", "codec_type", "vwidth", "vheight") if key in source},
            **meta,
        }
        track["encrypt_info"] = {
            **{key: source[key] for key in ("encrypt", "spade_a") if key in source},
            **enc,
        }
        if resolved_any or bool(track["encrypt_info"].get("encrypt")):
            out.append(track)
    return out


class MediaStoreError(RuntimeError):
    pass


def _media_url_allowed(value: str) -> bool:
    if not isinstance(value, str) or not value or len(value) > 4096:
        return False
    try:
        parsed = urlsplit(value)
    except ValueError:
        return False
    if parsed.scheme != "https" or not parsed.hostname or parsed.username or parsed.password:
        return False
    host = parsed.hostname.lower()
    if host in ("localhost", "localhost.localdomain"):
        return False
    try:
        infos = socket.getaddrinfo(host, parsed.port or 443, type=socket.SOCK_STREAM)
    except OSError:
        return False
    if not infos:
        return False
    for info in infos:
        try:
            ip = ipaddress.ip_address(info[4][0])
        except ValueError:
            return False
        if not ip.is_global:
            return False
    return True


def _parse_range(header: str, size: int):
    if size <= 0 or not isinstance(header, str):
        return None
    match = re.fullmatch(r"bytes=([0-9]*)-([0-9]*)", header.strip())
    if not match:
        return None
    first, last = match.group(1), match.group(2)
    if not first and not last:
        return None
    if first:
        start = int(first)
        end = int(last) if last else size - 1
        if start >= size or end < start:
            return None
        return start, min(end, size - 1)
    suffix = int(last)
    if suffix <= 0:
        return None
    return max(0, size - suffix), size - 1


class MediaStore:
    """Downloads, decrypts, transcodes and caches playback media locally.

    Encrypted mobile tracks cannot be played by browsers directly. This store
    runs the reference vendor decryption pipeline (spade_a unwrap -> AES-CTR
    sample decryption -> H.264/AAC MP4 remux/transcode) and serves the result
    through short-lived loopback tokens that the Go server relays.
    """

    def __init__(self, data_dir: Path):
        self.root = data_dir / "media"
        self.root.mkdir(parents=True, exist_ok=True)
        self.lock = threading.RLock()
        self.preparing = {}
        self.tokens = {}
        self.key_tokens = {}

    def _parse_request(self, payload: dict):
        series_id = str(payload.get("seriesId") or "").strip()
        vid = str(payload.get("vid") or "").strip()
        if not SERIES_RE.fullmatch(series_id) or not EPISODE_ID_RE.fullmatch(vid):
            raise ValueError("invalid_id")
        encrypt = bool(payload.get("encrypt"))
        spade = payload.get("spade_a") if isinstance(payload.get("spade_a"), str) else ""
        if len(spade) > 512:
            raise ValueError("invalid_spade")
        if encrypt and not spade:
            raise MediaStoreError("missing_spade")
        codec = str(payload.get("codec_type") or "").strip()[:32]
        definition = str(payload.get("definition") or "").strip()[:16]
        size = _safe_int(payload.get("size"))
        raw_urls = payload.get("urls")
        if not isinstance(raw_urls, list):
            raw_urls = []
        urls = []
        for item in raw_urls[:5]:
            if isinstance(item, str):
                item = item.strip()
                if item and item not in urls:
                    urls.append(item)
        if not urls or any(not _media_url_allowed(item) for item in urls):
            raise ValueError("invalid_url")
        return series_id, vid, urls, encrypt, spade, codec, definition, size

    def _cache_key(self, series_id, vid, codec, definition, size):
        text = f"{series_id}|{vid}|{codec}|{definition}|{size}"
        return hashlib.sha256(text.encode("utf-8")).hexdigest()[:32]

    def _register_token_locked(self, key: str, path: Path) -> str:
        token = self.key_tokens.get(key)
        if token and self.tokens.get(token) == path:
            return token
        token = secrets.token_hex(16)
        self.key_tokens[key] = token
        self.tokens[token] = path
        return token

    def lookup(self, token: str):
        if not MEDIA_TOKEN_RE.fullmatch(token or ""):
            return None
        with self.lock:
            path = self.tokens.get(token)
            if path is None:
                return None
            path = Path(path)
            try:
                if path.is_file() and path.stat().st_size > 0:
                    return path
            except OSError:
                pass
            self.tokens.pop(token, None)
            return None

    def prepare(self, payload: dict) -> dict:
        series_id, vid, urls, encrypt, spade, codec, definition, size = self._parse_request(payload)
        key = self._cache_key(series_id, vid, codec, definition, size)
        final = self.root / f"{key}.mp4"
        with self.lock:
            if final.is_file():
                try:
                    if final.stat().st_size > 0:
                        os.utime(final, None)
                        return {"token": self._register_token_locked(key, final), "size": final.stat().st_size}
                except OSError:
                    pass
            event = self.preparing.get(key)
            if event is None:
                event = threading.Event()
                self.preparing[key] = event
                owner = True
            else:
                owner = False
        if not owner:
            event.wait(timeout=240)
            with self.lock:
                token = self.key_tokens.get(key)
                if token and self.tokens.get(token) == final:
                    try:
                        if final.is_file() and final.stat().st_size > 0:
                            return {"token": token, "size": final.stat().st_size}
                    except OSError:
                        pass
            raise MediaStoreError("prepare_incomplete")
        try:
            tmp_dir = self.root / f".tmp-{key}-{secrets.token_hex(4)}"
            tmp_dir.mkdir(parents=True, exist_ok=True)
            try:
                encrypted = tmp_dir / "source.enc"
                raw = tmp_dir / "source.raw"
                output = tmp_dir / "output.mp4"
                self._download(urls, encrypted)
                source = encrypted
                if encrypt:
                    self._decrypt(encrypted, raw, spade)
                    source = raw
                self._transcode(source, output)
                if not output.is_file() or output.stat().st_size <= 0:
                    raise MediaStoreError("empty_output")
                os.replace(output, final)
                os.utime(final, None)
                self._prune()
            finally:
                shutil.rmtree(tmp_dir, ignore_errors=True)
            size_out = final.stat().st_size
            with self.lock:
                token = self._register_token_locked(key, final)
            return {"token": token, "size": size_out}
        finally:
            with self.lock:
                self.preparing.pop(key, None)
            event.set()

    def _download(self, urls, dest: Path) -> None:
        import requests

        for url in urls:
            try:
                with requests.get(
                    url,
                    stream=True,
                    timeout=(10, 30),
                    headers={"Accept-Encoding": "identity", "User-Agent": "Mozilla/5.0"},
                ) as response:
                    if response.status_code != 200:
                        raise MediaStoreError("download_status")
                    total = _safe_int(response.headers.get("content-length"))
                    if total > MEDIA_MAX_BYTES:
                        raise MediaStoreError("download_too_large")
                    got = 0
                    with open(dest, "wb") as handle:
                        for chunk in response.iter_content(256 * 1024):
                            if not chunk:
                                continue
                            got += len(chunk)
                            if got > MEDIA_MAX_BYTES or (total and got > total):
                                raise MediaStoreError("download_too_large")
                            handle.write(chunk)
                    if got <= 0 or (total and got != total):
                        raise MediaStoreError("download_incomplete")
                    return
            except Exception:
                try:
                    dest.unlink(missing_ok=True)
                except OSError:
                    pass
        raise MediaStoreError("download_failed")

    def _decrypt(self, encrypted: Path, raw: Path, spade: str) -> None:
        from vendor import unwrap_spade, mp4_samples, decrypt

        keys = [unwrap_spade.spade_to_key(spade, flag) for flag in (0, 1)]
        keys = [key for key in keys if isinstance(key, str) and re.fullmatch(r"[0-9a-f]{32}", key)]
        if not keys:
            raise MediaStoreError("decrypt_key")
        ivs = decrypt.senc_iv8(str(encrypted))
        if not ivs:
            raise MediaStoreError("decrypt_iv")
        key_hex, _ = mp4_samples.verify_key_iv(str(encrypted), keys, ivs)
        if not key_hex:
            raise MediaStoreError("decrypt_verify")
        stats = decrypt.decrypt_av(str(encrypted), key_hex, str(raw))
        video = stats.get("vide") if isinstance(stats, dict) else None
        if not video or video[1] <= 0 or video[0] != video[1]:
            raise MediaStoreError("decrypt_video")

    def _transcode(self, source: Path, output: Path) -> None:
        import av

        with av.open(str(source)) as inp, av.open(
            str(output), "w", format="mp4", options={"movflags": "+faststart"}
        ) as out:
            video = next((stream for stream in inp.streams if stream.type == "video"), None)
            if video is None:
                raise MediaStoreError("no_video")
            copy_video = video.codec_context.name == "h264"
            audio_targets = {}
            if copy_video:
                vout = out.add_stream_from_template(video)
                if video.codec_context.name == "hevc":
                    vout.codec_context.codec_tag = "hvc1"
                for stream in inp.streams:
                    if stream.type == "audio" and stream.codec_context.name in ("aac", "mp3"):
                        audio_targets[stream.index] = out.add_stream_from_template(stream)
                streams = {video.index: vout, **audio_targets}
                for packet in inp.demux():
                    if packet.dts is not None and packet.stream.index in streams:
                        packet.stream = streams[packet.stream.index]
                        out.mux(packet)
                return
            width = int(getattr(video.codec_context, "width", 0) or 0)
            height = int(getattr(video.codec_context, "height", 0) or 0)
            if width <= 0 or height <= 0:
                raise MediaStoreError("invalid_video_size")
            width -= width % 2
            height -= height % 2
            vout = out.add_stream("libx264", rate=video.average_rate or 30)
            vout.width = width
            vout.height = height
            vout.pix_fmt = "yuv420p"
            vout.options = {"preset": "ultrafast", "crf": "28", "tune": "zerolatency"}
            for stream in inp.streams:
                if stream.type == "audio" and stream.codec_context.name in ("aac", "mp3"):
                    audio_targets[stream.index] = out.add_stream_from_template(stream)
            for packet in inp.demux():
                if packet.stream.index == video.index:
                    if packet.dts is None:
                        continue
                    for frame in packet.decode():
                        frame = frame.reformat(width=width, height=height, format="yuv420p")
                        for encoded in vout.encode(frame):
                            out.mux(encoded)
                elif packet.stream.index in audio_targets and packet.dts is not None:
                    packet.stream = audio_targets[packet.stream.index]
                    out.mux(packet)
            for encoded in vout.encode():
                out.mux(encoded)

    def _prune(self) -> None:
        with self.lock:
            entries = []
            for path in self.root.glob("*.mp4"):
                try:
                    info = path.stat()
                    entries.append((info.st_mtime, info.st_size, path))
                except OSError:
                    continue
            entries.sort()
            count = len(entries)
            total = sum(entry[1] for entry in entries)
            for _, size, path in entries:
                if count <= MEDIA_CACHE_MAX_FILES and total <= MEDIA_CACHE_MAX_BYTES:
                    break
                try:
                    path.unlink()
                except OSError:
                    continue
                count -= 1
                total -= size
                for token, mapped in list(self.tokens.items()):
                    if Path(mapped) == path:
                        self.tokens.pop(token, None)
                for key, token in list(self.key_tokens.items()):
                    if token not in self.tokens:
                        self.key_tokens.pop(key, None)


class AppService:
    def __init__(self, runtime_dir: Path, data_dir: Path, service_dir: Path):
        self.runtime_dir = runtime_dir
        self.data_dir = data_dir
        self.service_dir = service_dir
        self.signer = OwnedSigner(runtime_dir, data_dir)
        self.lock = threading.RLock()
        self.sdk = None
        self.identity = None
        self.registrar = None
        self.account = None
        self.account_session = {}
        self.mfa_context = {}
        self.last_sms_diag = {"headers": [], "keys": [], "tokenPath": ""}
        self.media = MediaStore(data_dir)

    def start_signer(self) -> None:
        self.signer.start()

    def signer_alive(self) -> bool:
        return self.signer.alive()

    def close(self) -> None:
        with self.lock:
            try:
                if self.registrar is not None:
                    self.registrar.close()
            except Exception:
                pass
            self.registrar = None
            self.signer.stop()

    def _ensure_locked(self):
        if self.sdk is not None:
            if not self.signer.alive():
                self.signer.start()
                self.sdk.SIGN_SERVERS[:] = [self.signer.url]
                self.sdk.SIGN_TOKEN = self.signer.token
            return self.sdk
        if not self.signer.alive():
            self.signer.start()
        import vendor.hongguo as sdk
        from device_identity import DeviceIdentityStore
        from device_registration import DeviceRegistrar, REGISTRATION_PROFILE

        sdk.SUPPORTS_RELATED_PLAN = True
        sdk.SIGN_SERVERS[:] = [self.signer.url]
        sdk.SIGN_TOKEN = self.signer.token or ""
        sdk.HONGGUO_PROXY = ""
        sdk.FEED_MAX_PAGES = 4
        sdk.SIGN_LIST = True

        legacy_profile = {**APP_CONFIG["base_query"],
                          "user-agent": APP_CONFIG["session_headers"]["user-agent"]}
        forbidden = {}
        try:
            forbidden = json.loads((self.service_dir / "legacy-device-hashes.json").read_text(encoding="utf-8"))
        except Exception:
            forbidden = {}
        identity = DeviceIdentityStore(
            self.data_dir,
            profile=REGISTRATION_PROFILE,
            legacy_profile=legacy_profile,
            forbidden_hashes=forbidden,
        )
        registrar = DeviceRegistrar(self.runtime_dir, data=self.data_dir / "registration-temp")
        try:
            if not registrar.available():
                raise RuntimeError("registration_unavailable")
            identity.ensure_identity(registrar, validator=lambda candidate: True)
        finally:
            registrar.close()
            self.registrar = None
        sdk.identity_loader = identity.active_identity
        sdk.committed_identity_loader = identity.committed_identity
        self.identity = identity
        self.sdk = sdk
        return sdk

    def _ensure_account_locked(self):
        sdk = self._ensure_locked()
        if self.account is not None:
            return self.account
        import vendor.desktop_account as account

        account.identity_loader = self.identity.active_identity
        account.identity_runtime_available = True

        def load_session():
            return dict(self.account_session)

        def save_session(data):
            self.account_session.clear()
            if isinstance(data, dict):
                self.account_session.update(dict(data))

        def clear_session():
            self.account_session.clear()
            self.mfa_context.clear()

        def load_mfa():
            return dict(self.mfa_context)

        def save_mfa(value):
            self.mfa_context.clear()
            if isinstance(value, dict):
                self.mfa_context.update(dict(value))

        def clear_mfa():
            self.mfa_context.clear()

        account.load_session = load_session
        account.save_session = save_session
        account.clear_session = clear_session
        account.load_mfa = load_mfa
        account.save_mfa = save_mfa
        account.clear_mfa = clear_mfa

        original_extract = getattr(account, "_extract_session", None)
        if callable(original_extract):
            def patched_extract(response, session):
                result = original_extract(response, session)
                diag = {"headers": [], "keys": [], "tokenPath": ""}
                try:
                    headers = getattr(response, "headers", {}) or {}
                    for key in headers.keys():
                        lk = str(key).lower()
                        if "token" in lk or "auth" in lk or "session" in lk:
                            diag["headers"].append(str(key)[:64])
                    body = {}
                    try:
                        body = response.json()
                    except Exception:
                        body = {}
                    data = body.get("data") if isinstance(body, dict) else None
                    token_found = ""
                    token_path = ""
                    def walk(prefix, value, depth):
                        nonlocal token_found, token_path
                        if depth > 4:
                            return
                        if isinstance(value, dict):
                            for k, v in sorted(value.items()):
                                kp = f"{prefix}.{k}" if prefix else str(k)
                                lk = str(k).lower()
                                if depth <= 3 and ("token" in lk or "session" in lk or "key" in lk):
                                    diag["keys"].append(kp[:120] + f"[len={len(v) if isinstance(v,str) else type(v).__name__}]")
                                if isinstance(v, str):
                                    if not token_found and lk in ("x-tt-token", "x_tt_token", "session_key", "token"):
                                        t = v.strip()
                                        if 0 < len(t) <= 8192 and all(33 <= ord(ch) <= 126 for ch in t):
                                            token_found, token_path = t, kp
                                elif isinstance(v, (dict, list)):
                                    walk(kp, v, depth + 1)
                        elif isinstance(value, list):
                            for i, item in enumerate(value[:3]):
                                walk(f"{prefix}[{i}]", item, depth + 1)
                    if isinstance(data, dict):
                        walk("data", data, 0)
                    if not result.get("token") and token_found:
                        result["token"] = token_found
                        diag["tokenPath"] = token_path
                    elif result.get("token"):
                        diag["tokenPath"] = "existing"
                    diag["headers"] = sorted(set(diag["headers"]))
                    diag["keys"] = diag["keys"][:40]
                except Exception:
                    pass
                self.last_sms_diag = diag
                return result
            account._extract_session = patched_extract
        self.account = account
        return account

    def send_code(self, mobile: str) -> dict:
        if not re.fullmatch(r"1[3-9][0-9]{9}", mobile or ""):
            raise ValueError("invalid_mobile")
        with self.lock:
            account = self._ensure_account_locked()
            result = account.send_code(mobile)
        return {
            "ok": bool(result.get("ok")),
            "error": str(result.get("error") or "")[:120],
            "errorCode": str(result.get("error_code") or "")[:64],
            "retryTime": _safe_int(result.get("retryTime") or 0),
            "hasTicket": bool(result.get("hasTicket")),
        }

    def sms_login(self, mobile: str, code: str) -> dict:
        if not re.fullmatch(r"1[3-9][0-9]{9}", mobile or ""):
            raise ValueError("invalid_mobile")
        if not re.fullmatch(r"\d{4,8}", code or ""):
            raise ValueError("invalid_code")
        with self.lock:
            account = self._ensure_account_locked()
            result = account.sms_login(mobile, code)
            if not isinstance(result, dict):
                return {"ok": False, "error": "登录失败，请稍后重试", "errorCode": "login_failed"}
            if result.get("mfaRequired"):
                return {"ok": False, "mfaRequired": True, "error": "该账号需要额外安全验证，请稍后重试", "errorCode": "mfa_required"}
            if not result.get("ok"):
                return {
                    "ok": False,
                    "error": str(result.get("error") or "登录失败")[:120],
                    "errorCode": str(result.get("error_code") or "")[:64],
                }
            session = account.load_session() or {}
            cookie = str(session.get("cookie") or "")
            token = str(session.get("token") or "")
            if not cookie and not token:
                return {"ok": False, "error": "登录未返回有效会话，请重试", "errorCode": "empty_session"}
            diag = getattr(self, "last_sms_diag", {}) or {}
            return {
                "ok": True,
                "cookie": cookie,
                "token": token,
                "uid": str(session.get("uid") or "")[:512],
                "userName": str(session.get("user_name") or "")[:200],
                "diagHeaders": diag.get("headers") or [],
                "diagKeys": diag.get("keys") or [],
                "tokenPath": str(diag.get("tokenPath") or ""),
            }

    def episodes(self, series_id: str) -> dict:
        if not SERIES_RE.fullmatch(series_id or ""):
            raise ValueError("invalid_series_id")
        with self.lock:
            sdk = self._ensure_locked()
            meta, rows = sdk.get_episodes(series_id)
            episodes = []
            meta = meta if isinstance(meta, dict) else {}
            series_cover = str(meta.get("cover") or "").strip()
            for position, row in enumerate(rows or [], 1):
                if not isinstance(row, dict):
                    continue
                vid = str(row.get("vid") or "").strip()
                if not vid or not EPISODE_ID_RE.fullmatch(vid):
                    continue
                number = row.get("index")
                try:
                    number = int(number)
                except (TypeError, ValueError):
                    number = position
                if number <= 0:
                    number = position
                title = str(row.get("title") or "").strip() or f"第{number}集"
                try:
                    duration = float(row.get("duration") or 0)
                except (TypeError, ValueError):
                    duration = 0.0
                if duration < 0:
                    duration = 0.0
                cover = str(row.get("cover") or "").strip() or series_cover
                episodes.append({
                    "id": vid,
                    "number": number,
                    "title": title,
                    "duration": duration,
                    "cover": cover,
                    "locked": False,
                })
            if not episodes:
                raise RuntimeError("no_episodes")
            episodes.sort(key=lambda item: item["number"])
            title = str(meta.get("title") or "").strip() or str(meta.get("series_title") or "").strip() or series_id
            return {
                "dramaId": series_id,
                "title": title,
                "cover": series_cover,
                "description": str(meta.get("intro") or "").strip(),
                "totalEpisodes": len(episodes),
                "episodes": episodes,
            }


    def detail_fields(self, series_id: str) -> dict:
        """Non-sensitive field-name diagnostic for multi_video_detail."""
        with self.lock:
            sdk = self._ensure_locked()
            payload = sdk.api('POST', '/novel/player/multi_video_detail/v1/',
                              body=sdk._episodes_body(series_id), max_retries=1, max_hosts=1)
            data = payload.get('data') if isinstance(payload, dict) else None
            entry = data.get(series_id) if isinstance(data, dict) else None
            vd = entry.get('video_data') if isinstance(entry, dict) else None
            out = {
                "topLevelKeys": sorted(str(k) for k in payload.keys())[:40] if isinstance(payload, dict) else [],
                "entryKeys": sorted(str(k) for k in entry.keys())[:40] if isinstance(entry, dict) else [],
                "videoDataKeys": sorted(str(k) for k in vd.keys())[:80] if isinstance(vd, dict) else [],
                "interesting": {},
                "httpValuePaths": [],
                "httpValueCount": 0,
            }
            if isinstance(vd, dict):
                for key, value in list(vd.items())[:120]:
                    low = str(key).lower()
                    if not any(word in low for word in ("download", "pay", "play", "url", "config", "vid", "video", "fallback")):
                        continue
                    summary = {"type": type(value).__name__}
                    if isinstance(value, dict):
                        summary["keys"] = sorted(str(k) for k in value.keys())[:50]
                    elif isinstance(value, list):
                        summary["length"] = len(value)
                        if value and isinstance(value[0], dict):
                            summary["firstKeys"] = sorted(str(k) for k in value[0].keys())[:50]
                        elif value and isinstance(value[0], str):
                            summary["firstLen"] = len(value[0])
                    elif isinstance(value, str):
                        summary["len"] = len(value)
                    out["interesting"][str(key)] = summary
                videos = vd.get("video_list")
                if isinstance(videos, list) and videos and isinstance(videos[0], dict):
                    out["episodeRowKeys"] = sorted(str(k) for k in videos[0].keys())[:80]
            http_paths = []
            def walk(node, prefix, depth):
                if depth > 4 or len(http_paths) >= 60:
                    return
                if isinstance(node, dict):
                    for key, value in list(node.items())[:80]:
                        path = prefix + "." + str(key) if prefix else str(key)
                        if isinstance(value, str):
                            if value.startswith(("http://", "https://")):
                                http_paths.append({"path": path[:160], "len": len(value)})
                        elif isinstance(value, (dict, list)):
                            walk(value, path, depth + 1)
                elif isinstance(node, list):
                    for index, value in enumerate(node[:3]):
                        walk(value, prefix + "[" + str(index) + "]", depth + 1)
            walk(vd, "video_data", 0)
            out["httpValuePaths"] = http_paths
            out["httpValueCount"] = len(http_paths)
            return out

    def account_check(self, cookie: str, token: str) -> dict:
        """Read-only mobile login diagnostic; returns only code/booleans/field names."""
        with self.lock:
            sdk = self._ensure_locked()
            previous_loader = getattr(sdk, "session_loader", None)
            sdk.session_loader = lambda: {"cookie": cookie or "", "token": token or ""}
            try:
                payload = sdk.api('GET', '/reading/user/info/v', max_retries=1, max_hosts=1)
            except Exception as error:
                diagnostic = getattr(error, "diagnostic", None)
                safe = {}
                if isinstance(diagnostic, dict):
                    for key in ("http_status", "body_bytes", "code", "known_auth_code", "known_risk_code"):
                        if key in diagnostic and isinstance(diagnostic.get(key), (int, bool, str)):
                            safe[key] = diagnostic[key]
                return {"ok": False, "errorType": type(error).__name__, "diagnostic": safe}
            finally:
                sdk.session_loader = previous_loader
            code = payload.get("code") if isinstance(payload, dict) else None
            data = payload.get("data") if isinstance(payload, dict) else None
            keys = []
            uid_present = False
            is_login = None
            if isinstance(data, dict):
                keys = sorted(str(k) for k in data.keys())[:40]
                for key in ("user_id", "user_id_str", "uid", "uid_str"):
                    value = data.get(key)
                    if value not in (None, "", "0", 0, "-1", -1):
                        uid_present = True
                        break
                is_login = data.get("is_login")
            return {
                "ok": True,
                "code": code if isinstance(code, (int, str, bool)) else None,
                "isLogin": bool(uid_present) and is_login is not False,
                "uidPresent": uid_present,
                "dataFields": keys,
            }

    def play(self, series_id: str, vid: str, cookie: str, token: str) -> dict:
        with self.lock:
            sdk = self._ensure_locked()
            content_type = None
            try:
                meta, _ = sdk.get_episodes(series_id)
                if isinstance(meta, dict):
                    content_type = meta.get('content_type')
            except Exception:
                content_type = None
            session = {"cookie": cookie or "", "token": token or ""}
            previous_loader = getattr(sdk, "session_loader", None)
            previous_normalizer = getattr(sdk, "video_model_tracks", None)
            previous_http = getattr(sdk, "http_request", None)
            trace = []
            sdk.session_loader = lambda: dict(session)
            if callable(previous_normalizer):
                sdk.video_model_tracks = _normalized_video_model_tracks
            if callable(previous_http):
                def traced_http(method, url, **kw):
                    parsed = urlsplit(str(url))
                    is_playback = parsed.path.startswith('/novel/player/') or '/video_tab/' in parsed.path
                    if not is_playback:
                        return previous_http(method, url, **kw)
                    record = {
                        "host": parsed.hostname,
                        "path": parsed.path,
                        "queryKeys": sorted({part.split('=', 1)[0] for part in parsed.query.split('&') if part}),
                        "headerKeys": sorted(str(k).lower() for k in (kw.get('headers') or {})),
                        "bodyLen": len(kw.get('data') or b''),
                    }
                    try:
                        response = previous_http(method, url, **kw)
                        record["status"] = response.status_code
                        record["respLen"] = len(response.content)
                        return response
                    except Exception as error:
                        record["error"] = type(error).__name__
                        raise
                    finally:
                        trace.append(record)
                sdk.http_request = traced_http
            try:
                tracks_map = sdk.get_video_tracks([vid], force=True, content_type=content_type)
            except Exception:
                if trace:
                    log_safe("play_trace:" + json.dumps(trace, ensure_ascii=False, separators=(",", ":")))
                raise
            finally:
                sdk.session_loader = previous_loader
                if callable(previous_normalizer):
                    sdk.video_model_tracks = previous_normalizer
                if callable(previous_http):
                    sdk.http_request = previous_http
            rows = tracks_map.get(str(vid)) if isinstance(tracks_map, dict) else None
            if not isinstance(rows, list) or not rows:
                raise RuntimeError("no_tracks")
            out = []
            for row in rows:
                if not isinstance(row, dict):
                    continue
                meta = row.get("video_meta") if isinstance(row.get("video_meta"), dict) else {}
                enc = row.get("encrypt_info") if isinstance(row.get("encrypt_info"), dict) else {}
                key_seed = row.get("key_seed") if isinstance(row.get("key_seed"), str) else ""
                urls = []
                for field in ("main_url", "backup_url", "backup_url_1", "backup_url_2", "backup_url_3"):
                    resolved = _resolve_track_url(row.get(field), key_seed)
                    if resolved and resolved not in urls:
                        urls.append(resolved)
                encrypt = bool(enc.get("encrypt"))
                if not urls and not encrypt:
                    continue
                out.append({
                    "main_url": urls[0] if urls else "",
                    "backup_urls": urls[1:] if len(urls) > 1 else [],
                    "encrypt": encrypt,
                    "spade_a": str(enc.get("spade_a") or ""),
                    "codec_type": str(meta.get("codec_type") or ""),
                    "definition": str(meta.get("definition") or ""),
                    "width": _safe_int(meta.get("vwidth") or meta.get("width") or 0),
                    "height": _safe_int(meta.get("vheight") or meta.get("height") or 0),
                    "size": _safe_int(meta.get("size") or 0),
                })
            if not out:
                raise RuntimeError("no_tracks")
            return {"seriesId": series_id, "vid": vid, "tracks": out}


class BridgeHTTPServer(ThreadingHTTPServer):
    daemon_threads = True
    allow_reuse_address = True


def make_handler(service: AppService, token: str):
    class Handler(BaseHTTPRequestHandler):
        server_version = "HongguoBridge/1.0"

        def log_message(self, fmt, *args):
            return

        def _authorized(self) -> bool:
            supplied = self.headers.get("Authorization", "")
            if not supplied.startswith("Bearer "):
                return False
            supplied = supplied[7:]
            return bool(re.fullmatch(r"[0-9a-f]{64}", supplied)) and secrets.compare_digest(supplied, token)

        def _send_json(self, status: int, payload: dict) -> None:
            body = json.dumps(payload, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
            self.send_response(status)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            try:
                self.wfile.write(body)
            except OSError:
                pass

        def _serve_media(self, token: str, head_only: bool = False) -> None:
            path = service.media.lookup(token)
            if path is None:
                self._send_json(404, {"error": {"code": "not_found", "message": "media not found"}})
                return
            try:
                size = path.stat().st_size
            except OSError:
                self._send_json(404, {"error": {"code": "not_found", "message": "media not found"}})
                return
            start, end, status = 0, max(0, size - 1), 200
            range_header = self.headers.get("Range", "")
            if range_header:
                parsed_range = _parse_range(range_header, size)
                if parsed_range is None:
                    self.send_response(416)
                    self.send_header("Content-Range", f"bytes */{size}")
                    self.send_header("Content-Length", "0")
                    self.end_headers()
                    return
                start, end = parsed_range
                status = 206
            length = end - start + 1 if size > 0 else 0
            self.send_response(status)
            self.send_header("Content-Type", "video/mp4")
            self.send_header("Accept-Ranges", "bytes")
            self.send_header("Content-Length", str(length))
            self.send_header("Cache-Control", "private, max-age=600")
            self.send_header("X-Content-Type-Options", "nosniff")
            if status == 206:
                self.send_header("Content-Range", f"bytes {start}-{end}/{size}")
            self.end_headers()
            if head_only:
                return
            try:
                with open(path, "rb") as handle:
                    handle.seek(start)
                    remaining = length
                    while remaining > 0:
                        chunk = handle.read(min(64 * 1024, remaining))
                        if not chunk:
                            break
                        self.wfile.write(chunk)
                        remaining -= len(chunk)
            except (BrokenPipeError, ConnectionAbortedError, ConnectionResetError, OSError):
                return

        def do_HEAD(self):  # noqa: N802
            if not self._authorized():
                self.send_response(401)
                self.send_header("Content-Length", "0")
                self.end_headers()
                return
            parsed = urlsplit(self.path)
            if parsed.path.startswith("/media/"):
                token = parsed.path[len("/media/"):]
                if not MEDIA_TOKEN_RE.fullmatch(token):
                    self.send_response(404)
                    self.send_header("Content-Length", "0")
                    self.end_headers()
                    return
                self._serve_media(token, True)
                return
            self.send_response(404)
            self.send_header("Content-Length", "0")
            self.end_headers()

        def do_GET(self):  # noqa: N802
            if not self._authorized():
                self._send_json(401, {"error": {"code": "unauthorized", "message": "unauthorized"}})
                return
            parsed = urlsplit(self.path)
            if parsed.path == "/health":
                self._send_json(200, {"ok": True, "signer": service.signer_alive()})
                return
            if parsed.path.startswith("/media/"):
                token = parsed.path[len("/media/"):]
                if not MEDIA_TOKEN_RE.fullmatch(token):
                    self._send_json(404, {"error": {"code": "not_found", "message": "not found"}})
                    return
                self._serve_media(token, False)
                return
            if parsed.path == "/episodes":
                query = parse_qs(parsed.query)
                series_id = str((query.get("seriesId") or [""])[0]).strip()
                if not SERIES_RE.fullmatch(series_id):
                    self._send_json(400, {"error": {"code": "invalid_input", "message": "invalid seriesId"}})
                    return
                try:
                    payload = service.episodes(series_id)
                except Exception as error:
                    # Never include upstream bodies, tokens, cookies or stack traces.
                    log_safe("episodes_failed:" + type(error).__name__)
                    self._send_json(502, {"error": {"code": "upstream", "message": "红果 App 接口暂时不可用"}})
                    return
                self._send_json(200, payload)
                return
            self._send_json(404, {"error": {"code": "not_found", "message": "not found"}})

        def do_POST(self):  # noqa: N802
            if not self._authorized():
                self._send_json(401, {"error": {"code": "unauthorized", "message": "unauthorized"}})
                return
            parsed = urlsplit(self.path)
            if parsed.path not in ("/play", "/prepare", "/account", "/detail-fields", "/account/send-code", "/account/login"):
                self._send_json(404, {"error": {"code": "not_found", "message": "not found"}})
                return
            try:
                length = int(self.headers.get("Content-Length", "0"))
            except ValueError:
                length = -1
            if length < 0 or length > 65536:
                self._send_json(413, {"error": {"code": "input_too_large", "message": "request too large"}})
                return
            try:
                payload = json.loads(self.rfile.read(length).decode("utf-8"))
            except Exception:
                self._send_json(400, {"error": {"code": "invalid_input", "message": "invalid json"}})
                return
            if not isinstance(payload, dict):
                self._send_json(400, {"error": {"code": "invalid_input", "message": "invalid json"}})
                return
            cookie = payload.get("cookie") if isinstance(payload.get("cookie"), str) else ""
            token = payload.get("token") if isinstance(payload.get("token"), str) else ""
            if len(cookie) > 16384 or len(token) > 8192:
                self._send_json(400, {"error": {"code": "invalid_input", "message": "invalid credential"}})
                return
            if parsed.path == "/account":
                self._send_json(200, service.account_check(cookie, token))
                return
            if parsed.path == "/prepare":
                try:
                    self._send_json(200, service.media.prepare(payload))
                except ValueError:
                    self._send_json(400, {"error": {"code": "invalid_input", "message": "invalid prepare request"}})
                except MediaStoreError as error:
                    log_safe("prepare_failed:" + str(error)[:80])
                    self._send_json(502, {"error": {"code": "prepare_failed", "message": "红果播放源处理失败"}})
                except Exception as error:
                    log_safe("prepare_failed:" + type(error).__name__)
                    self._send_json(502, {"error": {"code": "prepare_failed", "message": "红果播放源处理失败"}})
                return
            if parsed.path == "/account/send-code":
                mobile = str(payload.get("mobile") or "").strip()
                try:
                    self._send_json(200, service.send_code(mobile))
                except ValueError:
                    self._send_json(400, {"error": {"code": "invalid_input", "message": "手机号格式不正确"}})
                except Exception as error:
                    log_safe("send_code_failed:" + type(error).__name__)
                    self._send_json(502, {"error": {"code": "upstream", "message": "发送验证码失败，请稍后重试"}})
                return
            if parsed.path == "/account/login":
                mobile = str(payload.get("mobile") or "").strip()
                code = str(payload.get("code") or "").strip()
                try:
                    self._send_json(200, service.sms_login(mobile, code))
                except ValueError:
                    self._send_json(400, {"error": {"code": "invalid_input", "message": "手机号或验证码格式不正确"}})
                except Exception as error:
                    log_safe("sms_login_failed:" + type(error).__name__)
                    self._send_json(502, {"error": {"code": "upstream", "message": "登录失败，请稍后重试"}})
                return
            series_id = str(payload.get("seriesId") or "").strip()
            if parsed.path == "/detail-fields":
                if not SERIES_RE.fullmatch(series_id):
                    self._send_json(400, {"error": {"code": "invalid_input", "message": "invalid seriesId"}})
                    return
                try:
                    self._send_json(200, service.detail_fields(series_id))
                except Exception as error:
                    log_safe("detail_fields_failed:" + type(error).__name__)
                    self._send_json(502, {"error": {"code": "upstream", "message": "detail fields unavailable"}})
                return
            vid = str(payload.get("vid") or "").strip()
            vid = str(payload.get("vid") or "").strip()
            if not SERIES_RE.fullmatch(series_id) or not EPISODE_ID_RE.fullmatch(vid):
                self._send_json(400, {"error": {"code": "invalid_input", "message": "invalid play request"}})
                return
            try:
                result = service.play(series_id, vid, cookie, token)
            except Exception as error:
                diagnostic = getattr(error, "diagnostic", None)
                extra = ""
                if isinstance(diagnostic, dict):
                    parts = []
                    for key in ("http_status", "body_bytes", "code"):
                        if key in diagnostic and isinstance(diagnostic.get(key), (int, str)):
                            parts.append(f"{key}={diagnostic[key]}")
                    if parts:
                        extra = " " + " ".join(parts)
                log_safe("play_failed:" + type(error).__name__ + extra)
                self._send_json(502, {"error": {"code": "upstream", "message": "红果 App 播放解析暂不可用"}})
                return
            self._send_json(200, result)

    return Handler


def write_config(data_dir: Path) -> None:
    data_dir.mkdir(parents=True, exist_ok=True)
    config_path = data_dir / "content-config.json"
    config_path.write_text(json.dumps(APP_CONFIG, ensure_ascii=False), encoding="utf-8")


def main() -> int:
    parser = argparse.ArgumentParser()
    parser.add_argument("--runtime-dir", required=True)
    parser.add_argument("--data-dir", required=True)
    parser.add_argument("--service-dir", default="")
    args = parser.parse_args()

    script_dir = Path(__file__).resolve().parent
    service_dir = Path(args.service_dir).resolve() if args.service_dir else (script_dir / "service")
    required = ["device_identity.py", "device_registration.py", "network.py", "vendor/hongguo.py", "vendor/desktop_account.py"]
    if any(not (service_dir / name).is_file() for name in required):
        log_safe("reference_service_missing")
        return 2
    runtime_dir = Path(args.runtime_dir).resolve()
    data_dir = Path(args.data_dir).resolve()
    write_config(data_dir)

    os.environ.update(
        HG_DATA_DIR=str(data_dir),
        HG_RUNTIME_DIR=str(runtime_dir),
        HONGGUO_DATA_DIR=str(data_dir),
        HONGGUO_CONTENT_CONFIG=str(data_dir / "content-config.json"),
        HG_PROXY_MODE="direct",
        IMPERSONATE="",
        DEVICE_POOL_SIZE="0",
    )
    for name in ("REDIS_URL", "API_KEYS", "HONGGUO_PROXY", "HONGGUO_ACCOUNT_FILE",
                 "HONGGUO_DEVICE_FILE", "HONGGUO_MFA_FILE", "HONGGUO_ACCOUNT_LOG"):
        os.environ.pop(name, None)
    sys.path.insert(0, str(service_dir))

    os.makedirs(data_dir, exist_ok=True)
    service = AppService(runtime_dir, data_dir, service_dir)
    try:
        service.start_signer()
    except SignerError as error:
        log_safe(str(error))
        return 3

    token = secrets.token_hex(32)
    try:
        server = BridgeHTTPServer(("127.0.0.1", 0), make_handler(service, token))
    except OSError:
        service.close()
        log_safe("http_bind_failed")
        return 4
    port = server.server_address[1]
    threading.Thread(target=server.serve_forever, daemon=True, name="bridge-http").start()
    # The ready handshake is the only line ever written to stdout.
    sys.stdout.write(json.dumps({"ready": True, "port": port, "token": token}, separators=(",", ":")) + "\n")
    sys.stdout.flush()

    stop = threading.Event()

    def watch_parent():
        try:
            while True:
                chunk = sys.stdin.buffer.read(1)
                if not chunk:
                    break
        except Exception:
            pass
        stop.set()

    threading.Thread(target=watch_parent, daemon=True, name="bridge-parent-watch").start()

    def handle_signal(signum, frame):
        stop.set()

    for sig in (signal.SIGINT, signal.SIGTERM):
        try:
            signal.signal(sig, handle_signal)
        except Exception:
            pass

    try:
        while not stop.wait(0.5):
            pass
    finally:
        try:
            server.shutdown()
            server.server_close()
        except Exception:
            pass
        service.close()
    os._exit(0)


if __name__ == "__main__":
    try:
        sys.exit(main())
    except SystemExit:
        raise
    except Exception as error:
        log_safe("fatal:" + type(error).__name__)
        sys.exit(1)
