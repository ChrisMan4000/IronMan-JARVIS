"""The "Match the mood" rules in SOUL.md: one line per mood the voice engine can hear.

A spoken question can start with ``[mood: sad]`` (added by the HUD, heard by
``tools/voice-engine``). The rules tell the model which tone goes with it.
SOUL.md is the only place they are stored; the HUD settings edit the lines.
"""

from __future__ import annotations

import os
import re
from pathlib import Path

DEFAULT_TONES: dict[str, str] = {
    "angry": "calm, short and factual; no jokes, solve the problem first",
    "disgusted": "dry and matter-of-fact; agree briefly, then move on",
    "fearful": "calm and reassuring; clear steps, no sarcasm",
    "happy": "cheerful and playful; wit welcome",
    "neutral": "your normal tone",
    "other": "your normal tone",
    "sad": "warm and gentle; no sarcasm, a little kindness first",
    "surprised": "lively and curious; explain clearly",
    "unknown": "your normal tone",
}
HEADING = "## Match the mood"
INTRO = (
    "A question can start with a tag like [mood: sad]: how the user's voice "
    "sounded. Use it only for the tone of your reply. Never mention or repeat "
    "the tag, never put it in a tool call, and do not comment on the mood unless "
    "asked. If the words clearly say something else, trust the words. No tag: "
    "your normal tone."
)
_LINE = re.compile(
    r"^- (" + "|".join(DEFAULT_TONES) + r"): match tone: (.*)$", re.MULTILINE
)
_TAG = re.compile(r"^\[mood: [a-z]+\] ")


def strip_mood_tag(text: str) -> str:
    """The question without its mood tag (for memory and search)."""
    return _TAG.sub("", text) if isinstance(text, str) else text


def parse_tones(soul: str) -> dict[str, str]:
    """Tones found in SOUL.md text (moods without a line are left out)."""
    return {m.group(1): m.group(2).strip() for m in _LINE.finditer(soul)}


def with_tones(soul: str, tones: dict[str, str]) -> str:
    """SOUL.md text with *tones* written in; everything else stays as it is."""
    new = {
        k: " ".join(str(v).split())[:200] or DEFAULT_TONES[k]
        for k, v in tones.items()
        if k in DEFAULT_TONES
    }
    found = parse_tones(soul)
    soul = _LINE.sub(
        lambda m: f"- {m.group(1)}: match tone: {new.get(m.group(1), m.group(2))}",
        soul,
    )
    missing = [k for k in DEFAULT_TONES if k not in found]
    if not missing:
        return soul
    lines = "\n".join(
        f"- {k}: match tone: {new.get(k, DEFAULT_TONES[k])}" for k in missing
    )
    if HEADING in soul:
        head, rest = soul.split(HEADING, 1)
        body, sep, after = rest.partition("\n## ")
        tail = f"\n## {after}" if sep else ""
        return f"{head}{HEADING}{body.rstrip()}\n{lines}\n{tail}"
    return f"{soul.rstrip()}\n\n{HEADING}\n\n{INTRO}\n\n{lines}\n"


def write_tones(path: Path, tones: dict[str, str]) -> dict[str, str]:
    """Write *tones* into the SOUL.md at *path* and return what the file now says."""
    old = path.read_text(encoding="utf-8") if path.exists() else ""
    new = with_tones(old, tones)
    if new != old:
        tmp = path.with_suffix(".md.tmp")
        tmp.write_text(new, encoding="utf-8")
        os.replace(tmp, path)
    return parse_tones(path.read_text(encoding="utf-8"))
