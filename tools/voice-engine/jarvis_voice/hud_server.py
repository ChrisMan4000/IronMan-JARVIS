"""Voice engine as a local service for the J.A.R.V.I.S. HUD (ws://127.0.0.1:8767/ws).
The HUD keeps its brain (shortcuts, tools, chat log, LLM). This service does ears and
mouth:
mic -> echo cancel -> VAD -> Whisper -> "heard" to the HUD
HUD "say" -> Qwen3-TTS -> speaker
Barge-in, echo check and stop words run here.

HUD -> engine:
  {"type":"on"} {"type":"off"} {"type":"stop"}
  {"type":"say","id":1,"text":"..","lang":"de","mood_style":".."}
  {"type":"settings", ...see VoiceService.apply_settings}
engine -> HUD:
  {"type":"hello","status","voices":[..],"voice","styles":[..],"settings":{..}}
  {"type":"state","state":"listening|speaking|thinking|idle"}
  {"type":"heard","text","lang","mood":{"mood","score"} if heard} {"type":"stopword"}
  {"type":"said","id","interrupted"} {"type":"barge"} {"type":"hearing","on"}
  {"type":"voice","voice","ok","msg"}   ok = false: any trouble the user should see
  {"type":"voices","voices":[..]}
  {"type":"mood_status","status":"off|loading|ready|error","msg"}
  {"type":"lvl","mic","out"}
  {"type":"spec","src":"mic|out","db":[256 numbers]}   PC page only: loudness per
      frequency band, 70 Hz to 9 kHz
Phone page (through tools/gateway.py): /phone, same messages plus sound: 16 kHz 16-bit
from its microphone, 24 kHz 16-bit to its speaker, {"type":"flush"} {"type":"pause"}
{"type":"play"}. Every phone gets its own HudEngine; voice and Whisper are shared.
Start: start-hud.ps1"""

from __future__ import annotations

import asyncio
import json
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from typing import Any

import uvicorn
from fastapi import Depends, FastAPI, Request, WebSocket, WebSocketDisconnect
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse, Response
from starlette.middleware.trustedhost import TrustedHostMiddleware
from starlette.requests import HTTPConnection

from . import config
from .engine import Ears
from .hud_engine import HudEngine, voice_message
from .interfaces import Message
from .logs import log
from .mood import MB, decode
from .phone import PhoneMic, PhonePlayer
from .vad import Silero
from .voice_library import ClipError
from .voice_service import VoiceService
from .wav import wav_bytes

HOST, PORT = "127.0.0.1", 8767
# only the HUD page may connect (same list as tools/helper_http.py)
HUD_ORIGINS = ("http://localhost:5173", "http://127.0.0.1:5173")
MAX_UPLOAD = 40_000_000
MAX_MOOD_CLIP = 8_000_000
MAX_TEXT = 1200  # characters of one /wav answer
REFUSED = "refused: not from the HUD"
NOT_READY = {"ok": False, "msg": "engine not ready yet"}
WS_REFUSED, WS_TRY_LATER = 1008, 1013


def from_hud(conn: HTTPConnection) -> bool:
    """Any other website could post, listen in or speak here too."""
    return conn.headers.get("origin") in HUD_ORIGINS


class NotFromHud(Exception):
    """A request of another website."""


def require_hud(request: Request) -> None:
    """Every POST route depends on this. (tools/gateway.py sets the origin after the
    login, so the phone passes too.)"""
    if not from_hud(request):
        raise NotFromHud


async def refuse(_request: Request, _error: Exception) -> JSONResponse:
    return JSONResponse({"ok": False, "msg": REFUSED}, status_code=403)


async def read_body(request: Request, limit: int) -> bytes | None:
    """None when it is too big; stops early instead of loading a huge file first."""
    body = bytearray()
    async for part in request.stream():
        body += part
        if len(body) > limit:
            return None
    return bytes(body)


def as_message(raw: str | bytes) -> Message:
    """The JSON object a client sent. Raises ValueError for anything else."""
    msg = json.loads(raw)
    if not isinstance(msg, dict):
        raise ValueError("not a JSON object")
    return msg


def read_command(raw: str) -> Message | None:
    """One message of a page; None (and a log line) when it is no JSON object, so that
    a broken message does not end the connection."""
    try:
        return as_message(raw)
    except ValueError as ex:
        log("message skipped:", repr(ex))
        return None


def torch_mb() -> int:
    """Voice + mood live in torch; Whisper has its own memory."""
    import torch

    if not torch.cuda.is_available():
        return 0
    return round(torch.cuda.memory_reserved() / MB)


