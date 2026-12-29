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
import copy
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

MFA_CHALLENGE_TTL_SECONDS = 900
MFA_MAX_CHALLENGES = 64
MFA_MAX_CHALLENGES_PER_MOBILE = 3
MFA_MAX_CHALLENGES_PER_ORIGIN = 8
MFA_CHALLENGE_ID_RE = re.compile(r"^[A-Za-z0-9_-]{1,128}$")
MFA_MOBILE_RE = re.compile(r"^1[3-9][0-9]{9}$")
MFA_CODE_RE = re.compile(r"^[0-9]{4,8}$")
MFA_DIRECTION_RECIPIENT_RE = re.compile(r"^\+?[0-9]{3,24}$")
MFA_MAX_DIRECTIONS = 5
MFA_MAX_DIRECTION_TEXT = 256
MFA_ERROR_CODES = (2046, 2139, 2148, 4023)
MFA_GUIDANCE_MESSAGE = "使用登录手机号的系统短信应用发送以下文字，然后在当前页面完成验证。无需安装红果手机应用。"
MFA_PENDING_MESSAGE = "尚未确认收到验证短信，请确认已向指定号码发送短信后稍后再试"
MFA_UNSUPPORTED_MESSAGE = "该账号要求的安全验证方式暂不支持，无法通过短信验证完成绑定"
MFA_CONTEXT_MISSING_MESSAGE = "安全验证上下文缺失，请重新发送验证码后重试"
MFA_ERROR_MESSAGES = {
    "mfa_expired": "安全验证已过期，请重新发送验证码后重试",
    "mfa_account_changed": "验证手机号或登录会话已变更，请重新发送验证码",
    "mfa_unsupported": MFA_UNSUPPORTED_MESSAGE,
    "mfa_invalid_code": "验证码不正确或安全验证未通过，请核对原短信验证码后重试",
    "mfa_failed": "安全验证未通过，请稍后重试",
    "mfa_context_missing": MFA_CONTEXT_MISSING_MESSAGE,
}

ACCOUNT_AVATAR_MAX_CHARS = 2000
ACCOUNT_PROFILE_ERROR = "账号信息暂时无法获取"

QR_ATTEMPT_RE = re.compile(r"^[a-f0-9]{32}$")
QR_POLL_AFTER = 1.5
QR_MAX_IMAGE_DATA_URL = 700 * 1024
QR_MAX_COOKIE_BYTES = 16384
QR_MAX_TOKEN_BYTES = 8192
QR_MAX_UID_CHARS = 512
QR_MAX_USER_NAME_CHARS = 200
QR_STATUS_MESSAGES = {
    "waiting": "使用红果短剧 App 扫码登录",
    "scanned": "已扫码，请在红果短剧 App 中确认登录",
    "verifying": "手机已确认，正在连接账号",
    "confirmed": "扫码登录成功，已连接手机历史与收藏",
    "expired": "二维码已失效，请刷新二维码",
    "cancelled": "已取消扫码登录，请刷新二维码重试",
    "failed": "扫码登录暂时无法完成，请刷新二维码重试",
}
QR_ERROR_MESSAGES = {
    "QR_NETWORK": "暂时无法连接红果扫码登录服务，请稍后重试",
    "QR_INVALID_RESPONSE": "扫码登录服务返回异常，请刷新二维码",
    "QR_VERIFICATION_REQUIRED": "官网要求额外安全验证，请稍后刷新或使用验证码登录",
    "QR_UPSTREAM_REJECTED": "官网暂时无法完成扫码登录，请刷新或使用验证码登录",
    "QR_EXPIRED": "二维码已失效，请刷新二维码",
    "QR_INVALID_REDIRECT": "扫码登录的授权地址无效",
    "QR_AUTHORIZATION_FAILED": "手机已确认，但官网登录授权暂时无法完成，请重试",
    "QR_INCOMPLETE_SESSION": "手机已确认，但官网没有返回可用登录态，请重新扫码",
    "QR_MOBILE_SESSION_UNAVAILABLE": "扫码账号暂时无法连接手机账号数据，请使用验证码登录",
    "QR_LOGIN_FAILED": "扫码登录暂时无法完成，请刷新二维码重试",
    "QR_FAILED": "扫码登录暂时不可用，请稍后重试",
    "QR_CANCELLED": "已取消扫码登录，请刷新二维码重试",
    "ACCOUNT_CHANGED": "账号已切换，已取消之前的扫码登录",
    "SERVICE_STOPPING": "播放服务正在退出",
    "INPUT_INVALID": "扫码登录标识不正确",
    "QR_NOT_FOUND": "二维码已失效，请刷新二维码",
}


def log_safe(message: str) -> None:
    # Only fixed, non-sensitive diagnostics are written to stderr.
    sys.stderr.write("hongguo-bridge: " + message + "\n")
    sys.stderr.flush()


def mask_mobile(value) -> str:
    text = re.sub(r"\D", "", str(value or ""))
    if len(text) < 7:
        return "***"
    return text[:3] + "****" + text[-4:]


def _is_mfa_code(value) -> bool:
    try:
        return int(value) in MFA_ERROR_CODES
    except (TypeError, ValueError):
        return False


def _mfa_error(code: str, message: str = "") -> dict:
    text = message or MFA_ERROR_MESSAGES.get(code, MFA_ERROR_MESSAGES["mfa_failed"])
    return {
        "ok": False,
        "status": "error",
        "errorCode": code,
        "error": text,
        "message": text,
    }


def _mfa_context_present(context) -> bool:
    if not isinstance(context, dict) or not context:
        return False
    if context.get("verifyWays") or context.get("verify_ways"):
        return True
    if context.get("bizParams") or context.get("biz_params"):
        return True
    if context.get("smsCodeKey") or context.get("sms_code_key"):
        return True
    return bool(context.get("schema") and context.get("url"))


