"""Learns how loud his own voice is at the microphone, so he does not interrupt
himself."""

from __future__ import annotations

from collections import deque

import numpy as np

AUDIBLE = 0.005  # quieter speaker sound teaches nothing about the room
MIN_SAMPLES = 40


class EchoGuard:
    def __init__(self, ratio: float) -> None:
        self.ratio = ratio  # the user must be this many times louder; 0 = off
        self.samples: deque[float] = deque(maxlen=600)  # microphone / speaker level

    def learn_and_estimate(self, mic_level: float, speaker_level: float) -> float:
        """Learn from one frame, then say how loud his voice is at the microphone.
        Call it once per frame: every call adds a sample. Infinite until enough is
        learned: no barge-in before that."""
        if speaker_level > AUDIBLE:
            self.samples.append(mic_level / speaker_level)
        if len(self.samples) < MIN_SAMPLES:
            return float("inf")
        return float(np.median(self.samples)) * speaker_level
