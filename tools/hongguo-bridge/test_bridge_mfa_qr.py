#!/usr/bin/env python3
"""Offline unit tests for the Hongguo bridge MFA and QR verification logic.

All accounts, phone numbers, codes, cookies, tokens and QR images in this
file are synthetic placeholders. No real upstream service, phone number,
verification code, or scan is used; the HTTP test only binds an ephemeral
loopback server.
"""
from __future__ import annotations

import copy
import json
import sys
import tempfile
import threading
import time
import unittest
import urllib.error
import urllib.request
from pathlib import Path

HERE = Path(__file__).resolve().parent
SERVICE_DIR = HERE / "service"
if str(HERE) not in sys.path:
    sys.path.insert(0, str(HERE))
if str(SERVICE_DIR) not in sys.path:
    sys.path.insert(0, str(SERVICE_DIR))

import bridge  # noqa: E402
import qr_login  # noqa: E402

SYNTHETIC_MOBILE = "13800000000"
SYNTHETIC_MOBILE_2 = "13900000000"
SYNTHETIC_CODE = "123456"
SYNTHETIC_COOKIE = "sessionid=synthetic-cookie-value"
SYNTHETIC_TOKEN = "synthetic-token-value"
SYNTHETIC_UID = "uid-synthetic-001"
SYNTHETIC_ATTEMPT_A = "0123456789abcdef0123456789abcdef"
SYNTHETIC_ATTEMPT_B = "fedcba9876543210fedcba9876543210"
SYNTHETIC_PNG = (
    "data:image/png;base64,"
    "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII="
)


def mfa_context(ways=None):
    if ways is None:
        ways = [
            {
                "way": "mobile_up_sms_verify",
                "channel_mobile": "10000000000",
                "sms_content": "HG VERIFY SYNTHETIC",
            }
        ]
    return {
        "verifyWays": ways,
        "smsCodeKey": "synthetic-sms-code-key",
        "bizParams": {"synthetic": "biz"},
        "verifyScene": "synthetic-scene",
    }


class FakeClock:
    def __init__(self, start=1000.0):
        self.value = float(start)

    def __call__(self):
        return self.value

    def advance(self, seconds):
        self.value += float(seconds)


class FakeAccount:
    def __init__(self, identity="identity-a"):
        self.session = {"uid": identity} if identity else {}
        self.identity_name = identity
        self.send_calls = []
        self.login_calls = []
        self.verify_calls = []
        self.login_queue = []
        self.verify_queue = []
        self.send_result = {"ok": True, "hasTicket": True, "retryTime": 60}

    def load_session(self):
        return dict(self.session)

    def save_session(self, data):
        self.session = dict(data or {})

    def clear_session(self):
        self.session = {}

    def _session_identity(self, session):
        return str((session or {}).get("uid") or "")

    def send_code(self, mobile):
        self.send_calls.append(mobile)
        result = self.send_result
        if isinstance(result, BaseException):
            raise result
        return dict(result)

    def sms_login(self, mobile, code):
        self.login_calls.append((mobile, code))
        if not self.login_queue:
            return {"ok": False, "error": "no configured result", "error_code": "synthetic"}
        item = self.login_queue.pop(0)
        if callable(item):
            item = item(self)
        if isinstance(item, BaseException):
            raise item
        return item

    def verify_mfa(self, mobile, code):
        self.verify_calls.append((mobile, code))
        if not self.verify_queue:
            return {"ok": False, "error_code": "mfa_failed"}
        item = self.verify_queue.pop(0)
        if callable(item):
            item = item(self)
        if isinstance(item, BaseException):
            raise item
        return item


class FakeSdk:
    def __init__(self, payload=None, error=None):
        self.payload = payload
        self.error = error
        self.calls = []
        self.session_loader = None

    def api(self, method, path, **kwargs):
        loader = self.session_loader
        session = loader() if callable(loader) else None
        self.calls.append(
            {"method": method, "path": path, "kwargs": dict(kwargs), "session": session}
        )
        if self.error is not None:
            raise self.error
        return copy.deepcopy(self.payload)


def make_service(clock=None, sdk=None):
    service = bridge.AppService.__new__(bridge.AppService)
    service.lock = threading.RLock()
    service.mfa_lock = threading.RLock()
    service.mfa_challenges = {}
    service.mfa_ttl_seconds = None
    service.mfa_max_challenges = None
    service.mfa_max_per_mobile = None
    service.mfa_max_per_origin = None
    service._mfa_clock = clock or FakeClock()
    service._adapter_local = threading.local()
    service.account_session = {}
    service.account = None
    service.sdk = sdk
    service.qr_manager = None
    service.last_sms_diag = {}
    fake = FakeAccount()
    service._fake_account = fake
    service._ensure_account_locked = lambda: fake
    service._ensure_locked = lambda: sdk
    return service, fake


def create_challenge(service, fake, mobile=SYNTHETIC_MOBILE, identity=None, context=None):
    if identity is not None:
        fake.session = {"uid": identity}
    fake.login_queue.append({"mfaRequired": True, "mfa": context or mfa_context()})
    result = service.sms_login(mobile, SYNTHETIC_CODE)
    assert result.get("status") == "mfaRequired", result
    return result


class BridgeMfaHelperTests(unittest.TestCase):
    def test_mask_mobile_and_mfa_error_are_redacted(self):
        self.assertEqual(bridge.mask_mobile(SYNTHETIC_MOBILE), "138****0000")
        self.assertEqual(bridge.mask_mobile("12345"), "***")
        for code in (2046, 2139, 2148, 4023, "2046"):
            self.assertTrue(bridge._is_mfa_code(code))
        for code in (0, 2000, "abc", None):
            self.assertFalse(bridge._is_mfa_code(code))
        err = bridge._mfa_error("mfa_expired")
        self.assertFalse(err["ok"])
        self.assertEqual(err["status"], "error")
        self.assertEqual(err["errorCode"], "mfa_expired")
        self.assertIn("过期", err["message"])
        self.assertNotIn("token", json.dumps(err, ensure_ascii=False))

    def test_extracts_supported_directions_and_rejects_unsupported(self):
        has_ways, supported, directions = bridge._extract_mfa_directions(
            mfa_context(
                [
                    {"verify_way": "face_verify", "channel_mobile": "1"},
                    {
                        "way": "mobile_up_sms_verify",
                        "channelMobile": " +10000000001 ",
                        "smsContent": "  HG VERIFY TEST  ",
                    },
                    {
                        "way": "mobile_up_sms_verify",
                        "channel_mobile": "10000000001",
                        "sms_content": "HG VERIFY TEST",
                    },
                    {
                        "way": "mobile_up_sms_verify",
                        "channel_mobile": "10000000005",
                        "sms_content": "A\tB\nC",
                    },
                    {"way": "mobile_up_sms_verify", "channel_mobile": "bad", "sms_content": "X"},
                    {"way": "mobile_up_sms_verify", "channel_mobile": "10000000002", "sms_content": "   "},
                    {"way": "mobile_up_sms_verify", "channel_mobile": "10000000003", "sms_content": "Y" * 257},
                ]
            )
        )
        self.assertTrue(has_ways)
        self.assertTrue(supported)
        # Duplicate (recipient, text) pairs are collapsed and control characters removed.
        self.assertEqual(
            directions,
            [
                {"recipient": "+10000000001", "text": "HG VERIFY TEST"},
                {"recipient": "10000000001", "text": "HG VERIFY TEST"},
                {"recipient": "10000000005", "text": "ABC"},
            ],
        )

        capped = bridge._extract_mfa_directions(
            mfa_context(
                [
                    {
                        "way": "mobile_up_sms_verify",
                        "channel_mobile": f"100000000{i:02d}",
                        "sms_content": f"TEXT {i}",
                    }
                    for i in range(8)
                ]
            )
        )
        self.assertEqual(len(capped[2]), 5)

        self.assertEqual(
            bridge._mfa_context_outcome({})[0], "mfa_context_missing"
        )
        self.assertEqual(
            bridge._mfa_context_outcome(
                mfa_context([{"way": "face_verify", "channel_mobile": "1"}])
            )[0],
            "mfa_unsupported",
        )
        self.assertEqual(
            bridge._mfa_context_outcome(
                mfa_context(
                    [{"way": "mobile_up_sms_verify", "channel_mobile": "100", "sms_content": ""}]
                )
            )[0],
            "mfa_unsupported",
        )
        outcome, dirs = bridge._mfa_context_outcome(mfa_context())
        self.assertEqual(outcome, "ok")
        self.assertEqual(
            dirs, [{"recipient": "10000000000", "text": "HG VERIFY SYNTHETIC"}]
        )


