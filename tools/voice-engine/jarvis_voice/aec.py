"""Acoustic echo cancellation with the WebRTC audio processing module (via `livekit`, Apache-2.0).
Far end = what goes to the speaker, near end = mic. Runs on CPU, 10 ms frames at 16 kHz."""
import threading
from collections import deque

import numpy as np

SR, N = 16000, 160


def _i16(x):
    return (np.clip(x, -1, 1) * 32767).astype(np.int16)


class Aec:
    def __init__(self, delay_ms=150, noise_suppression=True):
        from livekit import rtc
        self.rtc = rtc
        self.apm = rtc.AudioProcessingModule(echo_cancellation=True, noise_suppression=noise_suppression,
                                             high_pass_filter=True)
        self.apm.set_stream_delay_ms(int(delay_ms))
        self.far = deque()
        self.far_buf = np.zeros(0, np.float32)
        self.near_buf = np.zeros(0, np.float32)
        self.lock = threading.Lock()

    def feed_far(self, x16k):
        """Speaker audio at 16 kHz (called from the speaker callback)."""
        with self.lock:
            self.far_buf = np.concatenate([self.far_buf, x16k.astype(np.float32)])
            while len(self.far_buf) >= N:
                self.far.append(self.far_buf[:N])
                self.far_buf = self.far_buf[N:]
            while len(self.far) > 100:            # never lag more than 1 s
                self.far.popleft()

    def process(self, mic16k):
        """Mic audio at 16 kHz in, echo-free mic audio out (same length over time)."""
        self.near_buf = np.concatenate([self.near_buf, mic16k.astype(np.float32)])
        out = []
        while len(self.near_buf) >= N:
            chunk, self.near_buf = self.near_buf[:N], self.near_buf[N:]
            with self.lock:
                fars = list(self.far)
                self.far.clear()
            for f in fars:
                self.apm.process_reverse_stream(self.rtc.AudioFrame(_i16(f).tobytes(), SR, 1, N))
            fr = self.rtc.AudioFrame(_i16(chunk).tobytes(), SR, 1, N)
            self.apm.process_stream(fr)
            out.append(np.frombuffer(bytes(fr.data.cast("B")), np.int16).astype(np.float32) / 32767)
        return np.concatenate(out) if out else np.zeros(0, np.float32)
