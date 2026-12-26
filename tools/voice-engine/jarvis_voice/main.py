"""Start: .venv\\Scripts\\python.exe -m jarvis_voice.main   (see start.ps1)"""

from __future__ import annotations

import argparse
import asyncio
import faulthandler
import sys
import threading

from . import config
from .audio import Mic, Player
from .chat import ChatEngine
from .config import Config
from .engine import Ears, State
from .interfaces import Audio
from .llm import LMStudio
from .loading import load_aec, load_tts
from .stt import Whisper
from .vad import Silero


class Deaf:
    """Ears of the keyboard mode: nothing is loaded, nothing is heard."""

    def prob(self, frame: Audio) -> float:
        return 0.0

    def transcribe(self, audio: Audio) -> tuple[str, str]:
        return "", "en"


def list_devices() -> None:
    import sounddevice as sd

    print(sd.query_devices())


async def load_engine(cfg: Config, mic: Mic | None) -> ChatEngine:
    """mic = None: keyboard mode."""
    llm = LMStudio(cfg["llm"])
    print("LM Studio model:", await llm.resolve_model())
    print("Loading TTS (first time downloads ~4 GB)...")
    tts, pool = await load_tts(cfg, cfg["voices"])
    print("Voice:", tts.voice)
    if mic is None:
        player = Player(cfg["audio"]["output_device"])
        ears = Ears(Mic(), Deaf(), Deaf())
    else:
        mic.aec = load_aec(cfg, print)
        player = Player(cfg["audio"]["output_device"], aec=mic.aec)
        print("Loading Whisper + VAD...")
        ears = Ears(mic, Silero(), Whisper(cfg["stt"]))
    return ChatEngine(cfg, player, tts, ears, llm, tts_pool=pool)


def read_keyboard() -> asyncio.Queue[str]:
    lines: asyncio.Queue[str] = asyncio.Queue()
    loop = asyncio.get_running_loop()

    def read() -> None:
        for line in sys.stdin:
            loop.call_soon_threadsafe(lines.put_nowait, line)

    threading.Thread(target=read, daemon=True).start()
    return lines


async def answer_line(engine: ChatEngine, line: str) -> None:
    """One typed line; typing while Jarvis talks interrupts him."""
    text = line.strip()
    if not text:
        return
    if engine.responding():
        await engine.interrupt()
    engine.start_turn(text=text)


async def run(args: argparse.Namespace) -> None:
    cfg = config.load(args.config)
    if args.sapi:
        cfg["tts"]["engine"] = "sapi"
    if args.type:
        engine = await load_engine(cfg, None)
        print(
            "\nTYPE MODE: type and press Enter."
            " Typing while JARVIS talks = interrupt. Ctrl+C = quit.\n"
        )
        engine.state = State.LISTENING
        lines = read_keyboard()
        while True:
            await answer_line(engine, await lines.get())
    mic = Mic(cfg["audio"]["input_device"])
    engine = await load_engine(cfg, mic)
    mic.start(asyncio.get_running_loop())
    print("\nREADY. Just talk. Talk over JARVIS to interrupt. Ctrl+C = quit.")
    print(
        "Voice commands: 'switch to your standard voice', 'use my voice',"
        " 'switch to the British voice'.\n"
    )
    await engine.run()


def hide_token_warnings() -> None:
    """No "Setting pad_token_id" line for every sentence."""
    try:
        from transformers.utils import logging as transformers_logging
    except ImportError as ex:
        print("transformers not loaded:", ex)
        return
    transformers_logging.set_verbosity_error()


def parse_args(argv: list[str] | None = None) -> argparse.Namespace:
    ap = argparse.ArgumentParser()
    ap.add_argument("--config")
    ap.add_argument("--list-devices", action="store_true")
    ap.add_argument(
        "--type", action="store_true", help="keyboard instead of microphone"
    )
    ap.add_argument(
        "--sapi", action="store_true", help="Windows voice instead of Qwen3-TTS"
    )
    return ap.parse_args(argv)


def main() -> None:
    args = parse_args()
    if args.list_devices:
        list_devices()
        return
    faulthandler.enable()  # a hard crash prints where it happened
    if sys.platform == "win32":  # Proactor loop prints harmless WinError 10054 noise
        asyncio.set_event_loop_policy(asyncio.WindowsSelectorEventLoopPolicy())
    hide_token_warnings()
    try:
        asyncio.run(run(args))
    except KeyboardInterrupt:
        print("bye")


if __name__ == "__main__":
    main()