class BridgeMfaServiceTests(unittest.TestCase):
    def test_login_mfa_challenge_creation_memory_and_no_secret_leak(self):
        with tempfile.TemporaryDirectory() as tmp:
            service, fake = make_service()
            service.data_dir = Path(tmp)
            fake.login_queue.append({"mfaRequired": True, "mfa": mfa_context()})
            result = service.sms_login(SYNTHETIC_MOBILE, SYNTHETIC_CODE)
            self.assertEqual(list(Path(tmp).iterdir()), [])

        self.assertFalse(result["ok"])
        self.assertEqual(result["status"], "mfaRequired")
        self.assertTrue(result["mfaRequired"])
        self.assertRegex(result["challengeId"], r"^[A-Za-z0-9_-]{1,128}$")
        self.assertEqual(result["mobile"], "138****0000")
        self.assertTrue(result["requiresManualSms"])
        self.assertEqual(
            result["directions"],
            [{"recipient": "10000000000", "text": "HG VERIFY SYNTHETIC"}],
        )
        self.assertIn("验证", result["message"])
        serialized = json.dumps(result, ensure_ascii=False)
        for forbidden in (
            SYNTHETIC_MOBILE,
            SYNTHETIC_CODE,
            SYNTHETIC_COOKIE,
            SYNTHETIC_TOKEN,
            "verifyWays",
            "bizParams",
            "smsCodeKey",
        ):
            self.assertNotIn(forbidden, serialized)
        self.assertEqual(len(service.mfa_challenges), 1)
        record = service.mfa_challenges[result["challengeId"]]
        self.assertEqual(record["mobile"], SYNTHETIC_MOBILE)
        self.assertEqual(record["originIdentity"], "identity-a")
        self.assertEqual(service._mfa_now(), record["createdAt"])

        # A second challenge gets an unrelated random ID.
        fake.login_queue.append({"mfaRequired": True, "mfa": mfa_context()})
        factory = lambda current: {  # noqa: E731
            "mfaRequired": True,
            "mfa": mfa_context(
                [
                    {
                        "way": "mobile_up_sms_verify",
                        "channel_mobile": "10000000009",
                        "sms_content": "OTHER",
                    }
                ]
            ),
        }
        fake.login_queue[-1] = factory
        second = service.sms_login(SYNTHETIC_MOBILE, SYNTHETIC_CODE)
        self.assertNotEqual(second["challengeId"], result["challengeId"])
        self.assertEqual(len(service.mfa_challenges), 1)

    def test_login_unsupported_missing_context_and_account_change(self):
        service, fake = make_service()

        fake.login_queue.append(
            {
                "mfaRequired": True,
                "mfa": mfa_context(
                    [{"way": "face_verify", "channel_mobile": "1"}]
                ),
            }
        )
        unsupported = service.sms_login(SYNTHETIC_MOBILE, SYNTHETIC_CODE)
        self.assertFalse(unsupported["ok"])
        self.assertEqual(unsupported["errorCode"], "mfa_unsupported")
        self.assertIn("不支持", unsupported["message"])
        self.assertNotIn("challengeId", unsupported)
        self.assertEqual(len(service.mfa_challenges), 0)

        fake.login_queue.append({"mfaRequired": True, "error_code": 2046})
        missing = service.sms_login(SYNTHETIC_MOBILE, SYNTHETIC_CODE)
        self.assertEqual(missing["errorCode"], "mfa_context_missing")
        self.assertIn("上下文缺失", missing["message"])
        self.assertEqual(len(service.mfa_challenges), 0)

        fake.session = {"uid": "identity-a"}

        def change_account(_self):
            _self.session = {"uid": "identity-b"}
            return {"mfaRequired": True, "mfa": mfa_context()}

        fake.login_queue.append(change_account)
        changed = service.sms_login(SYNTHETIC_MOBILE, SYNTHETIC_CODE)
        self.assertEqual(changed["errorCode"], "mfa_account_changed")
        self.assertNotIn("challengeId", changed)
        self.assertEqual(len(service.mfa_challenges), 0)

    def test_login_non_mfa_regression_and_existing_challenge_cleanup(self):
        service, fake = make_service()
        create_challenge(service, fake)
        self.assertEqual(len(service.mfa_challenges), 1)

        factory = lambda current: {  # noqa: E731
            "ok": True,
            "session": {
                "cookie": SYNTHETIC_COOKIE,
                "token": SYNTHETIC_TOKEN,
                "uid": SYNTHETIC_UID,
                "user_name": "合成用户",
            },
        }
        fake.login_queue.append(factory)
        # Simulate the real adapter saving the session.
        def login_saves(_self):
            _self.session = {
                "cookie": SYNTHETIC_COOKIE,
                "token": SYNTHETIC_TOKEN,
                "uid": SYNTHETIC_UID,
                "user_name": "合成用户",
            }
            return {"ok": True}

        fake.login_queue[-1] = login_saves
        ok = service.sms_login(SYNTHETIC_MOBILE, SYNTHETIC_CODE)
        self.assertTrue(ok["ok"])
        self.assertEqual(ok["cookie"], SYNTHETIC_COOKIE)
        self.assertEqual(ok["token"], SYNTHETIC_TOKEN)
        self.assertEqual(ok["uid"], SYNTHETIC_UID)
        self.assertEqual(ok["userName"], "合成用户")
        self.assertEqual(len(service.mfa_challenges), 0)

        fake.login_queue.append({"ok": False, "error": "验证码错误", "error_code": "invalid_code"})
        failed = service.sms_login(SYNTHETIC_MOBILE, SYNTHETIC_CODE)
        self.assertFalse(failed["ok"])
        self.assertEqual(failed["error"], "验证码错误")
        self.assertNotIn("cookie", failed)
        self.assertNotIn("token", failed)

    def test_verify_success_errors_validation_and_single_use(self):
        service, fake = make_service()
        challenge = create_challenge(service, fake)

        for mobile, code, challenge_id in (
            ("123", SYNTHETIC_CODE, challenge["challengeId"]),
            (SYNTHETIC_MOBILE, "12", challenge["challengeId"]),
            (SYNTHETIC_MOBILE, SYNTHETIC_CODE, "bad id"),
            (SYNTHETIC_MOBILE, SYNTHETIC_CODE, "a" * 129),
        ):
            with self.assertRaises(ValueError):
                service.verify_mfa(mobile, code, challenge_id)
        self.assertEqual(fake.verify_calls, [])

        unknown = service.verify_mfa(SYNTHETIC_MOBILE, SYNTHETIC_CODE, "unknown-challenge")
        self.assertEqual(unknown["errorCode"], "mfa_expired")

        mismatch = service.verify_mfa(SYNTHETIC_MOBILE_2, SYNTHETIC_CODE, challenge["challengeId"])
        self.assertEqual(mismatch["errorCode"], "mfa_account_changed")
        self.assertEqual(len(service.mfa_challenges), 0)
        self.assertEqual(fake.verify_calls, [])

        challenge = create_challenge(service, fake)
        fake.session = {"uid": "identity-b"}
        origin_changed = service.verify_mfa(
            SYNTHETIC_MOBILE, SYNTHETIC_CODE, challenge["challengeId"]
        )
        self.assertEqual(origin_changed["errorCode"], "mfa_account_changed")
        self.assertEqual(len(service.mfa_challenges), 0)

        # Expired challenge.
        clock = FakeClock(5000.0)
        service._mfa_clock = clock
        challenge = create_challenge(service, fake)
        clock.advance(bridge.MFA_CHALLENGE_TTL_SECONDS)
        expired = service.verify_mfa(SYNTHETIC_MOBILE, SYNTHETIC_CODE, challenge["challengeId"])
        self.assertEqual(expired["errorCode"], "mfa_expired")
        self.assertEqual(len(service.mfa_challenges), 0)

        # Invalid code keeps the challenge for a retry, then success consumes it.
        challenge = create_challenge(service, fake)
        fake.verify_queue.append({"ok": False, "error_code": "mfa_invalid_code"})
        invalid = service.verify_mfa(SYNTHETIC_MOBILE, SYNTHETIC_CODE, challenge["challengeId"])
        self.assertEqual(invalid["errorCode"], "mfa_invalid_code")
        self.assertIn("验证码不正确", invalid["message"])
        self.assertIn(challenge["challengeId"], service.mfa_challenges)

        fake.verify_queue.append(
            {
                "ok": True,
                "session": {
                    "cookie": SYNTHETIC_COOKIE,
                    "token": SYNTHETIC_TOKEN,
                    "uid": SYNTHETIC_UID,
                    "user_name": "合成用户",
                },
            }
        )
        ok = service.verify_mfa(SYNTHETIC_MOBILE, SYNTHETIC_CODE, challenge["challengeId"])
        self.assertTrue(ok["ok"])
        self.assertEqual(ok["cookie"], SYNTHETIC_COOKIE)
        self.assertEqual(ok["token"], SYNTHETIC_TOKEN)
        self.assertEqual(ok["uid"], SYNTHETIC_UID)
        self.assertEqual(ok["userName"], "合成用户")
        self.assertEqual(len(service.mfa_challenges), 0)
        self.assertEqual(fake.verify_calls[-1], (SYNTHETIC_MOBILE, SYNTHETIC_CODE))

        again = service.verify_mfa(SYNTHETIC_MOBILE, SYNTHETIC_CODE, challenge["challengeId"])
        self.assertEqual(again["errorCode"], "mfa_expired")
        self.assertEqual(len(fake.verify_calls), 2)

        # Terminal upstream error clears the challenge; exception keeps busy reset.
        challenge = create_challenge(service, fake)
        fake.verify_queue.append({"ok": False, "error_code": "mfa_unsupported"})
        terminal = service.verify_mfa(SYNTHETIC_MOBILE, SYNTHETIC_CODE, challenge["challengeId"])
        self.assertEqual(terminal["errorCode"], "mfa_unsupported")
        self.assertNotIn(challenge["challengeId"], service.mfa_challenges)

        challenge = create_challenge(service, fake)
        fake.verify_queue.append(RuntimeError("SENSITIVE-UPSTREAM 13800000000 TOKEN"))
        with self.assertRaises(RuntimeError):
            service.verify_mfa(SYNTHETIC_MOBILE, SYNTHETIC_CODE, challenge["challengeId"])
        self.assertFalse(service.mfa_challenges[challenge["challengeId"]]["busy"])
        fake.verify_queue.append({"ok": True, "cookie": "c", "uid": "u"})
        retried = service.verify_mfa(SYNTHETIC_MOBILE, SYNTHETIC_CODE, challenge["challengeId"])
        self.assertTrue(retried["ok"])
        self.assertNotIn("SENSITIVE", json.dumps(retried, ensure_ascii=False))

    def test_verify_pending_retry_busy_and_no_ttl_extension(self):
        clock = FakeClock(2000.0)
        service, fake = make_service(clock)
        challenge = create_challenge(service, fake)

        fake.verify_queue.append({"ok": False, "pending": True, "error_code": "mfa_pending"})
        pending = service.verify_mfa(SYNTHETIC_MOBILE, SYNTHETIC_CODE, challenge["challengeId"])
        self.assertFalse(pending["ok"])
        self.assertEqual(pending["status"], "mfaPending")
        self.assertTrue(pending["pending"])
        self.assertEqual(pending["challengeId"], challenge["challengeId"])
        self.assertEqual(pending["mobile"], "138****0000")
        self.assertTrue(pending["requiresManualSms"])
        self.assertEqual(
            pending["directions"],
            [{"recipient": "10000000000", "text": "HG VERIFY SYNTHETIC"}],
        )
        self.assertIn("尚未确认", pending["message"])
        record = service.mfa_challenges[challenge["challengeId"]]
        self.assertEqual(record["createdAt"], 2000.0)
        self.assertFalse(record["busy"])

        clock.advance(800.0)
        fake.verify_queue.append(
            {"ok": False, "pending": True, "error_code": "mfa_pending"}
        )
        pending2 = service.verify_mfa(SYNTHETIC_MOBILE, SYNTHETIC_CODE, challenge["challengeId"])
        self.assertTrue(pending2["pending"])
        self.assertEqual(service.mfa_challenges[challenge["challengeId"]]["createdAt"], 2000.0)

        clock.advance(101.0)
        expired = service.verify_mfa(SYNTHETIC_MOBILE, SYNTHETIC_CODE, challenge["challengeId"])
        self.assertEqual(expired["errorCode"], "mfa_expired")
        self.assertNotIn(challenge["challengeId"], service.mfa_challenges)
        self.assertEqual(len(fake.verify_calls), 2)

        # Concurrent verification of the same challenge returns pending busy.
        clock2 = FakeClock(3000.0)
        service2, fake2 = make_service(clock2)
        challenge2 = create_challenge(service2, fake2)
        started = threading.Event()
        release = threading.Event()

        def blocking_verify(_self):
            started.set()
            self.assertTrue(release.wait(3))
            return {"ok": True, "cookie": "c", "token": "t", "uid": "u"}

        fake2.verify_queue.append(blocking_verify)
        results = {}

        def first_call():
            results["first"] = service2.verify_mfa(
                SYNTHETIC_MOBILE, SYNTHETIC_CODE, challenge2["challengeId"]
            )

        thread = threading.Thread(target=first_call)
        thread.start()
        self.assertTrue(started.wait(3))
        busy = service2.verify_mfa(SYNTHETIC_MOBILE, SYNTHETIC_CODE, challenge2["challengeId"])
        self.assertEqual(busy["status"], "mfaPending")
        self.assertEqual(busy["errorCode"], "busy")
        self.assertTrue(busy["pending"])
        self.assertEqual(len(fake2.verify_calls), 1)
        release.set()
        thread.join(3)
        self.assertTrue(results["first"]["ok"])
        self.assertEqual(len(service2.mfa_challenges), 0)

    def test_challenge_invalidation_isolation_capacity_and_no_logs(self):
        clock = FakeClock(4000.0)
        service, fake = make_service(clock)
        first = create_challenge(service, fake)
        second = create_challenge(service, fake)
        self.assertNotIn(first["challengeId"], service.mfa_challenges)
        self.assertIn(second["challengeId"], service.mfa_challenges)

        service.send_code(SYNTHETIC_MOBILE)
        self.assertEqual(fake.send_calls, [SYNTHETIC_MOBILE])
        self.assertEqual(len(service.mfa_challenges), 0)

        # Per-mobile capacity evicts the oldest challenge.
        service.mfa_max_per_mobile = 1
        service.mfa_max_per_origin = 10
        service.mfa_max_challenges = 10
        a = create_challenge(service, fake, identity="identity-a")
        b = create_challenge(service, fake, identity="identity-b")
        self.assertEqual(len(service.mfa_challenges), 1)
        self.assertNotIn(a["challengeId"], service.mfa_challenges)
        self.assertIn(b["challengeId"], service.mfa_challenges)
        self.assertNotEqual(a["challengeId"], b["challengeId"])

        # Total capacity evicts older entries.
        service.mfa_max_per_mobile = 10
        service.mfa_max_per_origin = 10
        service.mfa_max_challenges = 2
        service.mfa_challenges.clear()
        created = []
        for index, mobile in enumerate(("13800000001", "13800000002", "13800000003")):
            clock.advance(1.0)
            created.append(
                create_challenge(
                    service,
                    fake,
                    mobile=mobile,
                    identity=f"identity-{index}",
                )
            )
        self.assertEqual(len(service.mfa_challenges), 2)
        self.assertNotIn(created[0]["challengeId"], service.mfa_challenges)

        # Distinct contexts do not cross-use: verifying one uses its own context.
        service.mfa_challenges.clear()
        fake.session = {"uid": "identity-x"}
        fake.login_queue.append(
            {
                "mfaRequired": True,
                "mfa": mfa_context(
                    [
                        {
                            "way": "mobile_up_sms_verify",
                            "channel_mobile": "10000000011",
                            "sms_content": "CONTEXT X",
                        }
                    ]
                ),
            }
        )
        ctx_x = service.sms_login("13800000011", SYNTHETIC_CODE)
        fake.session = {"uid": "identity-y"}
        fake.login_queue.append(
            {
                "mfaRequired": True,
                "mfa": mfa_context(
                    [
                        {
                            "way": "mobile_up_sms_verify",
                            "channel_mobile": "10000000022",
                            "sms_content": "CONTEXT Y",
                        }
                    ]
                ),
            }
        )
        ctx_y = service.sms_login("13800000022", SYNTHETIC_CODE)
        self.assertEqual(len(service.mfa_challenges), 2)
        fake.session = {"uid": "identity-x"}
        fake.verify_queue.append({"ok": True, "cookie": "cookie-x", "uid": "uid-x"})
        ok = service.verify_mfa("13800000011", SYNTHETIC_CODE, ctx_x["challengeId"])
        self.assertTrue(ok["ok"])
        self.assertIn(ctx_y["challengeId"], service.mfa_challenges)
        self.assertEqual(service.mfa_challenges[ctx_y["challengeId"]]["mobile"], "13800000022")

        # No sensitive values are written through log_safe during MFA flows.
        logs = []
        original_log = bridge.log_safe
        bridge.log_safe = logs.append
        try:
            fake.session = {"uid": "identity-y"}
            fake.verify_queue.append(
                {"ok": False, "pending": True, "error_code": "mfa_pending"}
            )
            pending = service.verify_mfa(
                "13800000022", SYNTHETIC_CODE, ctx_y["challengeId"]
            )
            self.assertTrue(pending["pending"])
        finally:
            bridge.log_safe = original_log
        joined = "\n".join(logs)
        for forbidden in (
            SYNTHETIC_MOBILE,
            SYNTHETIC_CODE,
            ctx_y["challengeId"],
            SYNTHETIC_COOKIE,
            SYNTHETIC_TOKEN,
        ):
            self.assertNotIn(forbidden, joined)


