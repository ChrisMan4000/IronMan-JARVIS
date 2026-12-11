"""Start: .venv\\Scripts\\python.exe -m jarvis_voice.main   (see start.ps1)"""
import argparse
import asyncio
import faulthandler
from concurrent.futures import ThreadPoolExecutor
import sys
import threading

from . import config


def list_devices():
    import sounddevice as sd
    print(sd.query_devices())


async def amain(args):
    cfg = config.load(args.config)
    if args.sapi:
        cfg["tts"]["engine"] = "sapi"
    from .audio import Mic, Player
    from .engine import Engine, State
    from .llm import LMStudio
    from .tts import make

    llm = LMStudio(cfg["llm"])
    print("LM Studio model:", await llm.resolve_model())
    print("Loading TTS (first time downloads ~4 GB)...")
    pool = ThreadPoolExecutor(1, thread_name_prefix="tts")      # TTS lives in this one thread
    tts = await asyncio.get_running_loop().run_in_executor(pool, make, cfg["tts"] | {"voices": cfg["voices"]})
    print("Voice:", tts.voice)
    aec = None
    a = cfg.get("aec", {})
    if not args.type and a.get("enabled", True):
        try:
            from .aec import Aec
            aec = Aec(a.get("delay_ms", 150), a.get("noise_suppression", True))
            print("Echo cancellation: ON (WebRTC)")
        except Exception as e:
            print(f"Echo cancellation OFF ({e}). Install: uv pip install --python .venv\\Scripts\\python.exe livekit")
    player = Player(cfg["audio"]["output_device"], aec=aec)
    stt = vad = mic = None
    if not args.type:
        from .stt import Whisper
        from .vad import Silero
        print("Loading Whisper + VAD...")
        stt, vad = Whisper(cfg["stt"]), Silero()
        mic = Mic(cfg["audio"]["input_device"], aec=aec)
    eng = Engine(cfg, mic, player, vad, stt, llm, tts, tts_pool=pool)
    loop = asyncio.get_running_loop()

    if args.type:
        print("\nTYPE MODE: type and press Enter. Typing while JARVIS talks = interrupt. Ctrl+C = quit.\n")
        q = asyncio.Queue()
        threading.Thread(target=lambda: [loop.call_soon_threadsafe(q.put_nowait, l) for l in sys.stdin],
                         daemon=True).start()
        eng.state = State.LISTENING
        while True:
            line = (await q.get()).strip()
            if not line:
                continue
            if eng.responding():
                await eng.interrupt()
            eng.start_turn(text=line)
    else:
        mic.start(loop)
        print("\nREADY. Just talk. Talk over JARVIS to interrupt. Ctrl+C = quit.")
        print("Voice commands: 'switch to your standard voice', 'use my voice', 'switch to the British voice'.\n")
        await eng.run()


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--config")
    ap.add_argument("--list-devices", action="store_true")
    ap.add_argument("--type", action="store_true", help="keyboard instead of microphone")
    ap.add_argument("--sapi", action="store_true", help="Windows voice instead of Qwen3-TTS")
    args = ap.parse_args()
    if args.list_devices:
        return list_devices()
    faulthandler.enable()          # a hard crash prints where it happened
    if sys.platform == "win32":   # Proactor loop prints harmless WinError 10054 noise
        asyncio.set_event_loop_policy(asyncio.WindowsSelectorEventLoopPolicy())
    try:
        from transformers.utils import logging as tlog
        tlog.set_verbosity_error()          # hides "Setting pad_token_id" spam
    except Exception:
        pass
    try:
        asyncio.run(amain(args))
    except KeyboardInterrupt:
        print("bye")


if __name__ == "__main__":
    main()
