"""helper_tado and tado_login: a failed login must never lose the working one."""

from __future__ import annotations

import subprocess

import helper_tado
import pytest
import tado_login

from openjarvis.tools import tado_heating

LINK = "https://login.tado.com/oauth2/device?user_code=ABC123"


class FakeProcess:
    """A tado_login.py that ends with `code`, or runs until it is killed (None)."""

    def __init__(self, code=None):
        self.returncode = code

    def poll(self):
        return self.returncode

    def kill(self):
        if self.returncode is None:
            self.returncode = 1

    def wait(self, timeout=None):
        if self.returncode is None:
            raise subprocess.TimeoutExpired("tado_login", timeout)
        return self.returncode


class NoThread:
    """The tests call _finish themselves instead of waiting for a thread."""

    def __init__(self, target, args, daemon):
        pass

    def start(self):
        pass


@pytest.fixture
def token(tmp_path, monkeypatch):
    path = tmp_path / "tado-token.json"
    path.write_text("old login")
    monkeypatch.setattr(tado_heating, "TOKEN_FILE", path)
    return path


@pytest.fixture
def login(token, tmp_path, monkeypatch):
    monkeypatch.setattr(helper_tado, "LOG", tmp_path / "log.txt")
    monkeypatch.setattr(helper_tado.threading, "Thread", NoThread)
    monkeypatch.setattr(helper_tado.time, "sleep", lambda _s: None)
    return helper_tado.TadoLogin()


@pytest.fixture
def launch(monkeypatch):
    """launch(process, output): what the next Popen returns and prints."""

    def prepare(process, output=f"Status: x\nLOGIN_URL {LINK}\n"):
        def popen(_args, stdout, **_kwargs):
            stdout.write(output.encode())
            return process

        monkeypatch.setattr(helper_tado.subprocess, "Popen", popen)
        return process

    return prepare


def test_approved_login_replaces_the_old_one(login, token, launch):
    process = launch(FakeProcess())
    assert login.start() == {"ok": True, "url": LINK}
    assert login.status()["state"] == "waiting"
    token.write_text("new login")
    process.returncode = 0
    login._finish(process)
    assert token.read_text() == "new login"
    assert list(token.parent.glob("*.old")) == []
    assert login.status()["state"] == "logged_in"


def test_login_that_was_not_approved_restores_the_old_one(login, token, launch):
    process = launch(FakeProcess())
    login.start()
    assert not token.exists()
    login._finish(process)  # never ends by itself: killed after LOGIN_SECONDS
    assert token.read_text() == "old login"
    assert login.status()["state"] == "failed"


def test_login_that_cannot_start_restores_the_old_one(login, token, monkeypatch):
    def broken(*_args, **_kwargs):
        raise OSError("no such program")

    monkeypatch.setattr(helper_tado.subprocess, "Popen", broken)
    with pytest.raises(OSError):
        login.start()
    assert token.read_text() == "old login"
    assert login.status()["state"] == "failed"


def test_a_newer_code_is_not_disturbed_by_the_replaced_one(login, token, launch):
    first = launch(FakeProcess())
    login.start()
    second = launch(FakeProcess())
    login.start()
    login._finish(first)
    assert login.status()["state"] == "waiting" and not token.exists()
    login._finish(second)
    assert token.read_text() == "old login"


def test_no_link_ends_the_process(login, launch):
    process = launch(FakeProcess(), output="Status: x\n")
    assert login.start()["ok"] is False
    assert process.returncode == 1


def test_link_is_only_read_from_a_complete_line():
    assert helper_tado.login_link(f"LOGIN_URL {LINK[:30]}") is None
    assert helper_tado.login_link(f"Open {LINK}\nLOGIN_URL {LINK}\r\n") == LINK


def test_the_login_script_prints_the_line_the_helper_reads(monkeypatch, capsys):
    class FakeTado:
        def __init__(self, token_file_path):
            pass

        def device_activation_status(self):
            return "PENDING"

        def device_verification_url(self):
            return LINK

        def device_activation(self):
            pass

    monkeypatch.setattr(tado_login, "Tado", FakeTado)
    monkeypatch.setenv("JARVIS_TADO_NO_BROWSER", "1")
    tado_login.main()
    assert helper_tado.login_link(capsys.readouterr().out) == LINK