class QrPayloadValidationTests(unittest.TestCase):
    def valid_start_result(self):
        return {
            "ok": True,
            "attemptId": SYNTHETIC_ATTEMPT_A,
            "status": "waiting",
            "imageDataUrl": SYNTHETIC_PNG,
            "expiresAt": 1700000000.5,
            "pollAfter": 1.5,
            "message": "使用红果短剧 App 扫码登录",
        }

    def test_qr_start_payload_accepts_valid_and_strips_unknown_fields(self):
        result = dict(self.valid_start_result())
        result.update(
            {
                "cookie": SYNTHETIC_COOKIE,
                "token": SYNTHETIC_TOKEN,
                "uid": SYNTHETIC_UID,
                "userName": "should not leak",
                "internal": "secret",
            }
        )
        payload = bridge._qr_start_payload(result)
        self.assertTrue(payload["ok"])
        self.assertEqual(payload["attemptId"], SYNTHETIC_ATTEMPT_A)
        self.assertEqual(payload["status"], "waiting")
        self.assertEqual(payload["imageDataUrl"], SYNTHETIC_PNG)
        self.assertEqual(payload["expiresAt"], 1700000000)
        self.assertEqual(payload["pollAfter"], 1.5)
        self.assertIn("扫码", payload["message"])
        serialized = json.dumps(payload, ensure_ascii=False)
        for forbidden in ("cookie", "token", "uid", "userName", "internal", "secret"):
            self.assertNotIn(forbidden, serialized)

    def test_qr_start_payload_rejects_malformed_and_hides_failure_details(self):
        bad_cases = [
            None,
            "not-a-dict",
            {"ok": True, "status": "waiting", "attemptId": "BAD", "imageDataUrl": SYNTHETIC_PNG},
            {
                "ok": True,
                "status": "waiting",
                "attemptId": SYNTHETIC_ATTEMPT_A,
                "imageDataUrl": "https://example.invalid/qr.png",
            },
            {
                "ok": True,
                "status": "waiting",
                "attemptId": SYNTHETIC_ATTEMPT_A,
                "imageDataUrl": "data:image/svg+xml;base64,PHN2Zz4=",
            },
        ]
        # Missing/zero expiresAt is tolerated by the bridge (the server clamps it).
        for case in bad_cases:
            payload = bridge._qr_start_payload(case)
            self.assertFalse(payload["ok"], case)
            self.assertEqual(payload["status"], "failed", case)
            self.assertNotIn("attemptId", payload)
            self.assertNotIn("imageDataUrl", payload)
            self.assertNotIn("cookie", payload)
            self.assertNotIn("token", payload)
            self.assertTrue(payload["message"])

        failed = bridge._qr_start_payload(
            {
                "ok": False,
                "status": "failed",
                "error": {"code": "QR_NETWORK", "message": "SENSITIVE upstream"},
                "message": "SENSITIVE upstream",
            }
        )
        self.assertFalse(failed["ok"])
        self.assertNotIn("SENSITIVE", json.dumps(failed, ensure_ascii=False))
        self.assertIn("暂时无法连接", failed["message"])

        unknown = bridge._qr_start_failure("NOT_A_REAL_CODE")
        self.assertEqual(unknown["error"]["code"], "QR_FAILED")
        self.assertNotIn("NOT_A_REAL_CODE", json.dumps(unknown, ensure_ascii=False))

    def test_qr_status_payload_states_and_session_bounds(self):
        for status in ("waiting", "scanned", "verifying"):
            payload = bridge._qr_status_payload(
                SYNTHETIC_ATTEMPT_A,
                {
                    "status": status,
                    "attemptId": SYNTHETIC_ATTEMPT_A,
                    "imageDataUrl": SYNTHETIC_PNG if status == "waiting" else None,
                    "session": {"cookie": SYNTHETIC_COOKIE, "token": SYNTHETIC_TOKEN},
                },
            )
            self.assertTrue(payload["ok"])
            self.assertEqual(payload["status"], status)
            self.assertEqual(payload["pollAfter"], 1.5)
            self.assertNotIn("cookie", payload)
            self.assertNotIn("token", payload)
            self.assertNotIn("userName", payload)
            self.assertEqual(payload["message"], bridge.QR_STATUS_MESSAGES[status])
            if status == "waiting":
                self.assertEqual(payload["imageDataUrl"], SYNTHETIC_PNG)
            else:
                self.assertNotIn("imageDataUrl", payload)

        confirmed = bridge._qr_status_payload(
            SYNTHETIC_ATTEMPT_A,
            {
                "status": "confirmed",
                "session": {
                    "cookie": SYNTHETIC_COOKIE,
                    "token": SYNTHETIC_TOKEN,
                    "uid": SYNTHETIC_UID,
                    "userName": "扫码合成用户",
                },
            },
        )
        self.assertTrue(confirmed["ok"])
        self.assertEqual(confirmed["status"], "confirmed")
        self.assertEqual(confirmed["cookie"], SYNTHETIC_COOKIE)
        self.assertEqual(confirmed["token"], SYNTHETIC_TOKEN)
        self.assertEqual(confirmed["uid"], SYNTHETIC_UID)
        self.assertEqual(confirmed["userName"], "扫码合成用户")

        # Oversized or control-character credentials are dropped, not truncated.
        overlong = bridge._qr_status_payload(
            SYNTHETIC_ATTEMPT_A,
            {
                "status": "confirmed",
                "session": {
                    "cookie": "x" * 16385,
                    "token": "t" * 8193,
                    "uid": "u" * 600,
                    "userName": "n" * 300,
                },
            },
        )
        self.assertEqual(overlong["cookie"], "")
        self.assertEqual(overlong["token"], "")
        self.assertEqual(len(overlong["uid"]), 512)
        self.assertEqual(len(overlong["userName"]), 200)

        control = bridge._qr_status_payload(
            SYNTHETIC_ATTEMPT_A,
            {"status": "confirmed", "session": {"cookie": "bad\ncookie", "token": "ok"}},
        )
        self.assertEqual(control["cookie"], "")
        self.assertEqual(control["token"], "ok")

        for status, expected_code in (
            ("expired", "QR_EXPIRED"),
            ("cancelled", "QR_CANCELLED"),
            ("failed", "QR_LOGIN_FAILED"),
        ):
            payload = bridge._qr_status_payload(
                SYNTHETIC_ATTEMPT_A,
                {
                    "status": status,
                    "error": {"code": "SENSITIVE_CODE", "message": "SENSITIVE"},
                    "session": {"cookie": SYNTHETIC_COOKIE, "token": SYNTHETIC_TOKEN},
                },
            )
            self.assertFalse(payload["ok"])
            self.assertEqual(payload["status"], status)
            self.assertEqual(payload["error"]["code"], expected_code)
            self.assertTrue(payload["message"])
            self.assertNotIn("SENSITIVE", json.dumps(payload, ensure_ascii=False))
            self.assertNotIn("session", payload)

        for status in ("unknown", "", None):
            payload = bridge._qr_status_payload(
                SYNTHETIC_ATTEMPT_A,
                {"status": status, "session": {"cookie": SYNTHETIC_COOKIE}},
            )
            self.assertFalse(payload["ok"])
            self.assertEqual(payload["status"], "failed")
            self.assertNotIn("session", payload)

        cancelled_account = bridge._qr_status_payload(
            SYNTHETIC_ATTEMPT_A,
            {"status": "cancelled", "error": {"code": "ACCOUNT_CHANGED"}},
        )
        self.assertEqual(cancelled_account["error"]["code"], "ACCOUNT_CHANGED")


