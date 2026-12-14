"""Voice engine as a local service for the J.A.R.V.I.S. HUD (ws://127.0.0.1:8767/ws).
The HUD keeps its brain (shortcuts, tools, chat log, LLM). This service does ears + mouth:
mic -> echo cancel -> VAD -> Whisper -> "heard" to the HUD;  HUD "say" -> Qwen3-TTS -> speaker.
Barge-in, echo check and stop words run here.

HUD -> engine: {"type":"on"} {"type":"off"} {"type":"say","id":1,"text":"..","lang":"de"} {"type":"stop"}
               {"type":"settings", ...see apply_settings}
engine -> HUD: {"type":"state","state":"listening|speaking|thinking|idle"} {"type":"heard","text","lang"}
               {"type":"said","id","interrupted"} {"type":"barge"} {"type":"stopword"} {"type":"lvl","mic","out"}
               {"type":"voice","voice","ok","msg"} {"type":"hello","voices":[..],"settings":{..}}
Phone page (through tools/gateway.py, plays the sound itself): GET /voices, POST /settings, POST /tts -> 24 kHz 16-bit mono PCM
Start: start-hud.ps1"""
import asyncio
import json
import re
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import numpy as np

from . import config
from .chunker import Chunker
from .engine import Engine, State

HUD_ORIGINS = ("http://localhost:5173", "http://127.0.0.1:5173")   # only the HUD page may upload (same list as tools/helper_http.py)
MAX_UPLOAD = 40_000_000
HOME_VOICES = Path.home() / ".openjarvis" / "voices"
REFS = config.ROOT / "voices" / "_refs.json"
SPEAKERS = {   # Qwen3-TTS CustomVoice built-in speakers
    "Ryan": "Dynamic male, strong rhythm (English)", "Aiden": "Sunny American male (English)",
    "Vivian": "Bright young female (Chinese)", "Serena": "Warm gentle female (Chinese)",
    "Uncle_Fu": "Low mellow older male (Chinese)", "Dylan": "Clear young male (Beijing)",
    "Eric": "Husky lively male (Sichuan)", "Ono_Anna": "Playful female (Japanese)", "Sohee": "Warm emotional female (Korean)"}
STYLES = {
    "neutral": "", "dramatic": "Speak in a very dramatic, theatrical, intense way with big emotion.",
    "calm": "Speak slowly, calm and soothing.", "excited": "Speak excited, energetic and enthusiastic.",
    "whisper": "Whisper softly and intimately.", "angry": "Speak angry and sharp.",
    "sad": "Speak sad and quiet.", "butler": "Speak like a dry, polished, ironic British butler.",
    "fast": "Speak fast and brisk.", "slow": "Speak slowly and clearly."}


def all_voices(cfg):
    vs = {}
    for name, v in cfg["voices"].items():
        if v["kind"] == "clone" and not (config.ROOT / v["ref_audio"]).exists():
            continue
        vs[name] = dict(v, label=name.upper(), desc={"design": "Designed voice", "custom": "Character", "clone": "Your clone"}[v["kind"]])
    for sp, d in SPEAKERS.items():
        if not any(v.get("speaker") == sp for v in vs.values()):
            vs["qwen_" + sp.lower()] = {"kind": "custom", "speaker": sp, "instruct": "", "label": sp.upper().replace("_", " "), "desc": d}
    refs = json.loads(REFS.read_text("utf-8")) if REFS.exists() else {}
    for w in sorted(HOME_VOICES.glob("*.wav")) if HOME_VOICES.exists() else []:
        meta = {}
        j = w.with_suffix(".json")
        if j.exists():
            try:
                meta = json.loads(j.read_text("utf-8"))
            except ValueError:
                pass
        vs["clip_" + w.stem] = {"kind": "clone", "ref_audio": str(w), "ref_text": refs.get(w.name, ""),
                                "label": (meta.get("label") or w.stem).upper()[:22], "desc": "Clone of your clip " + w.name}
    for v in vs.values():
        v.setdefault("aliases", [])
    return vs


