"""Loads the parts both programs (HUD service, terminal) need."""

from __future__ import annotations

import asyncio
from collections.abc import Callable, Mapping
from concurrent.futures import ThreadPoolExecutor

from .aec import Aec
from .config import Config, VoiceSpec
from .interfaces import TextToSpeech
from .tts import make_tts


async def load_tts(
    cfg: Config, voices: Mapping[str, VoiceSpec]
) -> tuple[TextToSpeech, ThreadPoolExecutor]:
    """The voice and the one thread it lives in."""
    pool = ThreadPoolExecutor(1, thread_name_prefix="tts")
    loop = asyncio.get_running_loop()
    return await loop.run_in_executor(pool, make_tts, cfg["tts"], voices), pool


def load_aec(cfg: Config, log: Callable[..., None]) -> Aec | None:
    """Echo cancellation, or None: Jarvis also works without it."""
    aec = cfg.get("aec", {})
    if not aec.get("enabled", True):
        return None
    try:
        canceller = Aec(aec.get("delay_ms", 150), aec.get("noise_suppression", True))
    except Exception as ex:
        log(
            f"Echo cancellation OFF ({ex})."
            " Install: uv pip install --python .venv\\Scripts\\python.exe livekit"
        )
        return None
    log("Echo cancellation: ON (WebRTC)")
    return canceller
