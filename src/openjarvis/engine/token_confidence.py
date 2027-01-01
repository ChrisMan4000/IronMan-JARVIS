"""How sure the model was of its answer, measured from its token probabilities.

The "NN% confidence" a small model writes itself is a guess, and it copies the number
of earlier answers. The engine scores each answer here and the chat route hands the
score to the HUD. Both run on the same worker thread, so the score is kept per thread
(IronMan J.A.R.V.I.S.).
"""

from __future__ import annotations

import math
import re
import threading
from typing import Any

_last = threading.local()

# the model's own guess at the start and its source list are not part of the answer
_OWN_GUESS = re.compile(
    r"\s*\**\(?(?:NN)?\s?(?:\d{1,3}(?:\.\d+)?\s?%)?\)?\s*confiden(?:ce|t)\b"
    r"\**[.,:;]?\**\s*",
    re.IGNORECASE,
)
_SOURCE_LIST = re.compile(r"(?:^|\s)\**(?:Sources|Links)\**:", re.IGNORECASE)


def score(tokens: list[dict[str, Any]] | None) -> int | None:
    """Percent from OpenAI ``choices[0].logprobs.content``; None without a score."""
    try:
        words = [(str(t["token"]), float(t["logprob"])) for t in tokens or []]
    except (KeyError, TypeError, ValueError):
        return None
    text = "".join(word for word, _ in words)
    guess = _OWN_GUESS.match(text)
    start = guess.end() if guess else 0
    sources = _SOURCE_LIST.search(text, start)
    end = sources.start() if sources else len(text)
    counted = []
    position = 0
    for word, logprob in words:
        if start <= position < end:
            counted.append(logprob)
        position += len(word)
    if not counted:
        return None
    return round(100 * math.exp(sum(counted) / len(counted)))


def remember(value: int | None) -> None:
    """Keep the score of the answer this thread just got."""
    _last.value = value


def take() -> int | None:
    """The score of this thread's last answer, once; None without one."""
    value = getattr(_last, "value", None)
    _last.value = None
    return value