class HudEngine(Engine):
    def __init__(self, cfg, mic, player, vad, stt, tts, pool, send):
        super().__init__(cfg, mic, player, vad, stt, None, tts, log=print, tts_pool=pool)
        self.send = send
        self.listening = False
        self.say_id = None
        self._lvl_t = 0.0

    @Engine.state.setter
    def state(self, s):
        if s != self._state:
            self._state = s
            hud = {State.LISTENING: "listening", State.SPEAKING: "speaking", State.PROCESSING: "thinking",
                   State.GENERATING: "thinking", State.INTERRUPTED: "listening", State.IDLE: "idle"}[s]
            self.send({"type": "state", "state": hud if (self.listening or hud == "speaking") else "idle"})

    def responding(self):
        return super().responding() and self.say_id is not None or self.player.busy()

    async def on_frame(self, frame):
        now = time.monotonic()
        if now - self._lvl_t > 0.06:
            self._lvl_t = now
            self.send({"type": "lvl", "mic": round(float(np.sqrt(np.mean(frame ** 2))), 4), "out": round(self.player.level, 4)})
        if not self.listening and not self.responding():
            self.in_speech, self.buf = False, []
            return
        await super().on_frame(frame)

    async def interrupt(self):
        await super().interrupt()
        self.send({"type": "barge"})

    async def _turn(self, gen, audio, text, lang=None):
        if audio is not None:
            self.state = State.PROCESSING
            text, lang = await asyncio.to_thread(self.stt.transcribe, audio)
        text = (text or "").strip()
        if gen != self.gen:
            return
        self.state = State.LISTENING
        if len(re.sub(r"\W", "", text)) < 2:
            return
        low = re.sub(r"^(jarvis|ok|okay)\s+", "", re.sub(r"[^\w\s]", "", text.lower()).strip())
        print("YOU:", text)
        if low in self.stop_words:
            self.send({"type": "stopword", "text": text})
            return
        self.send({"type": "heard", "text": text, "lang": lang or "en"})

    def say(self, sid, text, lang):
        self.gen += 1
        self.player.stop(self.gen)
        self.task = asyncio.create_task(self._say(self.gen, sid, text, lang or "en"))

    async def _say(self, gen, sid, text, lang):
        self.say_id = sid
        ch = Chunker()
        pieces = ch.feed(text + " ") + ch.flush()
        self.cur_answer = pieces
        self.player.played_text = []
        interrupted = True
        try:
            q = asyncio.Queue()
            for p in pieces + [None]:
                q.put_nowait(p)
            await self._speak_queue(gen, q, lang, {"t0": time.perf_counter()})
            interrupted = gen != self.gen
        except asyncio.CancelledError:
            raise
        except Exception as ex:
            print("say error:", repr(ex))
        finally:
            self.say_id = None
            self.send({"type": "said", "id": sid, "interrupted": interrupted})
            if gen == self.gen:
                self.state = State.LISTENING