class FakeQrTransport:
    create_result = {
        "token": "synthetic-upstream-qr-token",
        "imageDataUrl": SYNTHETIC_PNG,
        "expiresAt": 1700000000.0 + 120.0,
    }
    poll_results = []
    poll_error = None
    instances = []

    def __init__(self):
        self.contexts = []
        self.closed = False
        self.candidate_data = None
        FakeQrTransport.instances.append(self)

    def create(self):
        return dict(FakeQrTransport.create_result)

    def poll(self, context):
        self.contexts.append(dict(context))
        if FakeQrTransport.poll_error is not None:
            error = FakeQrTransport.poll_error
            FakeQrTransport.poll_error = None
            raise error
        if FakeQrTransport.poll_results:
            return dict(FakeQrTransport.poll_results.pop(0))
        return {"status": "1"}

    def candidate(self, data):
        self.candidate_data = dict(data)
        return {"cookie": SYNTHETIC_COOKIE, "token": SYNTHETIC_TOKEN}

    def close(self):
        self.closed = True


class FakeScanAccount:
    def __init__(self):
        self.calls = []
        self.fail_user_info = False

    def _call(self, method, path, extra=None, session=None):
        self.calls.append((method, path, dict(extra or {}), dict(session or {})))
        return path

    def _json(self, path):
        if path == "/reading/user/info/v":
            if self.fail_user_info:
                return {"code": 1, "data": {}}
            return {
                "code": 0,
                "data": {
                    "user_id": "uid-synthetic-qr",
                    "user_name": "扫码合成用户",
                    "is_login": True,
                },
            }
        if path == "/reading/bookapi/read_history/list/v":
            return {"code": 0, "data": {"data_list": []}}
        if path == "/reading/bookapi/bookshelf/video/list/v":
            return {"code": 0, "data": {"video_shelf_info": []}}
        return {"code": 0, "data": {}}


