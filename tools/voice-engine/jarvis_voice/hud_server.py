"""Voice engine as a local service for the J.A.R.V.I.S. HUD (ws://127.0.0.1:8767/ws).
The HUD keeps its brain (shortcuts, tools, chat log, LLM). This service does ears + mouth:
mic -> echo cancel -> VAD -> Whisper -> "heard" to the HUD;  HUD "say" -> Qwen3-TTS -> speaker.
Barge-in, echo check and stop words run here.

HUD -> engine: {"type":"on"} {"type":"off"} {"type":"say","id":1,"text":"..","lang":"de"} {"type":"stop"}
               {"type":"settings", ...see apply_settings}
engine -> HUD: {"type":"state","state":"listening|speaking|thinking|idle"} {"type":"heard","text","lang","mood":{"mood","score"} if heard}
               {"type":"mood_status","status":"off|loading|ready|error","msg"}
               {"type":"said","id","interrupted"} {"type":"barge"} {"type":"hearing","on"} {"type":"stopword"} {"type":"lvl","mic","out"}
               {"type":"spec","src":"mic|out","db":[256 numbers]}   (PC page only: loudness per frequency band, 70 Hz to 9 kHz)
               {"type":"voice","voice","ok","msg"} {"type":"hello","voices":[..],"settings":{..}}
Phone page (through tools/gateway.py): /phone, same messages plus sound: 16 kHz 16-bit from its microphone, 24 kHz 16-bit to its speaker,
               {"type":"flush"} {"type":"pause"} {"type":"play"}. Every phone gets its own HudEngine; voice and Whisper are shared.
Start: start-hud.ps1"""
import asyncio
import json
import re
import time
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import numpy as np

from . import config, wav
from .audio import MIC_SR
from .chunker import Chunker
from .engine import Engine, State
from .mood import Mood, decode

HUD_ORIGINS = ("http://localhost:5173", "http://127.0.0.1:5173")   # only the HUD page may upload (same list as tools/helper_http.py)
MAX_UPLOAD = 40_000_000
HOME_VOICES = Path.home() / ".openjarvis" / "voices"
REFS = config.ROOT / "voices" / "_refs.json"
SPEAKERS = {   # Qwen3-TTS CustomVoice built-in speakers
    "Ryan": "Dynamic male, strong rhythm (English)", "Aiden": "Character",
    "Vivian": "Bright young female (Chinese)", "Serena": "Warm gentle female (Chinese)",
    "Uncle_Fu": "Low mellow older male (Chinese)", "Dylan": "Clear young male (Beijing)",
    "Eric": "Husky lively male (Sichuan)", "Ono_Anna": "Playful female (Japanese)", "Sohee": "Warm emotional female (Korean)"}
STYLES = {
    # strong words on purpose: mild ones ("Speak slowly and clearly.") changed almost nothing (measured 2026-12-17)
    "neutral": "", "dramatic": "Speak in a very dramatic, theatrical, intense way with big emotion.",
    "calm": "Speak very calmly and slowly, soft and soothing.", "excited": "Speak very excited and energetic, fast and loud, full of enthusiasm.",
    "whisper": "Whisper very softly, almost silent.", "angry": "Speak very angry, loud and sharp.",
    "sad": "Speak very sad, slow and quiet, close to tears.", "butler": "Speak like a dry, polished, ironic British butler.",
    "fast": "Speak very fast, rushed and brisk.", "slow": "Speak very slowly, with long pauses between words."}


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


