"""gateway_auth: password, login cookie and lockout."""

from __future__ import annotations

import json
import time

import gateway_auth
import pytest


def test_password_check():
    auth = gateway_auth.new_auth("secret1")
    assert gateway_auth.password_matches(auth, "secret1")
    assert not gateway_auth.password_matches(auth, "secret2")


def test_cookie_is_signed_and_expires(monkeypatch):
    auth = gateway_auth.new_auth("x")
    cookie = gateway_auth.make_cookie(auth)
    assert gateway_auth.cookie_valid(auth, cookie)
    assert not gateway_auth.cookie_valid(
        gateway_auth.new_auth("x"), cookie
    )  # new password: old logins invalid
    expires, sig = cookie.split(".")
    assert not gateway_auth.cookie_valid(
        auth, "%d.%s" % (int(expires) + 999, sig)
    )  # tampered expiry
    assert not gateway_auth.cookie_valid(auth, "garbage")
    monkeypatch.setattr(gateway_auth.time, "time", lambda: int(expires) + 1)
    assert not gateway_auth.cookie_valid(auth, cookie)


def test_lockout_after_five_wrong_tries(monkeypatch):
    lockout = gateway_auth.LoginLockout()
    for _ in range(gateway_auth.MAX_TRIES - 1):
        lockout.record_failure("10.0.0.7")
    assert not lockout.locked_out("10.0.0.7")
    lockout.record_failure("10.0.0.7")
    assert lockout.locked_out("10.0.0.7") and not lockout.locked_out("10.0.0.8")
    now = time.time()
    monkeypatch.setattr(
        gateway_auth.time, "time", lambda: now + gateway_auth.LOCKOUT_SECONDS + 1
    )
    assert not lockout.locked_out("10.0.0.7")


@pytest.mark.parametrize(
    "setting, length, saved",
    [(None, 7, False), (None, 8, True), ("4", 4, True), ("x", 7, False)],
)
def test_shortest_password(monkeypatch, tmp_path, setting, length, saved):
    monkeypatch.setenv("JARVIS_GATEWAY_DIR", str(tmp_path / "new"))
    monkeypatch.setattr(gateway_auth, "PBKDF2_ITERATIONS", 1000)
    monkeypatch.setattr(gateway_auth.getpass, "getpass", lambda _prompt: "p" * length)
    monkeypatch.delenv("JARVIS_GATEWAY_MIN_PASSWORD", raising=False)
    if setting:
        monkeypatch.setenv("JARVIS_GATEWAY_MIN_PASSWORD", setting)
    assert gateway_auth.set_password() == (0 if saved else 1)
    assert gateway_auth.auth_file().is_file() is saved


GOOD = {"salt": "aa", "hash": "bb", "secret": "cc"}


@pytest.mark.parametrize(
    "data",
    [
        [],
        None,
        "text",
        {},
        {**GOOD, "secret": ""},
        {**GOOD, "secret": 5},
        {**GOOD, "salt": "no hex"},
        {"salt": "aa", "hash": "bb"},
    ],
)
def test_an_incomplete_password_file_lets_nobody_in(
    monkeypatch, tmp_path, caplog, data
):
    monkeypatch.setenv("JARVIS_GATEWAY_DIR", str(tmp_path))
    assert gateway_auth.load_auth() is None and caplog.text == ""  # no password yet
    gateway_auth.auth_file().write_text(json.dumps(GOOD))
    assert gateway_auth.load_auth() == GOOD
    gateway_auth.auth_file().write_text(json.dumps(data))
    assert gateway_auth.load_auth() is None
    assert "nobody can log in" in caplog.text