class QrLoginManagerTests(unittest.TestCase):
    def setUp(self):
        FakeQrTransport.create_result = {
            "token": "synthetic-upstream-qr-token",
            "imageDataUrl": SYNTHETIC_PNG,
            "expiresAt": 1700000100.0,
        }
        FakeQrTransport.poll_results = []
        FakeQrTransport.poll_error = None
        FakeQrTransport.instances = []
        self.clock = FakeClock(100.0)
        self.wall = [1700000000.0]
        self.account = FakeScanAccount()
        self.identity = ["identity-a"]
        self.commits = []

        def commit(candidate, origin):
            self.commits.append((dict(candidate), origin))
            return {
                "cookie": candidate.get("cookie", ""),
                "token": candidate.get("token", ""),
                "uid": "uid-synthetic-qr",
                "userName": "扫码合成用户",
            }

        self.manager = qr_login.QrLoginManager(
            self.account,
            commit_session=commit,
            current_identity=lambda: self.identity[0],
            transport_factory=FakeQrTransport,
            clock=self.clock,
            wall_clock=lambda: self.wall[0],
        )

    def advance_poll(self):
        self.clock.advance(qr_login.POLL_SECONDS)

    def test_start_contract_and_status_progression_to_confirmed_single_use(self):
        created = self.manager.create()
        self.assertRegex(created["attemptId"], r"^[0-9a-f]{32}$")
        self.assertEqual(created["status"], "waiting")
        self.assertEqual(created["imageDataUrl"], SYNTHETIC_PNG)
        self.assertEqual(created["expiresAt"], 1700000100.0)
        self.assertEqual(created["pollAfter"], 1.5)
        self.assertIn("扫码", created["message"])
        serialized = json.dumps(created, ensure_ascii=False)
        self.assertNotIn("synthetic-upstream-qr-token", serialized)
        self.assertNotIn(SYNTHETIC_COOKIE, serialized)
        self.assertNotIn(SYNTHETIC_TOKEN, serialized)
        transport = FakeQrTransport.instances[0]

        # No poll before next_poll interval.
        self.advance_poll()
        self.clock.advance(-0.1)
        early = self.manager.status(created["attemptId"], consume_session=True)
        self.assertEqual(early["status"], "waiting")
        self.assertEqual(transport.contexts, [])

        self.clock.advance(0.1)
        waiting = self.manager.status(created["attemptId"], consume_session=True)
        self.assertEqual(waiting["status"], "waiting")
        self.assertNotIn("session", waiting)
        self.assertEqual(transport.contexts[0]["token"], "synthetic-upstream-qr-token")

        self.advance_poll()
        FakeQrTransport.poll_results.append({"status": "2"})
        scanned = self.manager.status(created["attemptId"], consume_session=True)
        self.assertEqual(scanned["status"], "scanned")
        self.assertNotIn("session", scanned)

        self.advance_poll()
        FakeQrTransport.poll_results.append({"status": "3", "redirect_url": "/passport/web/auth"})
        confirmed = self.manager.status(created["attemptId"], consume_session=True)
        self.assertEqual(confirmed["status"], "confirmed")
        self.assertEqual(confirmed["session"]["cookie"], SYNTHETIC_COOKIE)
        self.assertEqual(confirmed["session"]["token"], SYNTHETIC_TOKEN)
        self.assertEqual(len(self.commits), 1)
        self.assertEqual(self.commits[0][1], "identity-a")
        # Candidate session reached the mobile account reads.
        self.assertTrue(
            any(call[1] == "/reading/bookapi/read_history/list/v" for call in self.account.calls)
        )
        self.assertTrue(transport.closed)
        self.assertEqual(self.manager._attempt.context, {})

        # Confirmed session is handed out once; the next poll sees expired.
        again = self.manager.status(created["attemptId"], consume_session=True)
        self.assertEqual(again["status"], "expired")
        self.assertNotIn("session", again)
        self.assertEqual(len(self.commits), 1)

    def test_expiry_identity_change_replacement_and_upstream_errors(self):
        created = self.manager.create()
        self.identity[0] = "identity-b"
        cancelled = self.manager.status(created["attemptId"])
        self.assertEqual(cancelled["status"], "cancelled")
        self.assertEqual(cancelled["error"]["code"], "ACCOUNT_CHANGED")
        self.assertTrue(FakeQrTransport.instances[0].closed)

        # Short expiry uses upstream expiresAt.
        FakeQrTransport.create_result = {
            "token": "synthetic-upstream-qr-token",
            "imageDataUrl": SYNTHETIC_PNG,
            "expiresAt": self.wall[0] + 10.0,
        }
        self.identity[0] = "identity-c"
        created2 = self.manager.create()
        self.clock.advance(10.0)
        expired = self.manager.status(created2["attemptId"])
        self.assertEqual(expired["status"], "expired")
        self.assertEqual(expired["error"]["code"], "QR_EXPIRED")
        self.assertTrue(FakeQrTransport.instances[-1].closed)

        # A new start replaces the active attempt.
        FakeQrTransport.create_result = {
            "token": "synthetic-upstream-qr-token",
            "imageDataUrl": SYNTHETIC_PNG,
            "expiresAt": self.wall[0] + 120.0,
        }
        self.clock.advance(1.0)
        first = self.manager.create()
        second = self.manager.create()
        self.assertNotEqual(first["attemptId"], second["attemptId"])
        self.assertTrue(FakeQrTransport.instances[-2].closed)
        with self.assertRaises(qr_login.QrLoginError) as ctx:
            self.manager.status(first["attemptId"], consume_session=True)
        self.assertEqual(ctx.exception.code, "QR_NOT_FOUND")
        self.assertEqual(second["status"], "waiting")

        # Network error keeps waiting; a later poll can still progress.
        self.advance_poll()
        FakeQrTransport.poll_error = qr_login.QrLoginError("QR_NETWORK", "临时网络错误")
        network = self.manager.status(second["attemptId"], consume_session=True)
        self.assertEqual(network["status"], "waiting")
        self.assertIn("网络", network["message"])
        self.advance_poll()
        FakeQrTransport.poll_results.append({"status": "5"})
        expired_upstream = self.manager.status(second["attemptId"], consume_session=True)
        self.assertEqual(expired_upstream["status"], "expired")
        self.assertNotIn("session", expired_upstream)

        # Handover failure (mobile account unreadable) ends failed, no commit.
        third = self.manager.create()
        self.account.fail_user_info = True
        self.advance_poll()
        FakeQrTransport.poll_results.append({"status": "3"})
        failed = self.manager.status(third["attemptId"], consume_session=True)
        self.assertEqual(failed["status"], "failed")
        self.assertIn("手机账号", failed["message"])
        self.assertNotIn("session", failed)
        self.assertEqual(self.commits, [])

    def test_unknown_attempt_and_input_validation(self):
        with self.assertRaises(qr_login.QrLoginError) as ctx:
            self.manager.status("bad-id")
        self.assertEqual(ctx.exception.code, "INPUT_INVALID")
        with self.assertRaises(qr_login.QrLoginError) as ctx:
            self.manager.status("0" * 32)
        self.assertEqual(ctx.exception.code, "QR_NOT_FOUND")


class FakeQrManager:
    def __init__(self):
        self.create_result = None
        self.create_error = None
        self.status_result = None
        self.status_error = None
        self.status_calls = []

    def create(self):
        if self.create_error is not None:
            raise self.create_error
        return self.create_result

    def status(self, attempt_id, consume_session=False):
        self.status_calls.append((attempt_id, consume_session))
        if self.status_error is not None:
            raise self.status_error
        return self.status_result


