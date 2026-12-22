"""Mic capture + interruptible speaker playback (sounddevice / WASAPI)."""
import asyncio
import threading
import time
from collections import deque

import numpy as np

MIC_SR, FRAME = 16000, 512
OUT_SR = 24000
CUSHION_S = 1.2     # audio collected before he starts talking, so a short GPU jam (LLM busy) is not heard as a hole


def _dev(name):
    return None if name in ("", None) else (int(name) if str(name).isdigit() else name)


def resample(x, sr_in, sr_out):
    if sr_in == sr_out or len(x) == 0:
        return x.astype(np.float32)
    n = int(round(len(x) * sr_out / sr_in))
    return np.interp(np.linspace(0, len(x) - 1, n), np.arange(len(x)), x).astype(np.float32)


class Mic:
    def __init__(self, device="", aec=None):
        self.device = _dev(device)
        self.queue = None
        self.aec = aec
        self.rest = np.zeros(0, np.float32)

    def start(self, loop):
        import sounddevice as sd
        self.queue = asyncio.Queue(maxsize=200)

        def cb(indata, frames, t, status):
            x = indata[:, 0].copy()
            if self.aec:
                x = np.concatenate([self.rest, self.aec.process(x)])
                while len(x) >= FRAME:                 # VAD needs exactly 512 samples
                    loop.call_soon_threadsafe(self._put, x[:FRAME])
                    x = x[FRAME:]
                self.rest = x
            else:
                loop.call_soon_threadsafe(self._put, x)

        self.stream = sd.InputStream(samplerate=MIC_SR, channels=1, dtype="float32",
                                     blocksize=FRAME, device=self.device, callback=cb)
        self.stream.start()

    def _put(self, f):
        if self.queue.full():
            self.queue.get_nowait()
        self.queue.put_nowait(f)

    async def frames(self):
        while True:
            yield await self.queue.get()


class Player:
    """Queue of PCM pieces, each tagged with a generation id. stop() empties it at once;
    pieces from an old generation are dropped on arrival, so stale audio can never play."""

    tail = np.zeros(4096, np.float32)   # the last samples that went out, for the HUD's spectrogram

    def __init__(self, device="", real=True, aec=None):
        self.aec = aec
        self.lock = threading.Lock()
        self.q = deque()
        self.gen = 0
        self.pos = 0
        self.level = 0.0          # recent output loudness (echo guess)
        self.last_out = 0.0
        self.played_text = []     # texts fully or partly played this generation
        self.out_hist = deque(maxlen=400)   # (time, rms) of what went to the speaker
        self.paused = False
        self.hold = True          # collecting the cushion, nothing plays yet
        self.complete = False     # all audio of this answer is queued: nothing more to wait for
        self.gaps = 0             # times the speaker ran dry in this answer
        self.gain = 1.0
        self.sr, self.ch = OUT_SR, 1
        if real:
            import sounddevice as sd
            dev = _dev(device)
            if dev is None:       # WASAPI default: native rate, no Windows resampling (HDMI/Sonos friendly)
                apis = sd.query_hostapis()
                w = next((h for h in apis if "WASAPI" in h["name"]), None)
                dev = w["default_output_device"] if w else None
            info = sd.query_devices(dev, "output")
            self.sr = int(info["default_samplerate"])
            err = None
            # WASAPI shared mode only accepts the device's own channel count (HDMI = 8)
            for ch in dict.fromkeys([info["max_output_channels"], 2, 1]):
                try:
                    self.stream = sd.OutputStream(samplerate=self.sr, channels=ch, dtype="float32",
                                                  device=dev, latency="high", callback=self._cb)
                    self.ch = ch
                    break
                except Exception as e:
                    err = e
            else:
                raise err
            self.stream.start()
            print(f"Speaker: {info['name']} @ {self.sr} Hz, {self.ch} ch")

    def play(self, gen, pcm, sr, text=""):
        pcm = resample(np.asarray(pcm, dtype=np.float32).reshape(-1), sr, self.sr)
        with self.lock:
            if gen != self.gen:
                return False      # stale: belongs to an interrupted answer
            self.q.append((pcm, text))
        return True

    def stop(self, new_gen):
        with self.lock:
            self.gen = new_gen
            self.q.clear()
            self.pos = 0
            self.paused = False
            self.hold, self.complete, self.gaps = True, False, 0
        self.level = 0.0
        self.last_out = 0.0

    def finish(self, gen):
        """The answer is fully queued: play the rest without waiting for a cushion."""
        with self.lock:
            if gen == self.gen:
                self.complete = True

    def busy(self):
        with self.lock:
            return bool(self.q) or (time.monotonic() - self.last_out) < 0.15

    def pull(self, n):
        out = np.zeros(n, dtype=np.float32)
        i = 0
        with self.lock:
            if self.hold and (self.complete or sum(len(p) for p, _ in self.q) >= CUSHION_S * self.sr):
                self.hold = False
            while i < n and self.q and not self.paused and not self.hold:
                pcm, text = self.q[0]
                if self.pos == 0 and text:
                    self.played_text.append(text)
                take = min(n - i, len(pcm) - self.pos)
                out[i:i + take] = pcm[self.pos:self.pos + take]
                i += take
                self.pos += take
                if self.pos >= len(pcm):
                    self.q.popleft()
                    self.pos = 0
            if not self.q and not self.hold and not self.complete:
                self.hold = True          # ran dry: refill once instead of stuttering chunk by chunk
                self.gaps += 1
        if i:
            self.last_out = time.monotonic()
            out *= self.gain
        if self.aec:
            self.aec.feed_far(resample(out, self.sr, MIC_SR))   # tell the echo canceller what we play
        self.tail = np.concatenate([self.tail, out])[-4096:]
        rms = float(np.sqrt(np.mean(out ** 2)))
        self.level = 0.8 * self.level + 0.2 * rms
        self.out_hist.append((time.monotonic(), rms))
        return out

    def recent_level(self, window=0.8):
        """Loudest output in the last `window` s (covers speaker/HDMI delay)."""
        now = time.monotonic()
        return max((r for t, r in list(self.out_hist) if now - t <= window), default=0.0)

    def _cb(self, outdata, frames, t, status):
        # tiny inaudible noise (-74 dB): HDMI/NVIDIA audio goes to sleep on pure digital silence
        # and then swallows the start of speech
        x = self.pull(frames) + (np.random.random(frames).astype(np.float32) - 0.5) * 4e-4
        outdata[:] = 0
        outdata[:, :min(2, self.ch)] = x[:, None]      # front left + right only