def edit_clip(voices, vid, action, label="", current=None, home=None):
    """HUD voice manager: rename or delete one of YOUR clip voices (~/.openjarvis/voices/<name>.wav).
    Built-in voices (config.toml, Qwen characters) are never changed. The name lives in <name>.json next to the clip."""
    home = Path(home or HOME_VOICES)
    v = voices.get(vid)
    if not v or v.get("kind") != "clone" or not vid.startswith("clip_"):
        return {"ok": False, "msg": "only your own clip voices can be changed"}
    w = Path(v["ref_audio"])
    if w.parent.resolve() != home.resolve() or w.suffix.lower() != ".wav":
        return {"ok": False, "msg": "only your own clip voices can be changed"}
    if action == "rename":
        name = re.sub(r"[^A-Za-z0-9 _.-]+", "", str(label or "")).strip()[:22]
        if not name:
            return {"ok": False, "msg": "type a name first (letters, numbers)"}
        j = w.with_suffix(".json")
        meta = {}
        if j.exists():
            try:
                meta = json.loads(j.read_text("utf-8"))
            except ValueError:
                meta = {}
        meta["label"] = name
        j.write_text(json.dumps(meta, indent=2) + "\n", "utf-8")
        v["label"] = name.upper()
        return {"ok": True, "msg": "RENAMED: " + v["label"]}
    if action == "delete":
        if vid == current:
            return {"ok": False, "msg": "pick another voice first, this one is in use"}
        for f in (w, w.with_suffix(".json")):
            if f.exists():
                f.unlink()
        voices.pop(vid, None)
        return {"ok": True, "msg": "DELETED"}
    return {"ok": False, "msg": "unknown action"}


def next_voice(st, now, asked, style_changed):
    """Voice to load, or None. st["voice"] = the one asked for last: it may still be loading while the next setting arrives.
    2026-12-21: AIDEN, then STYLE = NEUTRAL a moment later loaded the old voice again."""
    cur = st.get("voice") or now
    want = asked or cur
    return want if want != cur or style_changed else None


def log(*a):
    """With time, written at once (stdout goes to ~/.openjarvis/logs/qwen-voice-8767.out.log)."""
    print(time.strftime("%H:%M:%S"), *a, flush=True)


SPEC_N, SPEC_LO, SPEC_HI, SPEC_FFT = 256, 70.0, 9000.0, 4096      # same range as frontend/public/hud-terrain.js


def spectrum(x, sr):
    """dB per log-spaced frequency band, same scale as the browser's AnalyserNode (Blackman window, 0 dB = full scale)."""
    mag = np.abs(np.fft.rfft(x * np.blackman(len(x)), SPEC_FFT)) / len(x)
    pos = SPEC_LO * (SPEC_HI / SPEC_LO) ** (np.arange(SPEC_N + 1) / (SPEC_N - 1)) * SPEC_FFT / sr      # band edges in FFT bins
    top = len(mag) - 1
    out = np.interp(pos[:-1], np.arange(top + 1), mag, right=0.0)
    for i in np.flatnonzero(np.diff(pos) >= 1.2):
        if pos[i] <= top:
            out[i] = mag[int(pos[i]):min(top, int(pos[i + 1])) + 1].max()
    return [int(v) for v in np.round(20 * np.log10(out + 1e-7))]