class AppServiceQrTests(unittest.TestCase):
    def make_qr_service(self):
        service, fake = make_service()
        manager = FakeQrManager()
        service.qr_manager = manager
        return service, fake, manager

    def test_qr_start_wrapping_bounded_session_and_safe_failures(self):
        service, _, manager = self.make_qr_service()
        manager.create_result = {
            "attemptId": SYNTHETIC_ATTEMPT_A,
            "status": "waiting",
            "imageDataUrl": SYNTHETIC_PNG,
            "expiresAt": 1700000100.5,
            "pollAfter": 1.5,
            "message": "使用红果短剧 App 扫码登录",
        }
        started = service.qr_start()
        self.assertTrue(started["ok"])
        self.assertEqual(started["attemptId"], SYNTHETIC_ATTEMPT_A)
        self.assertEqual(started["status"], "waiting")
        self.assertEqual(started["imageDataUrl"], SYNTHETIC_PNG)
        self.assertEqual(started["expiresAt"], 1700000100)
        self.assertEqual(started["pollAfter"], 1.5)
        self.assertNotIn("cookie", started)
        self.assertNotIn("token", started)

        manager.create_result = {
            "attemptId": "bad",
            "status": "waiting",
            "imageDataUrl": SYNTHETIC_PNG,
        }
        invalid = service.qr_start()
        self.assertFalse(invalid["ok"])
        self.assertEqual(invalid["status"], "failed")
        self.assertNotIn("attemptId", invalid)

        manager.create_result = None
        manager.create_error = qr_login.QrLoginError("QR_NETWORK", "上游敏感错误")
        failed = service.qr_start()
        self.assertFalse(failed["ok"])
        self.assertEqual(failed["error"]["code"], "QR_NETWORK")
        self.assertNotIn("上游敏感错误", json.dumps(failed, ensure_ascii=False))

        manager.create_error = RuntimeError("SENSITIVE-TOKEN 13800000000")
        crashed = service.qr_start()
        self.assertFalse(crashed["ok"])
        self.assertEqual(crashed["error"]["code"], "QR_FAILED")
        self.assertNotIn("SENSITIVE", json.dumps(crashed, ensure_ascii=False))

    def test_qr_status_wrapping_confirmed_session_and_unknown_attempts(self):
        service, _, manager = self.make_qr_service()
        manager.status_result = {
            "attemptId": SYNTHETIC_ATTEMPT_A,
            "status": "confirmed",
            "message": "扫码登录成功",
            "session": {
                "cookie": SYNTHETIC_COOKIE,
                "token": SYNTHETIC_TOKEN,
                "uid": SYNTHETIC_UID,
                "userName": "扫码合成用户",
            },
        }
        confirmed = service.qr_status(SYNTHETIC_ATTEMPT_A)
        self.assertTrue(confirmed["ok"])
        self.assertEqual(confirmed["status"], "confirmed")
        self.assertEqual(confirmed["cookie"], SYNTHETIC_COOKIE)
        self.assertEqual(confirmed["token"], SYNTHETIC_TOKEN)
        self.assertEqual(confirmed["uid"], SYNTHETIC_UID)
        self.assertEqual(confirmed["userName"], "扫码合成用户")
        self.assertEqual(manager.status_calls, [(SYNTHETIC_ATTEMPT_A, True)])

        # Oversized values are removed from the bridge-facing payload.
        manager.status_result = {
            "attemptId": SYNTHETIC_ATTEMPT_A,
            "status": "confirmed",
            "session": {
                "cookie": "x" * 17000,
                "token": "t" * 9000,
                "uid": "u" * 600,
                "userName": "n" * 300,
            },
        }
        oversized = service.qr_status(SYNTHETIC_ATTEMPT_A)
        self.assertEqual(oversized["cookie"], "")
        self.assertEqual(oversized["token"], "")
        self.assertEqual(len(oversized["uid"]), 512)
        self.assertEqual(len(oversized["userName"]), 200)

        manager.status_result = {
            "ok": True,
            "attemptId": SYNTHETIC_ATTEMPT_A,
            "status": "verifying",
            "message": "手机已确认，正在连接账号",
        }
        verifying = service.qr_status(SYNTHETIC_ATTEMPT_A)
        self.assertEqual(verifying["status"], "verifying")
        self.assertNotIn("cookie", verifying)
        self.assertNotIn("token", verifying)

        manager.status_error = qr_login.QrLoginError("QR_NOT_FOUND", "二维码已失效", 404)
        gone = service.qr_status(SYNTHETIC_ATTEMPT_A)
        self.assertFalse(gone["ok"])
        self.assertEqual(gone["status"], "expired")
        self.assertNotIn("cookie", gone)

        manager.status_error = qr_login.QrLoginError("INPUT_INVALID", "bad", 400)
        bad = service.qr_status("bad")
        self.assertFalse(bad["ok"])
        self.assertEqual(bad["status"], "expired")

        manager.status_error = RuntimeError("SENSITIVE-STACK")
        crashed = service.qr_status(SYNTHETIC_ATTEMPT_A)
        self.assertFalse(crashed["ok"])
        self.assertEqual(crashed["status"], "failed")
        self.assertNotIn("SENSITIVE", json.dumps(crashed, ensure_ascii=False))

        service.qr_manager = None
        missing_manager = service.qr_status(SYNTHETIC_ATTEMPT_A)
        self.assertEqual(missing_manager["status"], "expired")


class BridgeProfileTests(unittest.TestCase):
    def test_profile_avatar_validation_and_extraction(self):
        self.assertEqual(
            bridge._profile_avatar("http://img.example.invalid/avatar.png?x=1"),
            "https://img.example.invalid/avatar.png?x=1",
        )
        self.assertEqual(
            bridge._profile_avatar("https://img.example.invalid/a.jpg"),
            "https://img.example.invalid/a.jpg",
        )
        valid_max = "https://img.example.invalid/" + "a" * (
            bridge.ACCOUNT_AVATAR_MAX_CHARS - len("https://img.example.invalid/")
        )
        self.assertEqual(len(valid_max), bridge.ACCOUNT_AVATAR_MAX_CHARS)
        self.assertEqual(bridge._profile_avatar(valid_max), valid_max)
        bad_avatars = [
            None,
            123,
            "",
            "ftp://img.example.invalid/a.jpg",
            "javascript:alert(1)",
            "//img.example.invalid/a.jpg",
            "https://",
            "https://img.example.invalid/a b.jpg",
            " https://img.example.invalid/a.jpg",
            "https://img.example.invalid/a.jpg ",
            "https://img.example.invalid/a\tb.jpg",
            "https://img.example.invalid/a\nb.jpg",
            "https://img.example.invalid/a\x00b.jpg",
            "https://img.example.invalid/a\x7fb.jpg",
            valid_max + "a",
        ]
        for value in bad_avatars:
            self.assertEqual(bridge._profile_avatar(value), "", repr(value))

        extracted = bridge._extract_profile(
            {
                "data": {
                    "user_id": 1001,
                    "user_name": " 合成\n用户 ",
                    "expand_avatar_url": "http://img.example.invalid/expand.png",
                    "avatar_url": "https://img.example.invalid/base.png",
                }
            }
        )
        self.assertEqual(extracted["uid"], "1001")
        self.assertEqual(extracted["userName"], "合成用户")
        self.assertEqual(extracted["avatar"], "https://img.example.invalid/expand.png")

        fallback = bridge._extract_profile(
            {
                "data": {
                    "user_id": "0",
                    "user_id_str": SYNTHETIC_UID,
                    "name": "备选名字",
                    "expand_avatar_url": "not-a-url",
                    "avatar_url": "https://img.example.invalid/base.png",
                }
            }
        )
        self.assertEqual(fallback["uid"], SYNTHETIC_UID)
        self.assertEqual(fallback["userName"], "备选名字")
        self.assertEqual(fallback["avatar"], "https://img.example.invalid/base.png")

        bounded = bridge._extract_profile(
            {"data": {"uid": "u" * 600, "user_name": "n" * 300}}
        )
        self.assertEqual(len(bounded["uid"]), 512)
        self.assertEqual(len(bounded["userName"]), 200)
        self.assertEqual(bounded["avatar"], "")

        self.assertIsNone(bridge._extract_profile({"data": []}))
        self.assertIsNone(bridge._extract_profile({"code": 1}))
        self.assertIsNone(bridge._extract_profile([]))

    def test_sms_login_includes_avatar_and_profile_failure_is_non_blocking(self):
        sdk = FakeSdk(
            payload={
                "data": {
                    "user_id": SYNTHETIC_UID,
                    "user_name": "合成用户",
                    "expand_avatar_url": "http://img.example.invalid/sms.png",
                }
            }
        )
        service, fake = make_service(sdk=sdk)

        def login_saves(_self):
            _self.session = {
                "cookie": SYNTHETIC_COOKIE,
                "token": SYNTHETIC_TOKEN,
                "uid": SYNTHETIC_UID,
                "user_name": "合成用户",
            }
            return {"ok": True}

        fake.login_queue.append(login_saves)
        ok = service.sms_login(SYNTHETIC_MOBILE, SYNTHETIC_CODE)
        self.assertTrue(ok["ok"])
        self.assertEqual(ok["avatar"], "https://img.example.invalid/sms.png")
        self.assertEqual(len(sdk.calls), 1)
        self.assertEqual(sdk.calls[0]["method"], "GET")
        self.assertEqual(sdk.calls[0]["path"], "/reading/user/info/v")
        self.assertEqual(sdk.calls[0]["kwargs"].get("max_retries"), 1)
        self.assertEqual(sdk.calls[0]["kwargs"].get("max_hosts"), 1)
        self.assertEqual(
            sdk.calls[0]["session"],
            {"cookie": SYNTHETIC_COOKIE, "token": SYNTHETIC_TOKEN},
        )
        self.assertIsNone(sdk.session_loader)

        failing_sdk = FakeSdk(
            error=RuntimeError("SENSITIVE " + SYNTHETIC_COOKIE + SYNTHETIC_TOKEN)
        )
        service2, fake2 = make_service(sdk=failing_sdk)
        fake2.login_queue.append(login_saves)
        ok2 = service2.sms_login(SYNTHETIC_MOBILE, SYNTHETIC_CODE)
        self.assertTrue(ok2["ok"])
        self.assertEqual(ok2["avatar"], "")
        self.assertNotIn("SENSITIVE", json.dumps(ok2, ensure_ascii=False))
        self.assertIsNone(failing_sdk.session_loader)

        empty_sdk = FakeSdk(payload={"data": {"user_id": SYNTHETIC_UID}})
        service3, fake3 = make_service(sdk=empty_sdk)
        fake3.login_queue.append(login_saves)
        ok3 = service3.sms_login(SYNTHETIC_MOBILE, SYNTHETIC_CODE)
        self.assertTrue(ok3["ok"])
        self.assertEqual(ok3["avatar"], "")

    def test_mfa_verify_success_includes_avatar_and_failure_is_non_blocking(self):
        sdk = FakeSdk(
            payload={
                "data": {
                    "user_id": SYNTHETIC_UID,
                    "user_name": "合成用户",
                    "avatar_url": "http://img.example.invalid/mfa.png",
                }
            }
        )
        service, fake = make_service(sdk=sdk)
        challenge = create_challenge(service, fake)
        fake.verify_queue.append(
            {
                "ok": True,
                "session": {
                    "cookie": SYNTHETIC_COOKIE,
                    "token": SYNTHETIC_TOKEN,
                    "uid": SYNTHETIC_UID,
                    "user_name": "合成用户",
                },
            }
        )
        ok = service.verify_mfa(
            SYNTHETIC_MOBILE, SYNTHETIC_CODE, challenge["challengeId"]
        )
        self.assertTrue(ok["ok"])
        self.assertEqual(ok["avatar"], "https://img.example.invalid/mfa.png")
        self.assertEqual(sdk.calls[0]["path"], "/reading/user/info/v")

        failing_sdk = FakeSdk(error=RuntimeError("SENSITIVE-TOKEN"))
        service2, fake2 = make_service(sdk=failing_sdk)
        challenge2 = create_challenge(service2, fake2)
        fake2.verify_queue.append(
            {
                "ok": True,
                "session": {
                    "cookie": SYNTHETIC_COOKIE,
                    "token": SYNTHETIC_TOKEN,
                    "uid": SYNTHETIC_UID,
                },
            }
        )
        ok2 = service2.verify_mfa(
            SYNTHETIC_MOBILE, SYNTHETIC_CODE, challenge2["challengeId"]
        )
        self.assertTrue(ok2["ok"])
        self.assertEqual(ok2["avatar"], "")
        self.assertNotIn("SENSITIVE", json.dumps(ok2, ensure_ascii=False))

    def test_qr_status_confirmed_includes_avatar_and_failure_is_non_blocking(self):
        sdk = FakeSdk(
            payload={
                "data": {
                    "user_id": SYNTHETIC_UID,
                    "user_name": "扫码合成用户",
                    "expand_avatar_url": "http://img.example.invalid/qr.png",
                }
            }
        )
        service, _ = make_service(sdk=sdk)
        manager = FakeQrManager()
        service.qr_manager = manager
        manager.status_result = {
            "attemptId": SYNTHETIC_ATTEMPT_A,
            "status": "confirmed",
            "message": "扫码登录成功",
            "session": {
                "cookie": SYNTHETIC_COOKIE,
                "token": SYNTHETIC_TOKEN,
                "uid": SYNTHETIC_UID,
                "userName": "扫码合成用户",
            },
        }
        confirmed = service.qr_status(SYNTHETIC_ATTEMPT_A)
        self.assertTrue(confirmed["ok"])
        self.assertEqual(confirmed["status"], "confirmed")
        self.assertEqual(confirmed["avatar"], "https://img.example.invalid/qr.png")
        self.assertEqual(
            sdk.calls[0]["session"],
            {"cookie": SYNTHETIC_COOKIE, "token": SYNTHETIC_TOKEN},
        )

        failing_sdk = FakeSdk(error=RuntimeError("SENSITIVE-QR"))
        service.sdk = failing_sdk
        manager.status_result = {
            "attemptId": SYNTHETIC_ATTEMPT_A,
            "status": "confirmed",
            "message": "扫码登录成功",
            "session": {
                "cookie": SYNTHETIC_COOKIE,
                "token": SYNTHETIC_TOKEN,
                "uid": SYNTHETIC_UID,
                "userName": "扫码合成用户",
            },
        }
        still = service.qr_status(SYNTHETIC_ATTEMPT_A)
        self.assertTrue(still["ok"])
        self.assertEqual(still["status"], "confirmed")
        self.assertEqual(still["cookie"], SYNTHETIC_COOKIE)
        self.assertEqual(still["token"], SYNTHETIC_TOKEN)
        self.assertEqual(still["avatar"], "")
        self.assertNotIn("SENSITIVE", json.dumps(still, ensure_ascii=False))

        invalid_payload = bridge._qr_status_payload(
            SYNTHETIC_ATTEMPT_A,
            {
                "status": "confirmed",
                "session": {"cookie": SYNTHETIC_COOKIE, "token": SYNTHETIC_TOKEN},
                "avatar": "javascript:alert(1)",
            },
        )
        self.assertEqual(invalid_payload["avatar"], "")