def _extract_mfa_directions(context):
    """Return (has_ways, has_supported_way, directions) from an MFA context."""
    if not isinstance(context, dict):
        return False, False, []
    raw_ways = context.get("verifyWays")
    if not isinstance(raw_ways, list):
        raw_ways = context.get("verify_ways")
    if not isinstance(raw_ways, list):
        raw_ways = []
    ways = [way for way in raw_ways if isinstance(way, dict)]
    if not ways:
        return False, False, []
    supported = False
    directions = []
    seen = set()
    for way in ways:
        name = str(way.get("way") or way.get("verify_way") or "").strip()
        if name != "mobile_up_sms_verify":
            continue
        supported = True
        recipient = str(
            way.get("channelMobile") or way.get("channel_mobile") or way.get("mobile") or ""
        ).strip()
        if not MFA_DIRECTION_RECIPIENT_RE.fullmatch(recipient):
            continue
        text = str(way.get("smsContent") or way.get("sms_content") or "").strip()
        if not text:
            continue
        text = "".join(ch for ch in text if ord(ch) >= 32 and ord(ch) != 127).strip()
        if not text or len(text) > MFA_MAX_DIRECTION_TEXT:
            continue
        key = (recipient, text)
        if key in seen:
            continue
        seen.add(key)
        directions.append({"recipient": recipient, "text": text})
        if len(directions) >= MFA_MAX_DIRECTIONS:
            break
    return True, supported, directions


def _mfa_context_outcome(context):
    """Classify an upstream MFA context as ('ok', directions) or an error code."""
    if not _mfa_context_present(context):
        return "mfa_context_missing", []
    has_ways, has_supported, directions = _extract_mfa_directions(context)
    if not has_ways or not has_supported or not directions:
        return "mfa_unsupported", []
    return "ok", directions


def _qr_bounded_text(value, limit: int) -> str:
    if not isinstance(value, str):
        return ""
    text = "".join(ch for ch in value if ord(ch) >= 32 and ord(ch) != 127).strip()
    return text[:limit]


def _qr_bounded_secret(value, limit: int) -> str:
    if not isinstance(value, str) or len(value) > limit:
        return ""
    if any(ord(ch) < 32 or ord(ch) == 127 for ch in value):
        return ""
    return value


def _profile_clean_text(value, limit: int) -> str:
    if isinstance(value, bool) or value is None:
        return ""
    if isinstance(value, int):
        text = str(value)
    elif isinstance(value, str):
        text = value
    else:
        return ""
    text = "".join(ch for ch in text if ord(ch) >= 32 and ord(ch) != 127).strip()
    return text[:limit]


def _profile_avatar(value) -> str:
    """Validate and normalize an upstream avatar URL (http -> https)."""
    if not isinstance(value, str):
        return ""
    text = value
    if not text or len(text) > ACCOUNT_AVATAR_MAX_CHARS:
        return ""
    if any(ord(ch) <= 0x20 or ord(ch) == 0x7F or ch.isspace() for ch in text):
        return ""
    if not text.startswith(("http://", "https://")):
        return ""
    try:
        parsed = urlsplit(text)
    except Exception:
        return ""
    if parsed.scheme not in ("http", "https") or not parsed.netloc:
        return ""
    if text.startswith("http://"):
        text = "https://" + text[len("http://"):]
    return text


def _extract_profile(payload):
    """Return bounded profile fields from /reading/user/info/v or None."""
    if not isinstance(payload, dict):
        return None
    data = payload.get("data")
    if not isinstance(data, dict):
        return None
    uid = ""
    for key in ("user_id", "user_id_str", "uid"):
        candidate = _profile_clean_text(data.get(key), QR_MAX_UID_CHARS)
        if candidate and candidate not in ("0", "-1"):
            uid = candidate
            break
    user_name = ""
    for key in ("user_name", "name"):
        candidate = _profile_clean_text(data.get(key), QR_MAX_USER_NAME_CHARS)
        if candidate:
            user_name = candidate
            break
    avatar = _profile_avatar(data.get("expand_avatar_url")) or _profile_avatar(
        data.get("avatar_url")
    )
    return {"uid": uid, "userName": user_name, "avatar": avatar}


def _fetch_profile_with_sdk(sdk, cookie, token):
    previous_loader = getattr(sdk, "session_loader", None)
    sdk.session_loader = lambda: {"cookie": cookie or "", "token": token or ""}
    try:
        payload = sdk.api(
            "GET", "/reading/user/info/v", max_retries=1, max_hosts=1
        )
    except Exception:
        return None
    finally:
        try:
            sdk.session_loader = previous_loader
        except Exception:
            pass
    return _extract_profile(payload)


def _qr_error_parts(code, fallback_code: str = "QR_FAILED"):
    code_text = str(code or "")
    if code_text not in QR_ERROR_MESSAGES:
        code_text = fallback_code if fallback_code in QR_ERROR_MESSAGES else "QR_FAILED"
    return code_text, QR_ERROR_MESSAGES[code_text]


def _qr_start_failure(code: str = "QR_FAILED") -> dict:
    code_text, message = _qr_error_parts(code)
    return {
        "ok": False,
        "status": "failed",
        "error": {"code": code_text, "message": message},
        "message": message,
    }


def _qr_status_terminal(attempt_id: str, status: str, code: str = "") -> dict:
    if status == "expired":
        code_text, message = "QR_EXPIRED", QR_ERROR_MESSAGES["QR_EXPIRED"]
    elif status == "cancelled":
        if code not in ("ACCOUNT_CHANGED", "QR_CANCELLED"):
            code = "QR_CANCELLED"
        code_text, message = _qr_error_parts(code, "QR_CANCELLED")
    else:
        status = "failed"
        code_text, message = _qr_error_parts(code, "QR_LOGIN_FAILED")
        if code_text in ("QR_EXPIRED", "QR_NOT_FOUND", "QR_CANCELLED", "ACCOUNT_CHANGED"):
            code_text, message = "QR_LOGIN_FAILED", QR_ERROR_MESSAGES["QR_LOGIN_FAILED"]
    return {
        "ok": False,
        "attemptId": attempt_id,
        "status": status,
        "message": message,
        "error": {"code": code_text, "message": message},
    }


