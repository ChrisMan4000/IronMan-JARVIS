"""An answer as a WAV file (route /wav in hud_server.py)."""

from __future__ import annotations

import io
import wave

import numpy as np

from .chunker import split_text
from .interfaces import TextToSpeech
from .speakable import expand


def wav_bytes(tts: TextToSpeech, text: str, lang: str) -> bytes:
    """Runs in the voice thread: sentence by sentence, like the HUD does."""
    parts, sr = [], 24000
    for piece in split_text(text):
        pcm, sr = tts.synth(expand(piece, lang), lang)
        parts.append(np.asarray(pcm, dtype=np.float32).reshape(-1))
    pcm = np.concatenate(parts) if parts else np.zeros(1, np.float32)
    out = io.BytesIO()
    with wave.open(out, "wb") as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(int(sr))
        w.writeframes((np.clip(pcm, -1, 1) * 32767).astype("<i2").tobytes())
    return out.getvalue()