class FakeBridgeService:
    def __init__(self):
        self.mfa_result = {
            "ok": False,
            "status": "mfaPending",
            "pending": True,
            "challengeId": "challenge-synthetic-001",
            "mobile": "138****0000",
            "message": "尚未确认收到短信",
        }
        self.mfa_error = None
        self.verify_calls = []
        self.qr_start_result = {
            "ok": True,
            "attemptId": SYNTHETIC_ATTEMPT_A,
            "status": "waiting",
            "imageDataUrl": SYNTHETIC_PNG,
            "expiresAt": 1700000100,
            "pollAfter": 1.5,
            "message": "使用红果短剧 App 扫码登录",
        }
        self.qr_status_result = {
            "ok": True,
            "attemptId": SYNTHETIC_ATTEMPT_A,
            "status": "confirmed",
            "cookie": SYNTHETIC_COOKIE,
            "token": SYNTHETIC_TOKEN,
            "uid": SYNTHETIC_UID,
            "userName": "扫码合成用户",
        }
        self.qr_status_calls = []
        self.qr_start_calls = 0
        self.profile_result = {
            "ok": True,
            "uid": SYNTHETIC_UID,
            "userName": "账号合成用户",
            "avatar": "https://img.example.invalid/avatar.png",
        }
        self.profile_error = None
        self.profile_calls = []

    def account_profile(self, cookie, token):
        self.profile_calls.append((cookie, token))
        if self.profile_error is not None:
            raise self.profile_error
        return dict(self.profile_result)

    def verify_mfa(self, mobile, code, challenge_id):
        if not (
            bridge.MFA_MOBILE_RE.fullmatch(mobile)
            and bridge.MFA_CODE_RE.fullmatch(code)
            and bridge.MFA_CHALLENGE_ID_RE.fullmatch(challenge_id)
        ):
            raise ValueError("invalid_input")
        self.verify_calls.append((mobile, code, challenge_id))
        if self.mfa_error is not None:
            raise self.mfa_error
        return dict(self.mfa_result)

    def qr_start(self):
        self.qr_start_calls += 1
        return dict(self.qr_start_result)

    def qr_status(self, attempt_id):
        self.qr_status_calls.append(attempt_id)
        return dict(self.qr_status_result)


