"""POST /wav {"text","lang"} -> the answer as a WAV file in the chosen voice (phone shortcut, through tools/gateway.py)."""
import asyncio
import io
import wave

import numpy as np

from .chunker import Chunker
from .speakable import expand

MAX_TEXT = 1200


def wav_bytes(tts, text, lang):
    """Runs in the voice thread: sentence by sentence, like the HUD does."""
    ch = Chunker()
    tts.mood_style = ""
    parts, sr = [], 24000
    for piece in ch.feed(text + " ") + ch.flush():
        pcm, sr = tts.synth(expand(piece, lang), lang)
        parts.append(np.asarray(pcm, dtype=np.float32).reshape(-1))
    pcm = np.concatenate(parts) if parts else np.zeros(1, np.float32)
    out = io.BytesIO()
    with wave.open(out, "wb") as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(int(sr))
        w.writeframes((np.clip(pcm, -1, 1) * 32767).astype("<i2").tobytes())
    return out.getvalue()


def add_route(app, st, origins):
    from fastapi import Request
    from fastapi.responses import JSONResponse, Response

    @app.post("/wav")
    async def wav(request: Request):
        if request.headers.get("origin") not in origins:      # the gateway sets it after the login
            return JSONResponse({"msg": "refused: not from the HUD"}, status_code=403)
        e = st["engine"]
        if not e:
            return JSONResponse({"msg": "engine not ready yet"}, status_code=503)
        m = await request.json()
        text, lang = str(m.get("text") or "").strip()[:MAX_TEXT], "de" if m.get("lang") == "de" else "en"
        if not text:
            return JSONResponse({"msg": "no text"}, status_code=400)
        data = await asyncio.get_running_loop().run_in_executor(e.tts_pool, wav_bytes, e.tts, text, lang)
        return Response(data, media_type="audio/wav")
