"""One place that builds the short text replies of the IronMan tools.

Every tool (Hue, Oxxify, Tado, Sonos, RSS, document search) answers with a
ToolResult carrying its own name, the text and a success flag:

    _reply = tool_reply.reply_for(TOOL_NAME)
    return _reply("Sent: Kitchen on.")
    return _reply("No rooms found.", ok=False)

A request that cannot be done as given raises InputError; its message is written for
the user and becomes the reply. errors_as_replies() turns that and every other error
of a tool's execute() into a failed reply.
"""

from __future__ import annotations

import functools
import logging
from collections.abc import Callable, Mapping, Sequence
from typing import Any, Protocol

from openjarvis.core.types import ToolResult

Execute = Callable[..., ToolResult]


class InputError(ValueError):
    """The request cannot be sent as given; the message goes back to the user."""


class Reply(Protocol):
    """Answers as one tool; ok=False marks the call as failed."""

    def __call__(self, text: str, ok: bool = True) -> ToolResult: ...


def reply_for(tool_name: str) -> Reply:
    """A function reply(text, ok=True) that answers as this tool."""

    def reply(text: str, ok: bool = True) -> ToolResult:
        return ToolResult(tool_name=tool_name, content=text, success=ok)

    return reply


def one_of(names: Sequence[str]) -> str:
    """The names as "a, b or c", for an error text."""
    return " or ".join([", ".join(names[:-1]), names[-1]])


def errors_as_replies(
    tool_name: str,
    label: str,
    known: Mapping[type[Exception], str] | None = None,
) -> Callable[[Execute], Execute]:
    """Decorator for a tool's execute(): every error becomes a short failed reply.

    InputError answers with its own message. known holds the reply for the errors this
    tool expects, with {label} and {error} for the label and the error's message; the
    first entry that fits counts, so a subclass comes before its base class. Anything
    else is logged and answered as "<label>: <error type>": its message could name a
    secret or a path.
    """
    reply = reply_for(tool_name)
    replies: dict[type[Exception], str] = {InputError: "{error}", **(known or {})}

    def decorate(execute: Execute) -> Execute:
        @functools.wraps(execute)
        def guarded(*args: Any, **params: Any) -> ToolResult:
            try:
                return execute(*args, **params)
            except Exception as e:
                for error_type, text in replies.items():
                    if isinstance(e, error_type):
                        return reply(text.format(label=label, error=e), ok=False)
                logging.getLogger(execute.__module__).exception(
                    "%s failed (action %s)", tool_name, params.get("action", "-")
                )
                return reply("%s: %s" % (label, type(e).__name__), ok=False)

        return guarded

    return decorate