def _qr_start_payload(result) -> dict:
    if not isinstance(result, dict):
        return _qr_start_failure("QR_INVALID_RESPONSE")
    status = str(result.get("status") or "")
    attempt_id = str(result.get("attemptId") or "")
    if status == "waiting" and QR_ATTEMPT_RE.fullmatch(attempt_id):
        image = result.get("imageDataUrl")
        if (isinstance(image, str) and len(image) <= QR_MAX_IMAGE_DATA_URL
                and image.startswith(("data:image/png;base64,", "data:image/jpeg;base64,"))):
            try:
                expires_at = max(0, int(result.get("expiresAt") or 0))
            except (TypeError, ValueError, OverflowError):
                expires_at = 0
            return {
                "ok": True,
                "attemptId": attempt_id,
                "status": "waiting",
                "imageDataUrl": image,
                "expiresAt": expires_at,
                "pollAfter": QR_POLL_AFTER,
                "message": QR_STATUS_MESSAGES["waiting"],
            }
    if status in ("expired", "cancelled", "failed"):
        error = result.get("error") if isinstance(result.get("error"), dict) else {}
        return _qr_start_failure(str(error.get("code") or ""))
    return _qr_start_failure("QR_INVALID_RESPONSE")


def _qr_status_payload(attempt_id: str, result, avatar=None) -> dict:
    if not isinstance(result, dict):
        return _qr_status_terminal(attempt_id, "failed", "QR_LOGIN_FAILED")
    status = str(result.get("status") or "")
    if status in ("waiting", "scanned", "verifying"):
        try:
            expires_at = max(0, int(result.get("expiresAt") or 0))
        except (TypeError, ValueError, OverflowError):
            expires_at = 0
        payload = {
            "ok": True,
            "attemptId": attempt_id,
            "status": status,
            "expiresAt": expires_at,
            "pollAfter": QR_POLL_AFTER,
            "message": QR_STATUS_MESSAGES[status],
        }
        image = result.get("imageDataUrl")
        if (isinstance(image, str) and len(image) <= QR_MAX_IMAGE_DATA_URL
                and image.startswith(("data:image/png;base64,", "data:image/jpeg;base64,"))):
            payload["imageDataUrl"] = image
        return payload
    if status == "confirmed":
        session = result.get("session") if isinstance(result.get("session"), dict) else {}
        avatar_value = result.get("avatar") if avatar is None else avatar
        return {
            "ok": True,
            "attemptId": attempt_id,
            "status": "confirmed",
            "message": QR_STATUS_MESSAGES["confirmed"],
            "cookie": _qr_bounded_secret(session.get("cookie"), QR_MAX_COOKIE_BYTES),
            "token": _qr_bounded_secret(session.get("token"), QR_MAX_TOKEN_BYTES),
            "uid": _qr_bounded_text(session.get("uid") or session.get("user_id"), QR_MAX_UID_CHARS),
            "userName": _qr_bounded_text(session.get("userName") or session.get("user_name"), QR_MAX_USER_NAME_CHARS),
            "avatar": _profile_avatar(avatar_value),
        }
    if status in ("expired", "cancelled", "failed"):
        error = result.get("error") if isinstance(result.get("error"), dict) else {}
        return _qr_status_terminal(attempt_id, status, str(error.get("code") or ""))
    return _qr_status_terminal(attempt_id, "failed", "QR_LOGIN_FAILED")


