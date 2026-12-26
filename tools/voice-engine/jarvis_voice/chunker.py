"""Turns a token stream into speakable pieces: first piece short (fast first audio),
then sentences."""

from __future__ import annotations

import re

from .speakable import NO_END

_END = re.compile(r"[.!?…:;]\s|[.!?…]$|\n")
_SOFT = re.compile(r",\s")
# A Markdown link keeps its label. One inner pair of brackets is allowed in label and
# address ("[[1]](url)", "[x](.../a_(b))"); every part stops at the next bracket, so
# crafted text cannot make the search slow.
_LABEL = r"[^\[\]]*(?:\[[^\[\]]*\][^\[\]]*)?"
_URL = r"[^()]*(?:\([^()]*\)[^()]*)?"
_MD = re.compile(r"[*_#`>|]+|\[(" + _LABEL + r")\]\(" + _URL + r"\)")


def clean(text: str) -> str:
    text = _MD.sub(lambda m: m.group(1) or "", text)
    return re.sub(r"\s+", " ", text).strip()


class Chunker:
    def __init__(
        self, first_min: int = 12, first_soft: int = 40, max_len: int = 220
    ) -> None:
        self.buf = ""
        self.first = True
        self.first_min, self.first_soft, self.max_len = first_min, first_soft, max_len

    def feed(self, token: str) -> list[str]:
        self.buf += token
        out = []
        while True:
            piece = self._cut()
            if not piece:
                break
            out.append(piece)
        return out

    def _cut(self) -> str | None:
        b = self.buf
        m = _END.search(b, self.first_min if self.first else 1)
        # "z.B. das", "e.g. this", "am 3. Mai": not a sentence end
        while m and NO_END.search(b[: m.start() + 1]):
            m = _END.search(b, m.end())
        cut = m.end() if m else None
        if cut is None and self.first and len(b) >= self.first_soft:
            s = _SOFT.search(b, self.first_min)
            cut = s.end() if s else None
        if cut is None and len(b) >= self.max_len:
            sp = b.rfind(" ", 0, self.max_len)
            cut = sp if sp > 0 else self.max_len
        if cut is None:
            return None
        piece, self.buf = clean(b[:cut]), b[cut:]
        if not piece or not re.search(r"\w", piece):
            return self._cut() if self.buf else None
        self.first = False
        return piece

    def flush(self) -> list[str]:
        piece, self.buf = clean(self.buf), ""
        return [piece] if re.search(r"\w", piece) else []


def split_text(text: str) -> list[str]:
    """A finished text in the pieces the voice speaks one after the other."""
    chunker = Chunker()
    return chunker.feed(text + " ") + chunker.flush()
