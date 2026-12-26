"""Acoustic echo cancellation with the WebRTC audio processing module
(via `livekit`, Apache-2.0). Far end = what goes to the speaker, near end = mic.
Runs on CPU, 10 ms frames at 16 kHz."""

from __future__ import annotations

import threading
from collections import deque
from typing import TYPE_CHECKING

import numpy as np

from .interfaces import Audio

if TYPE_CHECKING:
    from livekit import rtc

SAMPLE_RATE = 16000
FRAME = 160  # 10 ms
MAX_LAG_FRAMES = 100  # speaker sound waiting for the microphone: 1 s at most
INT16_MAX = 32767


class Aec:
    def __init__(self, delay_ms: int = 150, noise_suppression: bool = True) -> None:
        from livekit import rtc

        self.rtc = rtc
        self.apm = rtc.AudioProcessingModule(
            echo_cancellation=True,
            noise_suppression=noise_suppression,
            high_pass_filter=True,
        )
        self.apm.set_stream_delay_ms(int(delay_ms))
        self.far: deque[Audio] = deque(maxlen=MAX_LAG_FRAMES)
        self.far_rest = np.zeros(0, np.float32)
        self.near_rest = np.zeros(0, np.float32)
        self.lock = threading.Lock()

    def _frame(self, samples: Audio) -> rtc.AudioFrame:
        pcm = (np.clip(samples, -1, 1) * INT16_MAX).astype(np.int16)
        return self.rtc.AudioFrame(pcm.tobytes(), SAMPLE_RATE, 1, FRAME)

    def feed_far(self, speaker: Audio) -> None:
        """Speaker audio at 16 kHz (called from the speaker callback)."""
        with self.lock:
            self.far_rest = np.concatenate([self.far_rest, speaker.astype(np.float32)])
            while len(self.far_rest) >= FRAME:
                self.far.append(self.far_rest[:FRAME])
                self.far_rest = self.far_rest[FRAME:]

    def process(self, mic: Audio) -> Audio:
        """Mic audio at 16 kHz in, without echo out (same length over time)."""
        self.near_rest = np.concatenate([self.near_rest, mic.astype(np.float32)])
        out = []
        while len(self.near_rest) >= FRAME:
            near, self.near_rest = self.near_rest[:FRAME], self.near_rest[FRAME:]
            with self.lock:
                far = list(self.far)
                self.far.clear()
            for played in far:
                self.apm.process_reverse_stream(self._frame(played))
            frame = self._frame(near)
            self.apm.process_stream(frame)  # works in place
            pcm = np.frombuffer(bytes(frame.data.cast("B")), np.int16)
            out.append(pcm.astype(np.float32) / INT16_MAX)
        return np.concatenate(out) if out else np.zeros(0, np.float32)