class HudEngine(Engine):
    spec = False        # send the spectrum of the one voice that is active (switched on for the PC page)
    mic_tail = np.zeros(1536, np.float32)
    hearing = False     # Jarvis is paused because somebody talks over him

    def __init__(self, cfg, mic, player, vad, stt, tts, pool, send, mood=None):
        super().__init__(cfg, mic, player, vad, stt, None, tts, log=log, tts_pool=pool)
        self.send = send
        self.listening = False
        self.say_id = None
        self._lvl_t = 0.0
        self.mood = mood
        self._barge_audio = None      # what was said over Jarvis: Whisper has read it already, the mood reader has not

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
        if self.spec:
            self.mic_tail = np.concatenate([self.mic_tail, frame])[-1536:]
            if self.player.busy() and not self.player.paused:
                self.send({"type": "spec", "src": "out", "db": spectrum(self.player.tail, self.player.sr)})
            elif self.listening:
                self.send({"type": "spec", "src": "mic", "db": spectrum(self.mic_tail, MIC_SR)})
        if not self.listening and not self.responding():
            self.in_speech, self.buf = False, []
            return
        await super().on_frame(frame)
        self._tell_hearing()

    def _tell_hearing(self):
        """Pause = the HUD shows the microphone at once, not only after Whisper has checked the words."""
        p = bool(self.player.paused)
        if p != self.hearing:
            self.hearing = p
            if p or self.player.busy():      # not busy = really interrupted: the HUD stays on listening
                self.send({"type": "hearing", "on": p})

    async def interrupt(self):
        await super().interrupt()
        self.send({"type": "barge"})

    async def _check_barge(self, audio):
        self._barge_audio = audio
        await super()._check_barge(audio)

    async def _read_mood(self, audio):
        """Never in the way of the question: no mood on any problem."""
        if audio is None or self.mood is None or self.mood.model is None:
            return None
        try:
            return await asyncio.to_thread(self.mood.read, audio, (self.end_ms - 100) / 1000)
        except Exception as ex:
            self.log("mood error:", repr(ex))
            return None

    async def _turn(self, gen, audio, text, lang=None):
        mood = None
        barge, self._barge_audio = self._barge_audio, None
        if audio is not None:
            self.state = State.PROCESSING
            (text, lang), mood = await asyncio.gather(asyncio.to_thread(self.stt.transcribe, audio), self._read_mood(audio))
        else:
            mood = await self._read_mood(barge)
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
        self.send({"type": "heard", "text": text, "lang": lang or "en"} | ({"mood": mood} if mood else {}))

    def say(self, sid, text, lang, mood_style=""):
        self.gen += 1
        self.player.stop(self.gen)
        self.tts.mood_style = mood_style      # built-in characters only, see tts.py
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
    from fastapi.responses import JSONResponse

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
    st = {"engine": None, "status": "loading", "settings": {}}
    mood = Mood()
    phones = set()      # one send function per connected phone
    loop_ref = {}

    def send(msg):
        data = json.dumps(msg)
        for ws in list(clients):
            asyncio.run_coroutine_threadsafe(ws.send_text(data), loop_ref["loop"]) if loop_ref.get("loop") else None

    def notify(msg):      # news about the shared voice: PC page and phones
        send(msg)
        for emit in list(phones):
            emit(msg)

    def hello(e):
        return {"type": "hello", "status": st["status"], "voices": voice_list(e) if e else [],
                "voice": e.tts.voice if e else None, "styles": list(STYLES) + ["custom"], "settings": st["settings"]}

    def mood_status():
        return {"type": "mood_status", "status": mood.status, "msg": mood.msg}

    async def switch_mood(on):
        if on == mood.wanted and mood.status != "error":
            return
        mood.wanted = on
        if on:
            notify({"type": "mood_status", "status": "loading", "msg": ""})
            await asyncio.to_thread(mood.prepare)      # can be a long download: not in the voice thread
        eng = st["engine"]
        await asyncio.get_running_loop().run_in_executor(eng.tts_pool, mood.switch, mood.wanted)
        log("mood:", mood.status, mood.msg)
        notify(mood_status())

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
        if "mood" in s:
            asyncio.create_task(switch_mood(bool(s["mood"])))
        style_changed = False
        if "style" in s or "style_text" in s:
            key = st["settings"].get("style", "neutral")
            new = st["settings"].get("style_text", "") if key == "custom" else STYLES.get(key, "")
            style_changed = new != t.style
            t.style = new
        want = next_voice(st, t.voice, s.get("voice"), style_changed)
        if want and want in t.voices:
            st["voice"] = want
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
            notify({"type": "voice", "voice": want, "ok": None, "msg": "loading voice..."})
            try:
                await asyncio.get_running_loop().run_in_executor(eng.tts_pool, t.set_voice, want)
                notify({"type": "voice", "voice": t.voice, "ok": True, "msg": "ready"})
            except Exception as e:
                st["voice"] = t.voice
                notify({"type": "voice", "voice": t.voice, "ok": False, "msg": str(e)[:200]})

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
        eng = HudEngine(cfg, mic, player, vad, stt, tts, pool, send, mood)
        eng.spec = True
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
        notify({"type": "voices", "voices": voice_list(e)})
        return {"ok": True, "id": vid, "label": w.stem.upper()[:22], "file": w.name}

    @app.post("/voice")
    async def voice_edit(request: Request, action: str = "", id: str = "", label: str = ""):
        """HUD voice manager (X next to VOICE): rename or delete a clip voice."""
        if request.headers.get("origin") not in HUD_ORIGINS:
            return JSONResponse({"ok": False, "msg": "refused: not from the HUD"}, status_code=403)
        e = st["engine"]
        if not e:
            return {"ok": False, "msg": "engine not ready yet"}
        cur = st.get("voice") or e.tts.voice
        r = edit_clip(e.tts.voices, id, action, label, cur)
        if r["ok"]:
            notify({"type": "voices", "voices": voice_list(e)})
        return r

    @app.post("/mood")
    async def mood_of_clip(request: Request):
        """Chatterbox voice: the browser recorded the clip (webm), only the mood is wanted."""
        if request.headers.get("origin") not in HUD_ORIGINS:
            return JSONResponse({"msg": "refused: not from the HUD"}, status_code=403)
        body = bytearray()
        async for part in request.stream():
            body += part
            if len(body) > 8_000_000:
                return JSONResponse({"msg": "clip too big"}, status_code=413)

        def work():
            return mood.read(decode(bytes(body)))
        try:
            return await asyncio.to_thread(work) or {"mood": None}
        except Exception as ex:
            log("mood error:", repr(ex))
            return JSONResponse({"msg": "cannot read this clip"}, status_code=422)

    @app.get("/status")
    async def status():
        e = st["engine"]
        import torch      # voice + mood live in torch; Whisper has its own memory (the rest of this program)
        used = round(torch.cuda.memory_reserved() / 1048576) if e and torch.cuda.is_available() else 0
        return {"status": st["status"], "voice": e.tts.voice if e else None, "mood": mood.status, "mood_mb": mood.mb, "torch_mb": used}

    async def command(e, m):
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
            e.say(m.get("id"), m.get("text", ""), m.get("lang"), str(m.get("mood_style") or "")[:200])
        elif k == "stop":
            await e.interrupt()
        elif k == "settings":
            asyncio.create_task(apply_settings(e, m.get("settings", {})))

    @app.websocket("/phone")
    async def phone_ep(ws: WebSocket):
        e = st["engine"]
        if ws.headers.get("origin") not in HUD_ORIGINS or not e:      # another website, or still loading: the page tries again
            await ws.close(1008)
            return
        from .phone import PhoneMic, PhonePlayer
        from .vad import Silero
        out = asyncio.Queue()

        def emit(m):
            if not isinstance(m, dict) or m.get("type") != "lvl":      # the page measures its own levels
                out.put_nowait(m)

        async def sender():
            while True:
                m = await out.get()
                await (ws.send_bytes(m) if isinstance(m, bytes) else ws.send_text(json.dumps(m)))

        mic, player = PhoneMic(), PhonePlayer(emit)
        p = HudEngine(cfg, mic, player, await asyncio.to_thread(Silero), e.stt, e.tts, e.tts_pool, emit, mood)
        await ws.accept()
        log("phone connected")
        emit(hello(e))
        emit(mood_status())
        phones.add(emit)
        tasks = [asyncio.create_task(c) for c in (sender(), player.pump(), p.run())]
        try:
            while (m := await ws.receive())["type"] != "websocket.disconnect":
                if m.get("bytes"):
                    mic.feed(m["bytes"])
                elif m.get("text"):
                    await command(p, json.loads(m["text"]))
        except Exception as ex:
            log("phone error:", repr(ex))
        finally:
            phones.discard(emit)
            for t in tasks:
                t.cancel()
            await p.interrupt()      # nobody listens any more: stop the GPU work
            log("phone gone")

    @app.websocket("/ws")
    async def ws_ep(ws: WebSocket):
        if ws.headers.get("origin") not in HUD_ORIGINS:      # any other website could listen in or speak here too
            await ws.close(1008)
            return
        await ws.accept()
        clients.add(ws)
        e = st["engine"]
        await ws.send_text(json.dumps(hello(e)))
        await ws.send_text(json.dumps(mood_status()))
        try:
            while True:
                m = json.loads(await ws.receive_text())
                e = st["engine"]
                if e:
                    await command(e, m)
        except WebSocketDisconnect:
            clients.discard(ws)
        except Exception:
            clients.discard(ws)

    wav.add_route(app, st, HUD_ORIGINS)      # phone shortcut: an answer as a sound file

    uvicorn.run(app, host="127.0.0.1", port=8767, log_level="warning")


if __name__ == "__main__":
    main()
