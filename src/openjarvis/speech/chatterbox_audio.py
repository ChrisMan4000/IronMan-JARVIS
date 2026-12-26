"""Sound arithmetic for the Chatterbox voice: trimming, joining, pace, 16-bit output.

Works on plain 1-D float arrays, so it needs neither torch nor a loaded model.
"""

from __future__ import annotations

import logging

import numpy as np
from numpy.typing import NDArray

logger = logging.getLogger(__name__)

Samples = NDArray[np.floating]

SAMPLE_RATE = 24000  # Chatterbox output rate
TOKENS_PER_SECOND = 25  # Chatterbox speech tokens per second of audio
SAMPLES_PER_TOKEN = SAMPLE_RATE // TOKENS_PER_SECOND

# Tail trim: Chatterbox sometimes keeps "talking" (mumbling) after the real sentence.
# After the sentence's expected length, the audio is cut at the first clear pause.
CHARS_PER_SECOND = 18.0  # speaking rate measured with the cloned voice: 15-21
RUNAWAY_FACTOR = 1.8  # only audio longer than this many times the expected length
RUNAWAY_EXTRA = 1.0  # ... plus this many seconds is trimmed: normal speech never is
FRAME_SECONDS = 0.02  # loudness is measured per frame of this length
PAUSE_SECONDS = 0.3  # a pause at least this long counts as "sentence over"
QUIET_SHARE = 0.04  # quiet = below this share of the loudest frame
KEEP_AFTER_PAUSE = 0.15  # seconds of the pause kept, so the last word fades naturally
FADE_SECONDS = 0.03

HOLDBACK_TOKENS = 3  # newest tokens are decoded again next round (sound settles)
CONTEXT_TOKENS = 25  # tokens already sent that are decoded again as context
CROSSFADE_SAMPLES = 240  # 10 ms blended between rounds

MIN_STRETCH_SAMPLES = 2048  # shorter than one stretch window: left as it is
PCM_PEAK = 32767


def longest_normal_seconds(text: str) -> float:
    """Speech longer than this is not only the text any more."""
    return len(text) / CHARS_PER_SECOND * RUNAWAY_FACTOR + RUNAWAY_EXTRA


def _fade_out(samples: Samples, rate: int = SAMPLE_RATE) -> None:
    """Fade the end to zero in place, so it does not click."""
    fade = min(len(samples), int(rate * FADE_SECONDS))
    samples[len(samples) - fade :] *= np.linspace(1.0, 0.0, fade, dtype=samples.dtype)


def trim_tail(samples: Samples, text: str, rate: int = SAMPLE_RATE) -> Samples:
    """Cut mumbling after the real sentence: the audio up to the first clear pause
    after the sentence's expected length (a shorter copy, or the same array when
    there is nothing to cut)."""
    frame = max(1, int(rate * FRAME_SECONDS))
    n = len(samples) // frame
    if n < 3 or len(samples) / rate < longest_normal_seconds(text):
        return samples
    rms = np.sqrt(np.mean(np.square(samples[: n * frame].reshape(n, frame)), axis=1))
    quiet = rms < rms.max() * QUIET_SHARE
    pause_frames = max(1, int(PAUSE_SECONDS / FRAME_SECONDS))
    run = 0
    for i in range(int(len(text) / CHARS_PER_SECOND / FRAME_SECONDS), n):
        run = run + 1 if quiet[i] else 0
        if run == pause_frames:
            break
    else:
        return samples
    if quiet[i + 1 :].all():
        return samples  # only silence follows: nothing to cut
    pause_start = i - pause_frames + 1
    cut = (pause_start + int(KEEP_AFTER_PAUSE / FRAME_SECONDS)) * frame
    kept = samples[:cut].copy()
    _fade_out(kept, rate)
    logger.info(
        "Chatterbox: cut %.2f s of mumbling after a text of %d characters",
        (len(samples) - cut) / rate,
        len(text),
    )
    return kept


class ChunkJoiner:
    """Turns overlapping decoded windows into pieces that join without a click.

    Every window starts CONTEXT_TOKENS before the sound already sent. The end of a
    piece is held back and blended with the same samples of the next window.
    """

    def __init__(self) -> None:
        self._sent = 0  # samples given out so far
        self._held_back: Samples | None = None  # samples [_sent, _sent + crossfade)

    @property
    def started(self) -> bool:
        """True once a piece was given out."""
        return self._sent > 0

    @property
    def first_token(self) -> int:
        """The token at which the next window has to start."""
        return max(0, self._sent // SAMPLES_PER_TOKEN - CONTEXT_TOKENS)

    def add(self, window: Samples, *, last: bool) -> Samples | None:
        """The new sound in a window decoded from first_token on, None = too little."""
        offset = self.first_token * SAMPLES_PER_TOKEN
        end = offset + len(window)
        if not last:
            end = max(self._sent, end - HOLDBACK_TOKENS * SAMPLES_PER_TOKEN)
            if end - self._sent <= CROSSFADE_SAMPLES:
                return None
        piece = window[self._sent - offset : max(0, end - offset)].copy()
        if self._held_back is not None and len(piece) >= CROSSFADE_SAMPLES:
            rise = np.linspace(0.0, 1.0, CROSSFADE_SAMPLES, dtype=np.float32)
            blended = self._held_back * (1 - rise) + piece[:CROSSFADE_SAMPLES] * rise
            piece[:CROSSFADE_SAMPLES] = blended
        if last:
            self._sent, self._held_back = end, None
            _fade_out(piece)
            return piece
        self._sent = end - CROSSFADE_SAMPLES
        self._held_back = piece[-CROSSFADE_SAMPLES:].copy()
        return piece[:-CROSSFADE_SAMPLES]


def change_pace(samples: Samples, speed: float) -> Samples:
    """Speaking pace (0.7-1.3) without changing the pitch; 1.0 = untouched."""
    try:
        speed = float(speed or 1.0)
    except (TypeError, ValueError):
        speed = 1.0
    if abs(speed - 1.0) < 0.02 or len(samples) < MIN_STRETCH_SAMPLES:
        return samples
    import librosa

    rate = min(1.3, max(0.7, speed))
    return librosa.effects.time_stretch(samples.astype("float32"), rate=rate)


def silence(seconds: float) -> Samples:
    return np.zeros(int(SAMPLE_RATE * seconds), np.float32)


def to_pcm16(samples: Samples) -> bytes:
    """16-bit mono PCM, as the HUD plays it."""
    return (np.clip(samples, -1, 1) * PCM_PEAK).astype(np.int16).tobytes()
