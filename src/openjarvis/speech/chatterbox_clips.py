"""The voice clips Chatterbox can copy: files in ~/.openjarvis/voices.

A clip is <name>.wav/.mp3/.flac; <name>.json next to it may ask for an effect.
"""

from __future__ import annotations

import json
import os
from typing import TYPE_CHECKING

from openjarvis.tools import jarvis_home

if TYPE_CHECKING:
    from openjarvis.speech.voice_fx import StudioFX

VOICES_DIR = jarvis_home.path("voices")
CLIP_SUFFIXES = (".wav", ".mp3", ".flac")  # the first one wins, as in the server
BUILT_IN_VOICE = "default"


def _clips_by_name() -> dict[str, str]:
    """Voice name -> clip path."""
    clips: dict[str, str] = {}
    try:
        files = sorted(entry for entry in VOICES_DIR.iterdir() if entry.is_file())
    except OSError:  # no voices folder: only the built-in voice
        return clips
    for suffix in CLIP_SUFFIXES:
        for file in files:
            name = file.stem
            # "a.wav.mp3" would be the name "a.wav", which find_clip takes for a path
            is_name = name != BUILT_IN_VOICE and not name.lower().endswith(
                CLIP_SUFFIXES
            )
            if file.suffix.lower() == suffix and is_name:
                clips.setdefault(name, str(file))
    return clips


def voice_names() -> list[str]:
    """The built-in voice and every clip; find_clip knows each of these names."""
    return [BUILT_IN_VOICE, *sorted(_clips_by_name())]


def find_clip(voice_id: str) -> str | None:
    """The clip of a voice: a clip path as it is, or the file of a clip name.

    None = the model's built-in voice, also for the voice names of other backends.
    """
    if voice_id.lower().endswith(CLIP_SUFFIXES):
        return voice_id
    if not voice_id or voice_id == BUILT_IN_VOICE:
        return None
    return _clips_by_name().get(voice_id)


def studio_effect(clip: str | None) -> StudioFX | None:
    """A fresh effect when <clip>.json asks for "studio"."""
    if not clip:
        return None
    try:
        with open(os.path.splitext(clip)[0] + ".json", encoding="utf-8") as f:
            settings = json.load(f)
    except (OSError, ValueError):  # most clips have no such file
        return None
    if not isinstance(settings, dict) or settings.get("fx") != "studio":
        return None
    from openjarvis.speech.voice_fx import StudioFX

    return StudioFX()
