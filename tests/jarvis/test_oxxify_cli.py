"""tools/oxxify.py: likely failures end with a message, not with a traceback."""

from __future__ import annotations

import json

import oxxify
import pytest

from openjarvis.tools import oxxify_vent
from openjarvis.tools.oxxify_protocol import AuthError


@pytest.fixture
def cfg_file(tmp_path, monkeypatch):
    path = tmp_path / "oxxify.json"
    monkeypatch.setattr(oxxify_vent, "CFG_FILE", str(path))
    return path


def raising(error):
    def fail(*_args, **_kwargs):
        raise error

    return fail


@pytest.mark.parametrize(
    "content, text",
    [
        (None, "not set up yet"),
        ("{half", "is damaged"),
        ("[]", "is damaged"),
        ('{"password": "1111"}', "is damaged"),
    ],
)
def test_status_without_a_usable_setup(cfg_file, capsys, content, text):
    if content:
        cfg_file.write_text(content)
    assert oxxify.main(["oxxify.py"]) == 1
    assert text in capsys.readouterr().err


@pytest.mark.parametrize(
    "error, text",
    [(AuthError("refused"), "Wrong password"), (OSError("silent"), "did not answer")],
)
def test_unit_errors_are_explained(cfg_file, monkeypatch, capsys, error, text):
    cfg_file.write_text(json.dumps({"ip": "192.168.1.30", "id": "X"}))
    monkeypatch.setattr(oxxify, "read_configured_status", raising(error))
    assert oxxify.main(["oxxify.py", "status"]) == 1
    assert text in capsys.readouterr().err

    before = cfg_file.read_text()
    monkeypatch.setattr(oxxify, "discover", lambda: [("192.168.1.31", "X")])
    monkeypatch.setattr(oxxify, "read_status", raising(error))
    assert oxxify.main(["oxxify.py", "setup", "1234"]) == 1
    assert text in capsys.readouterr().err
    assert cfg_file.read_text() == before  # nothing saved