class _MfaConcurrencyAdapter:
    """Per-challenge busy state is enforced by AppService.

    desktop_account.verify_mfa guards a process-wide non-blocking RLock so only
    one verification can run globally. Replacing it with this adapter lets
    independent challenges verify concurrently while AppService returns pending
    (busy) for duplicate requests on the same challenge.
    """

    def acquire(self, blocking=True):
        return True

    def release(self):
        pass

    def __enter__(self):
        return self

    def __exit__(self, exc_type, exc, tb):
        return False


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
        self.qr_manager = None
        self.mfa_lock = threading.RLock()
        self.mfa_challenges = {}
        self.mfa_ttl_seconds = None
        self.mfa_max_challenges = None
        self.mfa_max_per_mobile = None
        self.mfa_max_per_origin = None
        self._mfa_clock = None
        self._adapter_local = threading.local()
        self.last_sms_diag = {"headers": [], "keys": [], "tokenPath": ""}
        self.media = MediaStore(data_dir)

    def start_signer(self) -> None:
        self.signer.start()

    def signer_alive(self) -> bool:
        return self.signer.alive()

    def close(self) -> None:
        with self.lock:
            qr_manager = getattr(self, "qr_manager", None)
            self.qr_manager = None
            try:
                if self.registrar is not None:
                    self.registrar.close()
            except Exception:
                pass
            self.registrar = None
            self.signer.stop()
        if qr_manager is not None:
            try:
                qr_manager.close()
            except Exception:
                pass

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
        adapter = self._adapter_local

        def load_session():
            handler = getattr(adapter, "load_session", None)
            if callable(handler):
                return handler()
            with self.lock:
                return dict(self.account_session)

        def save_session(data):
            handler = getattr(adapter, "save_session", None)
            if callable(handler):
                handler(data)
                return
            with self.lock:
                self.account_session.clear()
                if isinstance(data, dict):
                    self.account_session.update(dict(data))

        def clear_session():
            handler = getattr(adapter, "clear_session", None)
            if callable(handler):
                handler()
                return
            with self.lock:
                self.account_session.clear()
                self._invalidate_mfa_challenges(clear_all=True)

        def load_mfa():
            handler = getattr(adapter, "load_mfa", None)
            if callable(handler):
                return handler()
            return {}

        def save_mfa(value):
            handler = getattr(adapter, "save_mfa", None)
            if callable(handler):
                handler(value)
                return
            # MFA contexts live only in AppService.mfa_challenges; never on disk.

        def clear_mfa():
            handler = getattr(adapter, "clear_mfa", None)
            if callable(handler):
                handler()
                return

        account.load_session = load_session
        account.save_session = save_session
        account.clear_session = clear_session
        account.load_mfa = load_mfa
        account.save_mfa = save_mfa
        account.clear_mfa = clear_mfa
        account._mfa_lock = _MfaConcurrencyAdapter()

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
                try:
                    adapter.diag = diag
                except Exception:
                    pass
                return result
            account._extract_session = patched_extract
        self.account = account
        return account

    def _qr_identity(self) -> str:
        try:
            account = self.account
            if account is None:
                with self.lock:
                    account = self._ensure_account_locked()
            return account._session_identity(account.load_session() or {})
        except Exception:
            return ""

    def _qr_commit_session(self, candidate, origin_identity: str) -> dict:
        from qr_login import QrLoginError
        with self.lock:
            account = self.account or self._ensure_account_locked()
            try:
                current = account.load_session() or {}
            except Exception:
                current = {}
            try:
                current_identity = account._session_identity(current)
            except Exception:
                current_identity = ""
            if current_identity != origin_identity:
                raise QrLoginError("ACCOUNT_CHANGED", "账号已切换，已取消之前的扫码登录", 409)
            session = dict(candidate) if isinstance(candidate, dict) else {}
            cookie = session.get("cookie") if isinstance(session.get("cookie"), str) else ""
            token = session.get("token") if isinstance(session.get("token"), str) else ""
            if len(cookie) > QR_MAX_COOKIE_BYTES or len(token) > QR_MAX_TOKEN_BYTES:
                raise QrLoginError("QR_INVALID_RESPONSE", "扫码登录返回的登录态异常，请重试")
            if any(ord(ch) < 32 or ord(ch) == 127 for ch in cookie + token):
                raise QrLoginError("QR_INVALID_RESPONSE", "扫码登录返回的登录态异常，请重试")
            if not cookie and not token:
                raise QrLoginError("QR_INCOMPLETE_SESSION", "手机已确认，但官网没有返回可用登录态，请重新扫码")
            account.save_session(session)
            self._invalidate_mfa_challenges(clear_all=True)
            try:
                saved = account.load_session() or {}
            except Exception:
                saved = session
            if not isinstance(saved, dict) or not saved:
                saved = session
            return {
                "cookie": _qr_bounded_secret(saved.get("cookie"), QR_MAX_COOKIE_BYTES),
                "token": _qr_bounded_secret(saved.get("token"), QR_MAX_TOKEN_BYTES),
                "uid": _qr_bounded_text(saved.get("uid") or saved.get("user_id") or "", QR_MAX_UID_CHARS),
                "userName": _qr_bounded_text(
                    saved.get("user_name") or saved.get("userName") or "", QR_MAX_USER_NAME_CHARS
                ),
            }

    def _ensure_qr_manager(self):
        with self.lock:
            account = self._ensure_account_locked()
            if self.qr_manager is None:
                from qr_login import QrLoginManager, OfficialQrTransport
                self.qr_manager = QrLoginManager(
                    account,
                    commit_session=self._qr_commit_session,
                    current_identity=self._qr_identity,
                    transport_factory=OfficialQrTransport,
                )
            return self.qr_manager

    def qr_start(self) -> dict:
        try:
            from qr_login import QrLoginError
        except Exception:
            return _qr_start_failure("QR_FAILED")
        try:
            manager = self._ensure_qr_manager()
            result = manager.create()
        except QrLoginError as error:
            return _qr_start_failure(str(getattr(error, "code", "") or "QR_FAILED"))
        except Exception:
            return _qr_start_failure("QR_FAILED")
        return _qr_start_payload(result)

    def qr_status(self, attempt_id: str) -> dict:
        with self.lock:
            manager = self.qr_manager
        if manager is None:
            return _qr_status_terminal(attempt_id, "expired", "QR_EXPIRED")
        try:
            from qr_login import QrLoginError
        except Exception:
            return _qr_status_terminal(attempt_id, "failed", "QR_LOGIN_FAILED")
        try:
            result = manager.status(attempt_id, consume_session=True)
        except QrLoginError as error:
            code = str(getattr(error, "code", "") or "")
            if code in ("QR_NOT_FOUND", "INPUT_INVALID"):
                return _qr_status_terminal(attempt_id, "expired", "QR_EXPIRED")
            return _qr_status_terminal(attempt_id, "failed", code)
        except Exception:
            return _qr_status_terminal(attempt_id, "failed", "QR_LOGIN_FAILED")
        if isinstance(result, dict) and str(result.get("status") or "") == "confirmed":
            session = result.get("session") if isinstance(result.get("session"), dict) else {}
            cookie = _qr_bounded_secret(session.get("cookie"), QR_MAX_COOKIE_BYTES)
            token = _qr_bounded_secret(session.get("token"), QR_MAX_TOKEN_BYTES)
            avatar = ""
            if cookie or token:
                profile = self._fetch_profile(cookie, token)
                if isinstance(profile, dict):
                    avatar = profile.get("avatar", "")
            return _qr_status_payload(attempt_id, result, avatar=avatar)
        return _qr_status_payload(attempt_id, result)

    def _fetch_profile(self, cookie, token):
        """Fetch bounded profile fields for a signed-in session without logging."""
        cookie = cookie if isinstance(cookie, str) else ""
        token = token if isinstance(token, str) else ""
        if not cookie and not token:
            return None
        lock = getattr(self, "lock", None)
        try:
            sdk = getattr(self, "sdk", None)
            if sdk is None:
                ensure = getattr(self, "_ensure_locked", None)
                if not callable(ensure):
                    return None
                if lock is not None:
                    with lock:
                        sdk = ensure()
                else:
                    sdk = ensure()
            if sdk is None:
                return None
            if lock is not None:
                with lock:
                    return _fetch_profile_with_sdk(sdk, cookie, token)
            return _fetch_profile_with_sdk(sdk, cookie, token)
        except Exception:
            return None

    def account_profile(self, cookie: str, token: str) -> dict:
        if not isinstance(cookie, str) or not isinstance(token, str):
            return {"ok": False, "error": ACCOUNT_PROFILE_ERROR}
        if len(cookie) > QR_MAX_COOKIE_BYTES or len(token) > QR_MAX_TOKEN_BYTES:
            return {"ok": False, "error": ACCOUNT_PROFILE_ERROR}
        if any(ord(ch) < 32 or ord(ch) == 127 for ch in cookie + token):
            return {"ok": False, "error": ACCOUNT_PROFILE_ERROR}
        if not cookie.strip() and not token.strip():
            return {"ok": False, "error": ACCOUNT_PROFILE_ERROR}
        profile = self._fetch_profile(cookie, token)
        if not isinstance(profile, dict):
            return {"ok": False, "error": ACCOUNT_PROFILE_ERROR}
        return {
            "ok": True,
            "uid": profile.get("uid", ""),
            "userName": profile.get("userName", ""),
            "avatar": profile.get("avatar", ""),
        }

    def _mfa_now(self) -> float:
        clock = getattr(self, "_mfa_clock", None)
        if callable(clock):
            try:
                return float(clock())
            except Exception:
                pass
        return time.time()

    def _mfa_ttl_value(self) -> float:
        value = getattr(self, "mfa_ttl_seconds", None)
        if value is None:
            value = MFA_CHALLENGE_TTL_SECONDS
        try:
            return float(value)
        except (TypeError, ValueError):
            return float(MFA_CHALLENGE_TTL_SECONDS)

    def _mfa_limit_value(self, name: str, default: int) -> int:
        value = getattr(self, name, None)
        if value is None:
            value = default
        try:
            return max(1, int(value))
        except (TypeError, ValueError):
            return max(1, int(default))

    def _mfa_cleanup_locked(self, now: float) -> None:
        ttl = self._mfa_ttl_value()
        for cid, record in list(self.mfa_challenges.items()):
            try:
                created = float(record.get("createdAt", 0))
            except (TypeError, ValueError):
                created = 0.0
            if now - created >= ttl:
                self.mfa_challenges.pop(cid, None)

    def _mfa_invalidate_locked(self, mobile: str = "", origin=None) -> None:
        for cid, record in list(self.mfa_challenges.items()):
            if (mobile and record.get("mobile") == mobile) or (
                origin is not None and record.get("originIdentity") == origin
            ):
                self.mfa_challenges.pop(cid, None)

    def _evict_oldest_mfa_locked(self, predicate=None) -> None:
        candidates = []
        for cid, record in self.mfa_challenges.items():
            if predicate is None or predicate(record):
                try:
                    created = float(record.get("createdAt", 0))
                except (TypeError, ValueError):
                    created = 0.0
                candidates.append((created, cid))
        if candidates:
            _, cid = min(candidates)
            self.mfa_challenges.pop(cid, None)

    def _invalidate_mfa_challenges(self, mobile: str = "", origin=None, clear_all: bool = False) -> None:
        with self.mfa_lock:
            self._mfa_cleanup_locked(self._mfa_now())
            if clear_all:
                self.mfa_challenges.clear()
                return
            self._mfa_invalidate_locked(mobile=mobile, origin=origin)

    def _create_mfa_challenge(self, mobile: str, origin_identity: str, context):
        outcome, directions = _mfa_context_outcome(context)
        if outcome != "ok":
            return "", [], outcome
        now = self._mfa_now()
        with self.mfa_lock:
            self._mfa_cleanup_locked(now)
            self._mfa_invalidate_locked(mobile=mobile, origin=origin_identity)
            max_mobile = self._mfa_limit_value("mfa_max_per_mobile", MFA_MAX_CHALLENGES_PER_MOBILE)
            max_origin = self._mfa_limit_value("mfa_max_per_origin", MFA_MAX_CHALLENGES_PER_ORIGIN)
            max_total = self._mfa_limit_value("mfa_max_challenges", MFA_MAX_CHALLENGES)
            while sum(1 for rec in self.mfa_challenges.values() if rec.get("mobile") == mobile) >= max_mobile:
                self._evict_oldest_mfa_locked(lambda rec: rec.get("mobile") == mobile)
            while sum(1 for rec in self.mfa_challenges.values() if rec.get("originIdentity") == origin_identity) >= max_origin:
                self._evict_oldest_mfa_locked(lambda rec: rec.get("originIdentity") == origin_identity)
            while len(self.mfa_challenges) >= max_total:
                self._evict_oldest_mfa_locked(None)
            challenge_id = secrets.token_hex(16)
            while challenge_id in self.mfa_challenges:
                challenge_id = secrets.token_hex(16)
            self.mfa_challenges[challenge_id] = {
                "challengeId": challenge_id,
                "mobile": mobile,
                "originIdentity": origin_identity,
                "context": copy.deepcopy(context),
                "directions": [dict(item) for item in directions],
                "createdAt": now,
                "busy": False,
                "rechallenge": None,
            }
        return challenge_id, [dict(item) for item in directions], "ok"

    def _reset_adapter_local(self, adapter) -> None:
        for name in (
            "load_session", "save_session", "clear_session",
            "load_mfa", "save_mfa", "clear_mfa",
            "session", "session_saved", "diag", "mfa_cleared", "saved_mfa",
        ):
            try:
                delattr(adapter, name)
            except AttributeError:
                pass

    def _mfa_pending_response(self, record: dict, error_code: str = "mfa_pending", error_text: str = "") -> dict:
        if error_code == "busy":
            code = "busy"
            err = error_text or "上一次验证还在进行中，请稍候重试"
        else:
            code = "mfa_pending"
            err = error_text or "尚未确认收到上行短信，请稍后重试"
        return {
            "ok": False,
            "status": "mfaPending",
            "pending": True,
            "challengeId": str(record.get("challengeId") or ""),
            "mobile": mask_mobile(record.get("mobile")),
            "requiresManualSms": True,
            "directions": [dict(item) for item in (record.get("directions") or [])],
            "message": MFA_PENDING_MESSAGE,
            "error": err,
            "errorCode": code,
        }

    def send_code(self, mobile: str) -> dict:
        mobile = str(mobile or "").strip()
        if not MFA_MOBILE_RE.fullmatch(mobile):
            raise ValueError("invalid_mobile")
        with self.lock:
            account = self._ensure_account_locked()
            try:
                origin_identity = account._session_identity(account.load_session() or {})
            except Exception:
                origin_identity = ""
            self._invalidate_mfa_challenges(mobile=mobile, origin=origin_identity)
            result = account.send_code(mobile)
        return {
            "ok": bool(result.get("ok")),
            "error": str(result.get("error") or "")[:120],
            "errorCode": str(result.get("error_code") or "")[:64],
            "retryTime": _safe_int(result.get("retryTime") or 0),
            "hasTicket": bool(result.get("hasTicket")),
        }

    def sms_login(self, mobile: str, code: str) -> dict:
        mobile = str(mobile or "").strip()
        code = str(code or "").strip()
        if not MFA_MOBILE_RE.fullmatch(mobile):
            raise ValueError("invalid_mobile")
        if not MFA_CODE_RE.fullmatch(code):
            raise ValueError("invalid_code")
        local = self._adapter_local
        saved_context = {}
        diag = None
        with self.lock:
            account = self._ensure_account_locked()
            try:
                origin_identity = account._session_identity(account.load_session() or {})
            except Exception:
                origin_identity = ""
            self._invalidate_mfa_challenges(mobile=mobile, origin=origin_identity)
            self._reset_adapter_local(local)
            def _save_capture(value):
                saved_context.clear()
                if isinstance(value, dict):
                    saved_context.update(copy.deepcopy(value))
            def _clear_capture():
                saved_context.clear()
            local.load_mfa = lambda: {}
            local.save_mfa = _save_capture
            local.clear_mfa = _clear_capture
            try:
                result = account.sms_login(mobile, code)
                diag = getattr(local, "diag", None)
            finally:
                self._reset_adapter_local(local)
            if not isinstance(result, dict):
                return {"ok": False, "error": "登录失败，请稍后重试", "errorCode": "login_failed"}
            if result.get("mfaRequired") or _is_mfa_code(result.get("error_code") or result.get("errorCode")):
                try:
                    current_identity = account._session_identity(account.load_session() or {})
                except Exception:
                    current_identity = origin_identity
                if current_identity != origin_identity:
                    return _mfa_error("mfa_account_changed")
                context = result.get("mfa")
                if not isinstance(context, dict) or not context:
                    context = dict(saved_context)
                outcome, _ = _mfa_context_outcome(context)
                if outcome != "ok":
                    return _mfa_error(outcome)
                challenge_id, directions, outcome = self._create_mfa_challenge(
                    mobile, origin_identity, context
                )
                if outcome != "ok":
                    return _mfa_error(outcome)
                return {
                    "ok": False,
                    "status": "mfaRequired",
                    "mfaRequired": True,
                    "errorCode": "mfa_required",
                    "challengeId": challenge_id,
                    "mobile": mask_mobile(mobile),
                    "requiresManualSms": True,
                    "directions": directions,
                    "message": MFA_GUIDANCE_MESSAGE,
                }
            if not result.get("ok"):
                return {
                    "ok": False,
                    "error": str(result.get("error") or "登录失败")[:120],
                    "errorCode": str(result.get("error_code") or result.get("errorCode") or "")[:64],
                }
            self._invalidate_mfa_challenges(clear_all=True)
            session = account.load_session() or {}
            cookie = str(session.get("cookie") or "")
            token = str(session.get("token") or "")
            if not cookie and not token:
                return {"ok": False, "error": "登录未返回有效会话，请重试", "errorCode": "empty_session"}
            diag_info = diag if isinstance(diag, dict) else (getattr(self, "last_sms_diag", {}) or {})
            profile = self._fetch_profile(cookie, token)
            avatar = profile.get("avatar", "") if isinstance(profile, dict) else ""
            return {
                "ok": True,
                "cookie": cookie,
                "token": token,
                "uid": str(session.get("uid") or "")[:512],
                "userName": str(session.get("user_name") or "")[:200],
                "avatar": avatar,
                "diagHeaders": diag_info.get("headers") or [],
                "diagKeys": diag_info.get("keys") or [],
                "tokenPath": str(diag_info.get("tokenPath") or ""),
            }

    def _complete_mfa_success(self, account, record, challenge_id, origin_identity,
                              captured_session, session_saved, result, diag):
        session = captured_session if session_saved else {}
        if not session_saved:
            candidate = result.get("session")
            if isinstance(candidate, dict) and (candidate.get("cookie") or candidate.get("token")):
                session = dict(candidate)
            elif result.get("cookie") or result.get("token"):
                session = {
                    "cookie": result.get("cookie") or "",
                    "token": result.get("token") or "",
                    "uid": result.get("uid") or "",
                    "user_name": result.get("userName") or result.get("user_name") or "",
                }
            else:
                try:
                    loaded = account.load_session() or {}
                except Exception:
                    loaded = {}
                if isinstance(loaded, dict):
                    session = dict(loaded)
        cookie = str(session.get("cookie") or "")
        token = str(session.get("token") or "")
        if len(cookie) > 16384 or len(token) > 8192:
            raise RuntimeError("mfa_verify_session_too_large")
        if any(ord(ch) < 32 for ch in cookie) or any(ord(ch) < 32 for ch in token):
            raise RuntimeError("mfa_verify_session_invalid")
        if not cookie and not token:
            with self.mfa_lock:
                if self.mfa_challenges.get(challenge_id) is record:
                    self.mfa_challenges.pop(challenge_id, None)
            return _mfa_error("mfa_failed", "登录未返回有效会话，请重试")
        with self.lock:
            try:
                current_session = dict(account.load_session() or {})
            except Exception:
                current_session = dict(self.account_session)
            try:
                current_identity = account._session_identity(current_session or {})
            except Exception:
                current_identity = origin_identity
            if current_identity != origin_identity:
                with self.mfa_lock:
                    if self.mfa_challenges.get(challenge_id) is record:
                        self.mfa_challenges.pop(challenge_id, None)
                return _mfa_error("mfa_account_changed")
            with self.mfa_lock:
                current_record = self.mfa_challenges.get(challenge_id)
                if current_record is not record:
                    return _mfa_error("mfa_expired")
                now = self._mfa_now()
                ttl = self._mfa_ttl_value()
                try:
                    created = float(record.get("createdAt", 0))
                except (TypeError, ValueError):
                    created = 0.0
                if now - created >= ttl:
                    self.mfa_challenges.pop(challenge_id, None)
                    return _mfa_error("mfa_expired")
                self.mfa_challenges.pop(challenge_id, None)
                self.account_session.clear()
                self.account_session.update(dict(session))
        headers = []
        keys = []
        token_path = ""
        if isinstance(diag, dict):
            headers = [str(item)[:64] for item in (diag.get("headers") or [])][:40]
            keys = [str(item)[:160] for item in (diag.get("keys") or [])][:40]
            token_path = str(diag.get("tokenPath") or "")[:200]
        profile = self._fetch_profile(cookie, token)
        avatar = profile.get("avatar", "") if isinstance(profile, dict) else ""
        return {
            "ok": True,
            "cookie": cookie,
            "token": token,
            "uid": str(session.get("uid") or session.get("user_id") or "")[:512],
            "userName": str(session.get("user_name") or session.get("userName") or "")[:200],
            "avatar": avatar,
            "diagHeaders": headers,
            "diagKeys": keys,
            "tokenPath": token_path,
        }

    def verify_mfa(self, mobile: str, code: str, challenge_id: str) -> dict:
        mobile = str(mobile or "").strip()
        code = str(code or "").strip()
        challenge_id = str(challenge_id or "")
        if not MFA_MOBILE_RE.fullmatch(mobile):
            raise ValueError("invalid_mobile")
        if not MFA_CODE_RE.fullmatch(code):
            raise ValueError("invalid_code")
        if not MFA_CHALLENGE_ID_RE.fullmatch(challenge_id):
            raise ValueError("invalid_challenge_id")
        with self.lock:
            account = self._ensure_account_locked()
            try:
                shared_session = dict(account.load_session() or {})
            except Exception:
                shared_session = dict(self.account_session)
            try:
                origin_identity = account._session_identity(shared_session or {})
            except Exception:
                origin_identity = ""
        now = self._mfa_now()
        with self.mfa_lock:
            self._mfa_cleanup_locked(now)
            record = self.mfa_challenges.get(challenge_id)
            if record is None:
                return _mfa_error("mfa_expired")
            if record.get("mobile") != mobile:
                self.mfa_challenges.pop(challenge_id, None)
                return _mfa_error("mfa_account_changed")
            if record.get("originIdentity") != origin_identity:
                self.mfa_challenges.pop(challenge_id, None)
                return _mfa_error("mfa_account_changed")
            outcome, directions = _mfa_context_outcome(record.get("context"))
            if outcome != "ok":
                self.mfa_challenges.pop(challenge_id, None)
                return _mfa_error(outcome)
            record["directions"] = [dict(item) for item in directions]
            if record.get("busy"):
                return self._mfa_pending_response(record, "busy", "上一次验证还在进行中，请稍候重试")
            record["busy"] = True
            record["rechallenge"] = None
            call_context = copy.deepcopy(record.get("context") or {})
        local = self._adapter_local
        self._reset_adapter_local(local)
        local.session = dict(shared_session or {})
        local.session_saved = False
        local.mfa_cleared = False

        def _load_session():
            return dict(getattr(local, "session", shared_session) or {})

        def _save_session(data):
            local.session = dict(data) if isinstance(data, dict) else {}
            local.session_saved = True

        def _clear_session_local():
            local.session = {}
            local.session_saved = True

        def _load_mfa():
            with self.mfa_lock:
                current = self.mfa_challenges.get(challenge_id)
                if current is record:
                    return copy.deepcopy(record.get("context") or call_context)
            return copy.deepcopy(call_context)

        def _save_mfa(value):
            if not isinstance(value, dict) or not value:
                return
            copied = copy.deepcopy(value)
            with self.mfa_lock:
                current = self.mfa_challenges.get(challenge_id)
                if current is not record:
                    return
                record["rechallenge"] = copied
                _, _, new_directions = _extract_mfa_directions(copied)
                if new_directions:
                    record["context"] = copied
                    record["directions"] = new_directions

        def _clear_mfa_local():
            local.mfa_cleared = True

        local.load_session = _load_session
        local.save_session = _save_session
        local.clear_session = _clear_session_local
        local.load_mfa = _load_mfa
        local.save_mfa = _save_mfa
        local.clear_mfa = _clear_mfa_local
        diag = {}
        captured_session = {}
        session_saved = False
        try:
            try:
                result = account.verify_mfa(mobile, code)
            finally:
                diag = getattr(local, "diag", None) or {}
                captured_session = dict(getattr(local, "session", {}) or {})
                session_saved = bool(getattr(local, "session_saved", False))
                self._reset_adapter_local(local)
        except Exception:
            with self.mfa_lock:
                if self.mfa_challenges.get(challenge_id) is record:
                    record["busy"] = False
            raise
        try:
            if not isinstance(result, dict):
                raise RuntimeError("mfa_verify_invalid_result")
            if result.get("ok"):
                return self._complete_mfa_success(
                    account, record, challenge_id, origin_identity,
                    captured_session, session_saved, result, diag,
                )
            with self.lock:
                try:
                    current_session = dict(account.load_session() or {})
                except Exception:
                    current_session = dict(self.account_session)
                try:
                    current_identity = account._session_identity(current_session or {})
                except Exception:
                    current_identity = origin_identity
            if current_identity != origin_identity:
                with self.mfa_lock:
                    if self.mfa_challenges.get(challenge_id) is record:
                        self.mfa_challenges.pop(challenge_id, None)
                return _mfa_error("mfa_account_changed")
            error_code = str(result.get("error_code") or result.get("errorCode") or "")
            if error_code == "no_biz":
                with self.mfa_lock:
                    if self.mfa_challenges.get(challenge_id) is record:
                        self.mfa_challenges.pop(challenge_id, None)
                return _mfa_error("mfa_context_missing")
            pending = bool(result.get("pending")) or error_code == "busy" or _is_mfa_code(error_code)
            if pending:
                with self.mfa_lock:
                    if self.mfa_challenges.get(challenge_id) is not record:
                        return _mfa_error("mfa_expired")
                    ttl = self._mfa_ttl_value()
                    try:
                        created = float(record.get("createdAt", 0))
                    except (TypeError, ValueError):
                        created = 0.0
                    if self._mfa_now() - created >= ttl:
                        self.mfa_challenges.pop(challenge_id, None)
                        return _mfa_error("mfa_expired")
                    if _is_mfa_code(error_code):
                        rechallenge = record.get("rechallenge")
                        if not isinstance(rechallenge, dict):
                            self.mfa_challenges.pop(challenge_id, None)
                            return _mfa_error("mfa_context_missing")
                        new_outcome, new_directions = _mfa_context_outcome(rechallenge)
                        if new_outcome != "ok":
                            self.mfa_challenges.pop(challenge_id, None)
                            return _mfa_error(new_outcome)
                        record["context"] = copy.deepcopy(rechallenge)
                        record["directions"] = [dict(item) for item in new_directions]
                        return self._mfa_pending_response(
                            record, "mfa_pending",
                            "安全验证需要重新确认，请按最新指引发送短信后重试",
                        )
                    if error_code == "busy":
                        return self._mfa_pending_response(record, "busy")
                    return self._mfa_pending_response(record, "mfa_pending")
            if error_code in ("mfa_expired", "mfa_account_changed", "mfa_unsupported", "mfa_context_missing"):
                with self.mfa_lock:
                    if self.mfa_challenges.get(challenge_id) is record:
                        self.mfa_challenges.pop(challenge_id, None)
                return _mfa_error(error_code)
            if error_code in ("mfa_invalid_code", "mfa_failed"):
                return _mfa_error(error_code)
            if result.get("error") or result.get("error_code") or result.get("http") or result.get("description"):
                return _mfa_error("mfa_invalid_code")
            return _mfa_error("mfa_failed")
        finally:
            with self.mfa_lock:
                if self.mfa_challenges.get(challenge_id) is record:
                    record["busy"] = False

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
            if parsed.path not in ("/play", "/prepare", "/account", "/account/profile", "/detail-fields", "/account/send-code", "/account/login", "/account/mfa/verify", "/account/qr/start", "/account/qr/status"):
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
            if parsed.path == "/account/profile":
                content_type = str(self.headers.get("Content-Type") or "").split(";")[0].strip().lower()
                if content_type != "application/json":
                    self._send_json(400, {"error": {"code": "invalid_input", "message": "invalid content type"}})
                    return
                if any(key not in ("cookie", "token") for key in payload.keys()):
                    self._send_json(400, {"error": {"code": "invalid_input", "message": "invalid input"}})
                    return
                cookie_value = payload.get("cookie", "")
                token_value = payload.get("token", "")
                if not isinstance(cookie_value, str) or not isinstance(token_value, str):
                    self._send_json(400, {"error": {"code": "invalid_input", "message": "invalid input"}})
                    return
                if len(cookie_value) > QR_MAX_COOKIE_BYTES or len(token_value) > QR_MAX_TOKEN_BYTES:
                    self._send_json(400, {"error": {"code": "invalid_input", "message": "invalid credential"}})
                    return
                if any(ord(ch) < 32 or ord(ch) == 127 for ch in cookie_value + token_value):
                    self._send_json(400, {"error": {"code": "invalid_input", "message": "invalid credential"}})
                    return
                if not cookie_value.strip() and not token_value.strip():
                    self._send_json(400, {"error": {"code": "invalid_input", "message": "invalid credential"}})
                    return
                try:
                    profile_result = service.account_profile(cookie_value, token_value)
                except Exception as error:
                    log_safe("account_profile_failed:" + type(error).__name__)
                    profile_result = None
                if not isinstance(profile_result, dict) or profile_result.get("ok") is not True:
                    safe_profile = {"ok": False, "error": ACCOUNT_PROFILE_ERROR}
                else:
                    safe_profile = {
                        "ok": True,
                        "uid": _profile_clean_text(profile_result.get("uid"), QR_MAX_UID_CHARS),
                        "userName": _profile_clean_text(profile_result.get("userName"), QR_MAX_USER_NAME_CHARS),
                        "avatar": _profile_avatar(profile_result.get("avatar")),
                    }
                self._send_json(200, safe_profile)
                return
            if parsed.path == "/account/mfa/verify":
                content_type = str(self.headers.get("Content-Type") or "").split(";")[0].strip().lower()
                if content_type != "application/json":
                    self._send_json(400, {"error": {"code": "invalid_input", "message": "invalid content type"}})
                    return
                if any(key not in ("mobile", "code", "challengeId") for key in payload.keys()):
                    self._send_json(400, {"error": {"code": "invalid_input", "message": "invalid input"}})
                    return
                mobile = payload.get("mobile")
                code = payload.get("code")
                challenge_id = payload.get("challengeId")
                if not isinstance(mobile, str) or not isinstance(code, str) or not isinstance(challenge_id, str):
                    self._send_json(400, {"error": {"code": "invalid_input", "message": "invalid input"}})
                    return
                mobile = mobile.strip()
                code = code.strip()
                if not MFA_CHALLENGE_ID_RE.fullmatch(challenge_id):
                    self._send_json(400, {"error": {"code": "invalid_input", "message": "invalid input"}})
                    return
                try:
                    self._send_json(200, service.verify_mfa(mobile, code, challenge_id))
                except ValueError:
                    self._send_json(400, {"error": {"code": "invalid_input", "message": "手机号、验证码或挑战 ID 不正确"}})
                except Exception as error:
                    log_safe("mfa_verify_failed:" + type(error).__name__)
                    self._send_json(502, {"error": {"code": "upstream", "message": "安全验证失败，请稍后重试"}})
                return
            if parsed.path in ("/account/qr/start", "/account/qr/status"):
                content_type = str(self.headers.get("Content-Type") or "").split(";")[0].strip().lower()
                if content_type != "application/json":
                    self._send_json(400, {"error": {"code": "invalid_input", "message": "invalid content type"}})
                    return
                if parsed.path == "/account/qr/start":
                    if payload:
                        self._send_json(400, {"error": {"code": "invalid_input", "message": "invalid input"}})
                        return
                    try:
                        result = service.qr_start()
                    except Exception as error:
                        log_safe("qr_start_failed:" + type(error).__name__)
                        result = _qr_start_failure("QR_FAILED")
                    self._send_json(200, result)
                    return
                if set(payload.keys()) != {"attemptId"}:
                    self._send_json(400, {"error": {"code": "invalid_input", "message": "invalid input"}})
                    return
                attempt_id = payload.get("attemptId")
                if not isinstance(attempt_id, str) or not QR_ATTEMPT_RE.fullmatch(attempt_id):
                    self._send_json(400, {"error": {"code": "invalid_input", "message": "扫码登录标识不正确"}})
                    return
                try:
                    result = service.qr_status(attempt_id)
                except Exception as error:
                    log_safe("qr_status_failed:" + type(error).__name__)
                    result = _qr_status_terminal(attempt_id, "failed", "QR_LOGIN_FAILED")
                self._send_json(200, result)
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