class BridgeHttpSecurityTests(unittest.TestCase):
    TOKEN = "a" * 64

    @classmethod
    def setUpClass(cls):
        cls.service = FakeBridgeService()
        cls.server = bridge.BridgeHTTPServer(
            ("127.0.0.1", 0), bridge.make_handler(cls.service, cls.TOKEN)
        )
        cls.port = cls.server.server_address[1]
        cls.thread = threading.Thread(target=cls.server.serve_forever, daemon=True)
        cls.thread.start()
        cls.opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))

    @classmethod
    def tearDownClass(cls):
        cls.server.shutdown()
        cls.server.server_close()
        cls.thread.join(3)

    def request(
        self,
        method,
        path,
        body=None,
        token=TOKEN,
        content_type="application/json",
        raw_body=None,
    ):
        data = raw_body
        if data is None and body is not None:
            data = json.dumps(body).encode("utf-8")
        request = urllib.request.Request(
            f"http://127.0.0.1:{self.port}{path}", data=data, method=method
        )
        if token is not None:
            request.add_header("Authorization", f"Bearer {token}")
        if content_type is not None:
            request.add_header("Content-Type", content_type)
        try:
            with self.opener.open(request, timeout=5) as response:
                raw = response.read().decode("utf-8")
                return response.status, json.loads(raw) if raw else {}
        except urllib.error.HTTPError as error:
            raw = error.read().decode("utf-8")
            try:
                payload = json.loads(raw) if raw else {}
            except ValueError:
                payload = {"raw": raw}
            return error.code, payload

    def test_loopback_bind_and_auth_content_type_body_limits(self):
        self.assertEqual(self.server.server_address[0], "127.0.0.1")
        status, payload = self.request(
            "POST", "/account/qr/start", body={}, token=None, raw_body=b"{}"
        )
        self.assertEqual(status, 401)
        self.assertEqual(payload["error"]["code"], "unauthorized")

        status, _ = self.request(
            "POST", "/account/qr/start", raw_body=b"{}", token="b" * 64
        )
        self.assertEqual(status, 401)

        status, payload = self.request(
            "POST", "/account/qr/start", raw_body=b"{}", content_type="text/plain"
        )
        self.assertEqual(status, 400)
        self.assertEqual(payload["error"]["code"], "invalid_input")

        status, payload = self.request(
            "POST", "/account/qr/start", raw_body=b"{not json"
        )
        self.assertEqual(status, 400)
        self.assertEqual(payload["error"]["code"], "invalid_input")

        status, payload = self.request(
            "POST", "/account/qr/start", raw_body=b"[]"
        )
        self.assertEqual(status, 400)

        oversized = b'{"x":"' + b"a" * 70000 + b'"}'
        status, payload = self.request(
            "POST", "/account/mfa/verify", raw_body=oversized
        )
        self.assertEqual(status, 413)
        self.assertEqual(payload["error"]["code"], "input_too_large")

    def test_mfa_verify_and_qr_routes_validate_fields_and_redact_errors(self):
        status, payload = self.request(
            "POST", "/account/mfa/verify", body={}, content_type="text/plain"
        )
        self.assertEqual(status, 400)
        self.assertEqual(payload["error"]["code"], "invalid_input")

        base = {
            "mobile": SYNTHETIC_MOBILE,
            "code": SYNTHETIC_CODE,
            "challengeId": "challenge-synthetic-001",
        }
        bad_payloads = [
            {**base, "extra": "x"},
            {"mobile": SYNTHETIC_MOBILE, "code": SYNTHETIC_CODE},
            {**base, "challengeId": "bad id"},
            {**base, "mobile": 13800000000},
            {**base, "mobile": "123"},
            {**base, "code": "1234567x"},
            {**base, "code": "12"},
        ]
        for bad in bad_payloads:
            status, payload = self.request("POST", "/account/mfa/verify", body=bad)
            self.assertEqual(status, 400, bad)
            self.assertEqual(payload["error"]["code"], "invalid_input", bad)
            serialized = json.dumps(payload, ensure_ascii=False)
            self.assertNotIn(SYNTHETIC_MOBILE, serialized)
            self.assertNotIn(SYNTHETIC_CODE, serialized)
        self.assertEqual(self.service.verify_calls, [])

        status, payload = self.request("POST", "/account/mfa/verify", body=base)
        self.assertEqual(status, 200)
        self.assertEqual(payload["status"], "mfaPending")
        self.assertEqual(
            self.service.verify_calls,
            [(SYNTHETIC_MOBILE, SYNTHETIC_CODE, "challenge-synthetic-001")],
        )

        self.service.mfa_error = ValueError("13800000000 synthetic")
        status, payload = self.request("POST", "/account/mfa/verify", body=base)
        self.assertEqual(status, 400)
        self.assertEqual(payload["error"]["code"], "invalid_input")
        self.assertNotIn(SYNTHETIC_MOBILE, json.dumps(payload, ensure_ascii=False))

        logs = []
        original_log = bridge.log_safe
        bridge.log_safe = logs.append
        try:
            self.service.mfa_error = RuntimeError("SENSITIVE-COOKIE-VALUE")
            status, payload = self.request("POST", "/account/mfa/verify", body=base)
        finally:
            bridge.log_safe = original_log
            self.service.mfa_error = None
        self.assertEqual(status, 502)
        self.assertEqual(payload["error"]["code"], "upstream")
        self.assertNotIn("SENSITIVE", json.dumps(payload, ensure_ascii=False))
        self.assertNotIn("SENSITIVE", "\n".join(logs))

        # QR start allows only an empty JSON object.
        status, payload = self.request(
            "POST", "/account/qr/start", body={"unexpected": True}
        )
        self.assertEqual(status, 400)
        status, payload = self.request("POST", "/account/qr/start", body={})
        self.assertEqual(status, 200)
        self.assertEqual(payload["attemptId"], SYNTHETIC_ATTEMPT_A)
        self.assertNotIn("cookie", json.dumps(payload, ensure_ascii=False))
        self.assertNotIn("token", json.dumps(payload, ensure_ascii=False))

        # QR status requires exactly {attemptId: 32 lowercase hex}.
        for bad in (
            {},
            {"attemptId": SYNTHETIC_ATTEMPT_A, "extra": 1},
            {"attemptId": "BAD"},
            {"attemptId": SYNTHETIC_ATTEMPT_A.upper()},
            {"attemptId": SYNTHETIC_ATTEMPT_A[:-1]},
        ):
            status, payload = self.request("POST", "/account/qr/status", body=bad)
            self.assertEqual(status, 400, bad)
            self.assertEqual(payload["error"]["code"], "invalid_input", bad)
        status, payload = self.request(
            "POST", "/account/qr/status", body={"attemptId": SYNTHETIC_ATTEMPT_A}
        )
        self.assertEqual(status, 200)
        self.assertEqual(payload["status"], "confirmed")
        self.assertEqual(self.service.qr_status_calls, [SYNTHETIC_ATTEMPT_A])

        # Unknown POST path stays 404 and unsupported methods are rejected.
        status, payload = self.request("POST", "/account/does-not-exist", body={})
        self.assertEqual(status, 404)
        status, payload = self.request("GET", "/account/qr/start", body=None)
        self.assertEqual(status, 404)

    def test_account_profile_auth_validation_and_safe_response(self):
        status, payload = self.request(
            "POST",
            "/account/profile",
            body={"cookie": SYNTHETIC_COOKIE},
            token=None,
        )
        self.assertEqual(status, 401)
        self.assertEqual(payload["error"]["code"], "unauthorized")

        status, payload = self.request(
            "POST",
            "/account/profile",
            body={"cookie": SYNTHETIC_COOKIE},
            content_type="text/plain",
        )
        self.assertEqual(status, 400)
        self.assertEqual(payload["error"]["code"], "invalid_input")

        baseline_calls = len(self.service.profile_calls)
        bad_payloads = [
            {},
            {"cookie": ""},
            {"cookie": "   ", "token": "  "},
            {"cookie": SYNTHETIC_COOKIE, "extra": "x"},
            {"cookie": 123},
            {"cookie": None, "token": SYNTHETIC_TOKEN},
            {"cookie": "bad\ncookie"},
            {"token": "bad\tvalue"},
            {"cookie": "x" * 16385},
            {"token": "t" * 8193},
        ]
        for bad in bad_payloads:
            status, payload = self.request("POST", "/account/profile", body=bad)
            self.assertEqual(status, 400, bad)
            self.assertEqual(payload["error"]["code"], "invalid_input", bad)
            serialized = json.dumps(payload, ensure_ascii=False)
            self.assertNotIn(SYNTHETIC_COOKIE, serialized)
            self.assertNotIn(SYNTHETIC_TOKEN, serialized)
        self.assertEqual(len(self.service.profile_calls), baseline_calls)

        original_result = self.service.profile_result
        original_error = self.service.profile_error
        logs = []
        original_log = bridge.log_safe
        bridge.log_safe = logs.append
        try:
            self.service.profile_result = {
                "ok": True,
                "uid": "u" * 600,
                "userName": "n" * 300,
                "avatar": "http://img.example.invalid/a.png",
                "cookie": "SENSITIVE-COOKIE",
                "token": "SENSITIVE-TOKEN",
                "extra": "SENSITIVE-EXTRA",
            }
            status, payload = self.request(
                "POST",
                "/account/profile",
                body={"cookie": SYNTHETIC_COOKIE, "token": SYNTHETIC_TOKEN},
            )
            self.assertEqual(status, 200)
            self.assertEqual(
                set(payload.keys()), {"ok", "uid", "userName", "avatar"}
            )
            self.assertTrue(payload["ok"])
            self.assertEqual(len(payload["uid"]), 512)
            self.assertEqual(len(payload["userName"]), 200)
            self.assertEqual(payload["avatar"], "https://img.example.invalid/a.png")
            self.assertEqual(
                self.service.profile_calls[-1],
                (SYNTHETIC_COOKIE, SYNTHETIC_TOKEN),
            )
            serialized = json.dumps(payload, ensure_ascii=False)
            for forbidden in (
                SYNTHETIC_COOKIE,
                SYNTHETIC_TOKEN,
                "SENSITIVE",
            ):
                self.assertNotIn(forbidden, serialized)

            self.service.profile_result = {
                "ok": False,
                "error": "SENSITIVE-UPSTREAM-BODY",
                "cookie": "SENSITIVE-COOKIE",
            }
            status, payload = self.request(
                "POST",
                "/account/profile",
                body={"cookie": SYNTHETIC_COOKIE, "token": SYNTHETIC_TOKEN},
            )
            self.assertEqual(status, 200)
            self.assertEqual(
                payload, {"ok": False, "error": bridge.ACCOUNT_PROFILE_ERROR}
            )
            self.assertNotIn(
                "SENSITIVE", json.dumps(payload, ensure_ascii=False)
            )

            self.service.profile_error = RuntimeError(
                "SENSITIVE-EXCEPTION " + SYNTHETIC_TOKEN
            )
            status, payload = self.request(
                "POST",
                "/account/profile",
                body={"cookie": SYNTHETIC_COOKIE, "token": SYNTHETIC_TOKEN},
            )
            self.assertEqual(status, 200)
            self.assertEqual(
                payload, {"ok": False, "error": bridge.ACCOUNT_PROFILE_ERROR}
            )
            self.assertNotIn(
                "SENSITIVE", json.dumps(payload, ensure_ascii=False)
            )
            self.assertNotIn("SENSITIVE", "\n".join(logs))
        finally:
            bridge.log_safe = original_log
            self.service.profile_result = original_result
            self.service.profile_error = original_error


if __name__ == "__main__":
    unittest.main()