def main():
    import uvicorn
    from fastapi import FastAPI, Request, WebSocket, WebSocketDisconnect
    from fastapi.middleware.cors import CORSMiddleware
    from fastapi.responses import JSONResponse, StreamingResponse

    from contextlib import asynccontextmanager

    cfg = config.load()

    @asynccontextmanager
    async def lifespan(_app):
        loop_ref["loop"] = asyncio.get_running_loop()
        asyncio.create_task(boot())
        yield

    app = FastAPI(lifespan=lifespan)
    app.add_middleware(CORSMiddleware, allow_origins=["*"], allow_methods=["*"], allow_headers=["*"])
    clients = set()
    st = {"engine": None, "status": "loading", "settings": {}, "voice_loading": 0, "voice_error": ""}
    loop_ref = {}

    def send(msg):
        data = json.dumps(msg)
        for ws in list(clients):
            asyncio.run_coroutine_threadsafe(ws.send_text(data), loop_ref["loop"]) if loop_ref.get("loop") else None

    def voice_list(eng):
        return [{"id": k, "label": v["label"], "desc": v["desc"], "kind": v["kind"]} for k, v in eng.tts.voices.items()]

    async def apply_settings(eng, s):
        st["settings"].update(s)
        t, v = eng.tts, eng
        if "volume" in s:
            eng.player.gain = max(0.0, min(1.5, float(s["volume"]) / 100))
        if "temperature" in s:
            t.temperature = float(s["temperature"])
        if "chunk" in s:
            t.chunk = int(s["chunk"])
        if "echo" in s:
            v.echo_ratio = float(s["echo"])
        if "barge_ms" in s:
            v.barge_ms = int(s["barge_ms"])
        if "stop_words" in s:
            v.stop_words = [w.strip().lower() for w in str(s["stop_words"]).split(",") if w.strip()]
        style_changed = False
        if "style" in s or "style_text" in s:
            key = st["settings"].get("style", "neutral")
            new = st["settings"].get("style_text", "") if key == "custom" else STYLES.get(key, "")
            style_changed = new != t.style
            t.style = new
        want = s.get("voice") or (t.voice if style_changed else None)
        if want and want in t.voices and (want != t.voice or style_changed):
            vv = t.voices[want]
            if vv["kind"] == "clone" and not vv.get("ref_text"):      # learn what the clip says (better clone)
                import soundfile as sf
                d, sr = sf.read(vv["ref_audio"], dtype="float32")
                d = d if d.ndim == 1 else d[:, 0]
                from .audio import resample
                txt, _ = await asyncio.to_thread(eng.stt.transcribe, resample(d[: sr * 15], sr, 16000))
                vv["ref_text"] = txt
                refs = json.loads(REFS.read_text("utf-8")) if REFS.exists() else {}
                refs[Path(vv["ref_audio"]).name] = txt
                REFS.write_text(json.dumps(refs, indent=1), "utf-8")
            send({"type": "voice", "voice": want, "ok": None, "msg": "loading voice..."})
            st["voice_loading"] += 1
            st["voice_error"] = ""
            try:
                await asyncio.get_running_loop().run_in_executor(eng.tts_pool, t.set_voice, want)
                send({"type": "voice", "voice": t.voice, "ok": True, "msg": "ready"})
            except Exception as e:
                st["voice_error"] = str(e)[:200]
                send({"type": "voice", "voice": t.voice, "ok": False, "msg": str(e)[:200]})
            finally:
                st["voice_loading"] -= 1

    async def boot():
        from .audio import Mic, Player
        from .stt import Whisper
        from .tts import make
        from .vad import Silero
        loop = asyncio.get_running_loop()
        pool = ThreadPoolExecutor(1, thread_name_prefix="tts")
        a = cfg.get("aec", {})
        aec = None
        if a.get("enabled", True):
            try:
                from .aec import Aec
                aec = Aec(a.get("delay_ms", 150), a.get("noise_suppression", True))
            except Exception as e:
                print("AEC off:", e)
        tcfg = cfg["tts"] | {"voices": all_voices(cfg)}
        tts = await loop.run_in_executor(pool, make, tcfg)
        stt, vad = Whisper(cfg["stt"]), Silero()
        player = Player(cfg["audio"]["output_device"], aec=aec)
        mic = Mic(cfg["audio"]["input_device"], aec=aec)
        eng = HudEngine(cfg, mic, player, vad, stt, tts, pool, send)
        st["engine"], st["status"] = eng, "ready"
        mic.start(loop)
        send({"type": "hello", "voices": voice_list(eng), "voice": tts.voice, "styles": list(STYLES) + ["custom"], "settings": st["settings"]})
        print("HUD voice engine READY on ws://127.0.0.1:8767/ws")
        await eng.run()

    @app.post("/upload")
    async def upload(request: Request, name: str = "voice"):
        """HUD 'UPLOAD AUDIO': raw audio body -> ~/.openjarvis/voices/<name>.wav (mono, max 20 s) -> new clone voice."""
        if request.headers.get("origin") not in HUD_ORIGINS:      # any other website could post here too
            return JSONResponse({"ok": False, "msg": "refused: not from the HUD"}, status_code=403)
        e = st["engine"]
        if not e:
            return {"ok": False, "msg": "engine not ready yet"}
        body = bytearray()
        async for part in request.stream():                        # stop early, do not load a huge file first
            body += part
            if len(body) > MAX_UPLOAD:
                return {"ok": False, "msg": "file too big (max 40 MB)"}
        import io
        import soundfile as sf
        try:
            d, sr = sf.read(io.BytesIO(bytes(body)), dtype="float32")
        except Exception:
            return {"ok": False, "msg": "cannot read this file - use .wav, .mp3, .flac or .ogg"}
        d = d if d.ndim == 1 else d.mean(axis=1)
        d = d[: sr * 20]
        if len(d) < sr * 3:
            return {"ok": False, "msg": "clip too short - need 3+ s (best 10-20 s)"}
        pk = float(np.abs(d).max())
        if pk > 0:
            d = d / pk * 0.9
        stem = re.sub(r"[^A-Za-z0-9_-]+", "_", Path(name).stem).strip("_")[:30] or "voice"
        HOME_VOICES.mkdir(parents=True, exist_ok=True)
        w, i = HOME_VOICES / (stem + ".wav"), 2
        while w.exists():
            w, i = HOME_VOICES / f"{stem}_{i}.wav", i + 1
        sf.write(str(w), d, sr)
        vid = "clip_" + w.stem
        e.tts.voices[vid] = {"kind": "clone", "ref_audio": str(w), "ref_text": "", "label": w.stem.upper()[:22],
                             "desc": "Clone of your clip " + w.name, "aliases": []}
        send({"type": "voices", "voices": voice_list(e)})
        return {"ok": True, "id": vid, "label": w.stem.upper()[:22], "file": w.name}

    def from_hud(request):      # any other website could post here too
        return request.headers.get("origin") in HUD_ORIGINS

    @app.get("/voices")
    async def voices_ep():
        e = st["engine"]
        return {"status": st["status"], "voices": voice_list(e) if e else [], "voice": e.tts.voice if e else None,
                "styles": list(STYLES) + ["custom"], "loading": st["voice_loading"] > 0, "error": st["voice_error"]}

    @app.post("/settings")
    async def settings_ep(request: Request):
        if not from_hud(request):
            return JSONResponse({"ok": False, "msg": "refused: not from the HUD"}, status_code=403)
        e, s = st["engine"], await request.json()
        if not e or not isinstance(s, dict):
            return JSONResponse({"ok": False, "msg": "engine not ready yet"}, status_code=503)
        asyncio.create_task(apply_settings(e, s))
        return {"ok": True}

    @app.post("/tts")
    async def tts_ep(request: Request):
        """Sound of the live voice for a page that plays it itself. Nothing comes out of this PC's speaker."""
        if not from_hud(request):
            return JSONResponse({"ok": False, "msg": "refused: not from the HUD"}, status_code=403)
        e, m = st["engine"], await request.json()
        text = str(m.get("text") or "").strip()[:2000]
        if not e or not text:
            return JSONResponse({"ok": False, "msg": "engine not ready yet" if not e else "no text"}, status_code=503 if not e else 400)
        lang = str(m.get("language_id") or "en")
        from .audio import OUT_SR, resample
        loop, q, stop = asyncio.get_running_loop(), asyncio.Queue(), threading.Event()

        def work():                                                # GPU thread, shared with the PC's own voice: one after the other
            try:
                if stop.is_set():
                    return
                for pcm, sr in e.tts.stream(text, lang) if hasattr(e.tts, "stream") else [e.tts.synth(text, lang)]:
                    if stop.is_set():
                        break
                    x = np.clip(resample(pcm, sr, OUT_SR), -1, 1) * 32767
                    loop.call_soon_threadsafe(q.put_nowait, x.astype("<i2").tobytes())
            except Exception as ex:
                print("phone voice error:", repr(ex), flush=True)
            finally:
                loop.call_soon_threadsafe(q.put_nowait, None)

        loop.run_in_executor(e.tts_pool, work)
        first = await q.get()
        if first is None:                                          # nothing made: the page falls back to the old voice
            return JSONResponse({"ok": False, "msg": "no sound"}, status_code=502)

        async def body():
            try:
                part = first
                while part is not None:
                    yield part
                    part = await q.get()
            finally:
                stop.set()                                         # page stopped or gone: stop the GPU work too
        return StreamingResponse(body(), media_type="application/octet-stream")

    @app.get("/status")
    async def status():
        e = st["engine"]
        return {"status": st["status"], "voice": e.tts.voice if e else None}

    @app.websocket("/ws")
    async def ws_ep(ws: WebSocket):
        await ws.accept()
        clients.add(ws)
        e = st["engine"]
        await ws.send_text(json.dumps({"type": "hello", "status": st["status"], "voices": voice_list(e) if e else [],
                                       "voice": e.tts.voice if e else None, "styles": list(STYLES) + ["custom"], "settings": st["settings"]}))
        try:
            while True:
                m = json.loads(await ws.receive_text())
                e = st["engine"]
                if not e:
                    continue
                k = m.get("type")
                if k == "on":
                    e.listening = True
                    e.state = State.LISTENING
                    e.send({"type": "state", "state": "listening"})
                elif k == "off":
                    e.listening = False
                    await e.interrupt() if e.responding() else None
                    e.send({"type": "state", "state": "idle"})
                elif k == "say":
                    e.say(m.get("id"), m.get("text", ""), m.get("lang"))
                elif k == "stop":
                    await e.interrupt()
                elif k == "settings":
                    asyncio.create_task(apply_settings(e, m.get("settings", {})))
        except WebSocketDisconnect:
            clients.discard(ws)
        except Exception:
            clients.discard(ws)

    uvicorn.run(app, host="127.0.0.1", port=8767, log_level="warning")


if __name__ == "__main__":
    main()