def create_app(service: VoiceService) -> FastAPI:
    @asynccontextmanager
    async def lifespan(_app: FastAPI) -> AsyncIterator[None]:
        service.start()
        yield

    app = FastAPI(lifespan=lifespan)
    app.add_exception_handler(NotFromHud, refuse)
    hud_only = [Depends(require_hud)]
    app.add_middleware(
        CORSMiddleware,
        allow_origins=list(HUD_ORIGINS),
        allow_methods=["*"],
        allow_headers=["*"],
    )
    # a website can point its own host name at 127.0.0.1 (DNS rebinding)
    app.add_middleware(TrustedHostMiddleware, allowed_hosts=["127.0.0.1", "localhost"])

    @app.post("/upload", dependencies=hud_only)
    async def upload(request: Request, name: str = "voice") -> Any:
        """HUD 'UPLOAD AUDIO': raw audio body -> new clone voice."""
        if not service.engine:
            return NOT_READY
        body = await read_body(request, MAX_UPLOAD)
        if body is None:
            return {"ok": False, "msg": "file too big (max 40 MB)"}
        try:
            return await service.add_clip(body, name)
        except ClipError as ex:
            return {"ok": False, "msg": str(ex)}

    @app.post("/voice", dependencies=hud_only)
    async def voice(action: str = "", id: str = "", label: str = "") -> Any:
        """HUD voice manager (X next to VOICE): rename or delete a clip voice."""
        if not service.engine:
            return NOT_READY
        return service.edit_voice(service.engine, action, id, label)

    @app.post("/mood", dependencies=hud_only)
    async def mood(request: Request) -> Any:
        """Chatterbox voice: the browser recorded the clip (webm), only the mood is
        wanted."""
        body = await read_body(request, MAX_MOOD_CLIP)
        if body is None:
            return JSONResponse({"msg": "clip too big"}, status_code=413)
        try:
            sound = await asyncio.to_thread(decode, body)
            reading = await asyncio.to_thread(service.mood.read, sound)
        except Exception as ex:
            log("mood error:", repr(ex))
            return JSONResponse({"msg": "cannot read this clip"}, status_code=422)
        return reading or {"mood": None}

    @app.post("/wav", dependencies=hud_only)
    async def wav(request: Request) -> Response:
        """{"text","lang"} -> the answer as a WAV file in the chosen voice (phone
        shortcut, through tools/gateway.py)."""
        engine = service.engine
        if not engine:
            return JSONResponse({"msg": NOT_READY["msg"]}, status_code=503)
        try:
            body = as_message(await request.body())
        except ValueError:
            return JSONResponse({"msg": "no JSON object"}, status_code=400)
        text = str(body.get("text") or "").strip()[:MAX_TEXT]
        lang = "de" if body.get("lang") == "de" else "en"
        if not text:
            return JSONResponse({"msg": "no text"}, status_code=400)
        loop = asyncio.get_running_loop()
        try:
            data = await loop.run_in_executor(
                engine.tts_pool, wav_bytes, engine.tts, text, lang
            )
        except Exception as ex:
            log("wav error:", repr(ex))
            return JSONResponse({"msg": "the voice failed"}, status_code=500)
        return Response(data, media_type="audio/wav")

    @app.get("/status")
    async def status() -> Message:
        return {
            "status": service.status,
            "voice": service.voice(),
            "mood": service.mood.status,
            "mood_mb": service.mood.mb,
            "torch_mb": torch_mb() if service.engine else 0,
        }

    @app.websocket("/phone")
    async def phone(ws: WebSocket) -> None:
        if not from_hud(ws):
            await ws.close(WS_REFUSED)
        elif not service.engine:
            await ws.close(WS_TRY_LATER)
        else:
            await serve_phone(service, service.engine, ws)

    @app.websocket("/ws")
    async def pc_page(ws: WebSocket) -> None:
        if not from_hud(ws):
            await ws.close(WS_REFUSED)
        else:
            await serve_pc(service, ws)

    return app


async def serve_pc(service: VoiceService, ws: WebSocket) -> None:
    await ws.accept()
    service.clients.add(ws)
    try:
        await ws.send_text(json.dumps(service.hello()))
        await ws.send_text(json.dumps(service.mood_status()))
        if service.problem:
            trouble = voice_message(service.voice(), False, service.problem)
            await ws.send_text(json.dumps(trouble))
        while True:
            msg = read_command(await ws.receive_text())
            if msg is None:
                continue
            if service.engine:
                await service.command(service.engine, msg)
            elif msg.get("type") == "say":  # nobody can speak: do not let the page wait
                said = {"type": "said", "id": msg.get("id"), "interrupted": False}
                await ws.send_text(json.dumps(said))
    except WebSocketDisconnect:
        log("HUD page gone")
    except Exception as ex:
        log("HUD page error:", repr(ex))
    finally:
        service.clients.discard(ws)


async def serve_phone(service: VoiceService, pc: HudEngine, ws: WebSocket) -> None:
    """One phone: its own engine, with the PC's voice and Whisper."""
    outbox: asyncio.Queue[Message | bytes] = asyncio.Queue()

    def emit(msg: Message | bytes) -> None:
        # the page measures its own levels
        if isinstance(msg, bytes) or msg.get("type") != "lvl":
            outbox.put_nowait(msg)

    async def sender() -> None:
        while True:
            msg = await outbox.get()
            if isinstance(msg, bytes):
                await ws.send_bytes(msg)
            else:
                await ws.send_text(json.dumps(msg))

    async def logged(work: Any, what: str) -> None:
        try:
            await work
        except Exception as ex:
            log(f"phone {what} error:", repr(ex))

    mic, player = PhoneMic(), PhonePlayer(emit)
    ears = Ears(mic, await asyncio.to_thread(Silero), pc.ears.stt)
    engine = HudEngine(
        service.cfg, player, pc.tts, ears, emit, pc.tts_pool, service.mood
    )
    await ws.accept()
    log("phone connected")
    emit(service.hello())
    emit(service.mood_status())
    service.phones.add(emit)
    tasks = [
        asyncio.create_task(logged(sender(), "sender")),
        asyncio.create_task(logged(player.pump(), "speaker")),
        asyncio.create_task(logged(engine.run(), "microphone")),
    ]
    try:
        while (msg := await ws.receive())["type"] != "websocket.disconnect":
            if msg.get("bytes"):
                mic.feed(msg["bytes"])
            elif msg.get("text") and (command := read_command(msg["text"])):
                await service.command(engine, command)
    except Exception as ex:
        log("phone error:", repr(ex))
    finally:
        service.phones.discard(emit)
        for task in tasks:
            task.cancel()
        await engine.interrupt()  # nobody listens any more: stop the GPU work
        log("phone gone")


def main() -> None:
    app = create_app(VoiceService(config.load()))
    uvicorn.run(app, host=HOST, port=PORT, log_level="warning")


if __name__ == "__main__":
    main()
