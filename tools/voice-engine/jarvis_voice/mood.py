"""emotion2vec+ large: hears the mood in the sound of a voice (any language), next to Whisper on the same audio.
Optional. Loads when the HUD switches READ MY MOOD on, frees its GPU memory (about 0.9 GB) when it is switched off."""
import io
import logging
import threading

import numpy as np

MODEL = "emotion2vec/emotion2vec_plus_large"      # about 2 GB, downloaded once
LABELS = ("angry", "disgusted", "fearful", "happy", "neutral", "other", "sad", "surprised", "unknown")   # the model's own order
MIN_S = 0.8                                       # shorter clips are guesses


def decode(data):
    """Any audio file (webm from the browser, wav ...) -> 16 kHz mono float32, max 20 s. PyAV itself: faster-whisper's own
    decode_audio stops with an error on av 19 (2026-12-21)."""
    import av
    with av.open(io.BytesIO(data)) as c:
        rs = av.AudioResampler(format="s16", layout="mono", rate=16000)
        parts, n = [], 0
        for frame in c.decode(audio=0):
            for r in rs.resample(frame):
                parts.append(r.to_ndarray().reshape(-1))
                n += len(parts[-1])
            if n >= 16000 * 20:
                break
        parts += [r.to_ndarray().reshape(-1) for r in rs.resample(None)]
    return np.concatenate(parts).astype(np.float32) / 32768.0 if parts else np.zeros(0, np.float32)


class Mood:
    def __init__(self, device="cuda:0"):
        self.device = device
        self.model = None
        self.status, self.msg = "off", ""
        self.wanted = False
        self.mb = 0                                # its graphics memory, for the services list
        self.lock = threading.Lock()

    def switch(self, on):
        """Load or free the model. Blocking, and never while a voice loads: transformers then sets torch's default
        number type to bfloat16 for the whole program and this model came out half and half (2026-12-21, "same dtype" error).
        So: run it in the one thread that also loads the voices."""
        self.wanted = bool(on)
        with self.lock:
            if self.wanted and self.model is None:
                self.status, self.msg = "loading", ""
                try:
                    before = self._gpu_mb()
                    self.model = self._load()
                    self.mb = max(0, self._gpu_mb() - before)
                    self.status = "ready"
                except ImportError:
                    self.status, self.msg = "error", "funasr is not installed (run tools\\voice-engine\\install.ps1)"
                except Exception as e:
                    self.status, self.msg = "error", str(e)[:200]
            elif not self.wanted:
                if self.model is not None:
                    self.model = None
                    import gc
                    import torch
                    gc.collect()
                    torch.cuda.empty_cache()
                self.status, self.msg, self.mb = "off", "", 0

    @staticmethod
    def _gpu_mb():
        import torch
        return round(torch.cuda.memory_allocated() / 1048576) if torch.cuda.is_available() else 0

    def prepare(self):
        """The slow part without the GPU: imports, and the download the first time. Errors show up in switch()."""
        try:
            self._files()
        except Exception:
            pass

    def _files(self):
        import funasr  # noqa: F401
        from huggingface_hub import snapshot_download
        try:
            return snapshot_download(MODEL, local_files_only=True)
        except Exception:
            return snapshot_download(MODEL)

    def _load(self):
        path = self._files()
        from funasr import AutoModel
        root = logging.getLogger()
        level = root.level
        root.setLevel(logging.WARNING)             # funasr logs one line per weight
        try:
            model = AutoModel(model=path, device=self.device, disable_update=True, disable_pbar=True, log_level="ERROR")
            model.generate(np.zeros(32000, dtype=np.float32), granularity="utterance", extract_embedding=False, disable_pbar=True)   # warm-up
        finally:
            root.setLevel(level)
        return model

    def read(self, audio, tail_s=0.0):
        """16 kHz mono float32 -> {"mood", "score"} or None. tail_s = silence at the end, cut off first."""
        cut = int(max(0.0, tail_s) * 16000)
        audio = audio[: len(audio) - cut] if cut else audio
        if self.model is None or len(audio) < MIN_S * 16000:
            return None
        with self.lock:
            if self.model is None:
                return None
            r = self.model.generate(np.asarray(audio[-16000 * 20:], dtype=np.float32), granularity="utterance",
                                    extract_embedding=False, disable_pbar=True)[0]
        s = r["scores"]
        i = int(np.argmax(s))
        return {"mood": LABELS[i], "score": round(float(s[i]), 2)}
