"""The shared reply builder of the home-control tools."""

from __future__ import annotations

import pytest

from openjarvis.tools import tool_reply


def test_reply_carries_name_text_and_flag():
    reply = tool_reply.reply_for("demo")
    r = reply("all good")
    assert (r.tool_name, r.content, r.success) == ("demo", "all good", True)
    r = reply("state must be on or off.", ok=False)
    assert (r.content, r.success) == ("state must be on or off.", False)


class DeviceError(Exception):
    pass


class DeviceBusy(DeviceError):
    pass


@pytest.mark.parametrize(
    "error, text, logged",
    [
        (tool_reply.InputError("Which room?"), "Which room?", False),
        (DeviceBusy("later"), "Demo is busy", False),
        (DeviceError("off"), "Demo error: off", False),
        (RuntimeError("C:/secret/key.txt"), "Demo error: RuntimeError", True),
    ],
)
def test_every_error_becomes_a_failed_reply(caplog, error, text, logged):
    known = {DeviceBusy: "Demo is busy", DeviceError: "{label}: {error}"}

    @tool_reply.errors_as_replies("demo", "Demo error", known)
    def execute(**_params):
        raise error

    reply = execute(action="on")
    assert (reply.tool_name, reply.content, reply.success) == ("demo", text, False)
    assert ("demo failed (action on)" in caplog.text) is logged


def test_an_answer_passes_the_error_guard_unchanged():
    answer = tool_reply.reply_for("demo")("fine")
    guarded = tool_reply.errors_as_replies("demo", "Demo error")(lambda **_p: answer)
    assert guarded(action="on") is answer


def test_one_of():
    assert tool_reply.one_of(["on", "off"]) == "on or off"
    assert tool_reply.one_of(["set", "off", "auto"]) == "set, off or auto"
