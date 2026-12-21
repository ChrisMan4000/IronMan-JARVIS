"""Full-duplex loop with true barge-in.

States: IDLE -> LISTENING -> PROCESSING (STT) -> GENERATING (LLM+TTS) -> SPEAKING -> LISTENING
Any time while PROCESSING/GENERATING/SPEAKING: user speech -> INTERRUPTED:
  1. generation id += 1 (all audio/text of the old answer becomes stale)
  2. speaker queue emptied at once
  3. answer task cancelled (LLM HTTP stream closed, TTS loop stops)
  4. what was already said stays in history, marked as interrupted
"""
import asyncio
from concurrent.futures import ThreadPoolExecutor
import re
import time
from collections import deque
from enum import Enum

import numpy as np

from .chunker import Chunker, clean
from .speakable import expand


def _system_prompt(voice_rules):
    """One personality for HUD and voice: ~/.openjarvis/SOUL.md first, then the voice-only rules."""
    from pathlib import Path
    try:
        soul = (Path.home() / ".openjarvis" / "SOUL.md").read_text(encoding="utf-8")
        soul = "\n".join(l for l in soul.splitlines() if not l.startswith("# ")).strip()
    except OSError:
        soul = ""
    return (soul + "\n\n" + voice_rules).strip() if soul else voice_rules

FRAME_MS = 32


class State(Enum):
    IDLE = "IDLE"
    LISTENING = "LISTENING"
    PROCESSING = "PROCESSING"
    GENERATING = "GENERATING"
    SPEAKING = "SPEAKING"
    INTERRUPTED = "INTERRUPTED"


_DE = re.compile(r"\b(ich|du|und|nicht|ist|was|wie|der|die|das|bitte|danke|stimme)\b", re.I)
_CMD = re.compile(r"\b(switch|use|change|wechsel\w*|nimm|benutz\w*|verwende\w*)\b", re.I)


class Engine:
    def __init__(self, cfg, mic, player, vad, stt, llm, tts, log=print, tts_pool=None):
        # ONE thread for all TTS work: CUDA graphs must run in the thread that captured them
        self.tts_pool = tts_pool or ThreadPoolExecutor(1, thread_name_prefix="tts")
        self.cfg, self.mic, self.player, self.vad = cfg, mic, player, vad
        self.stt, self.llm, self.tts, self.log = stt, llm, tts, log
        v = cfg["vad"]
        self.thr, self.barge_thr = v["threshold"], v["barge_in_threshold"]
        self.barge_ms, self.end_ms = v["barge_in_min_ms"], v["end_silence_ms"]
        self.min_ms, self.echo_ratio = v["min_utterance_ms"], v.get("echo_ratio", 0)
        self.history = [{"role": "system", "content": _system_prompt(cfg["llm"]["system_prompt"])}]
        self.stop_words = [w.lower() for w in cfg.get("stop_words", ["thanks", "thank you", "danke", "stop", "stopp"])]
        self.gen = 0
        self.task = None
        self._state = State.IDLE
        self.pre = deque(maxlen=8)
        self.in_speech = False
        self.buf, self.speech_ms, self.silence_ms = [], 0, 0
        self.stats = []          # one dict per turn, for tests / latency report
        self.last_stop_ms = None
        self.echo_floor = 0.0    # kept for tests / logs
        self.ratios = deque(maxlen=600)   # mic/speaker loudness ratio while he talks = room echo
        self.barged = False
        self.check_task = None
        self.cur_answer = []
        self._dbg_t = 0.0

    # ---------- state ----------
    @property
    def state(self):
        return self._state

    @state.setter
    def state(self, s):
        if s != self._state:
            self._state = s
            self.log(f"[{s.value}]")

    def responding(self):
        return (self.task is not None and not self.task.done()) or self.player.busy()

    # ---------- mic loop ----------
    async def run(self):
        self.state = State.LISTENING
        async for frame in self.mic.frames():
            await self.on_frame(frame)

    async def on_frame(self, frame):
        p = self.vad.prob(frame)
        talking = self.responding()
        speech = p >= (self.barge_thr if talking else self.thr)
        if talking and self.echo_ratio:
            rms = float(np.sqrt(np.mean(frame ** 2)))
            ref = self.player.recent_level()
            if ref > 0.005:
                self.ratios.append(rms / ref)          # learn how much of his voice the mic hears
            if len(self.ratios) >= 40:
                echo = float(np.median(self.ratios)) * ref
            else:
                echo = float("inf")                    # not learned yet: no barge-in
            self.echo_floor = 0.0 if echo == float("inf") else echo
            if speech and rms < echo * self.echo_ratio:
                speech = False          # JARVIS hearing himself
            if p >= 0.5 and time.monotonic() - self._dbg_t > 0.5:
                self._dbg_t = time.monotonic()
                self.log(f"  (voice while speaking: vad {p:.2f} mic {rms:.3f} echo {echo:.3f} -> {'BARGE' if speech else 'ignored'})")
        if not self.in_speech:
            if speech:
                self.in_speech, self.buf = True, list(self.pre) + [frame]
                self.barged = False
                self.speech_ms, self.silence_ms = FRAME_MS, 0
            else:
                self.pre.append(frame)
            return
        self.buf.append(frame)
        if speech:
            self.speech_ms += FRAME_MS
            self.silence_ms = 0
        else:
            self.silence_ms += FRAME_MS
        if talking and not self.barged and self.speech_ms >= self.barge_ms:
            self.barged = True                 # pause at once, then check WHAT was said
            self.player.paused = True
            self.log("  (paused - was that you?)")
        too_long = self.barged and len(self.buf) * FRAME_MS > 3000
        if self.silence_ms >= self.end_ms or too_long:
            self.in_speech = False
            self.pre.clear()
            audio = np.concatenate(self.buf)
            if self.barged and self.responding():
                self.check_task = asyncio.create_task(self._check_barge(audio))
            elif self.speech_ms >= self.min_ms:
                self.start_turn(audio=audio)
            self.buf = []
            self.barged = False

    def _is_echo(self, text):
        said = re.findall(r"\w+", text.lower())
        ref = set(re.findall(r"\w+", " ".join(self.cur_answer).lower()))
        if not said:
            return True
        return sum(w in ref for w in said) / len(said) >= 0.6

    async def _check_barge(self, audio):
        t0 = time.perf_counter()
        text, lang = await asyncio.to_thread(self.stt.transcribe, audio)
        is_stop = re.sub(r"[^\w\s]", "", text.lower()).strip() in self.stop_words
        if not is_stop and self._is_echo(text):
            self.log(f"  echo ignored ({(time.perf_counter() - t0) * 1000:.0f} ms): {text}")
            self.player.paused = False
            return
        await self.interrupt()
        self.start_turn(text=text, lang=lang)

    # ---------- barge-in ----------
    async def interrupt(self):
        t0 = time.perf_counter()
        self.gen += 1
        self.player.stop(self.gen)
        if self.task and not self.task.done():
            self.task.cancel()
            try:
                await self.task
            except (asyncio.CancelledError, Exception):
                pass
        self.last_stop_ms = (time.perf_counter() - t0) * 1000
        self.state = State.INTERRUPTED
        self.log(f"  barge-in: playback stopped + answer cancelled in {self.last_stop_ms:.1f} ms")

    # ---------- one turn ----------
    def start_turn(self, audio=None, text=None, lang=None):
        self.gen += 1
        self.player.stop(self.gen)
        self.task = asyncio.create_task(self._turn(self.gen, audio, text, lang))
        return self.task

    async def _turn(self, gen, audio, text, lang=None):
        st = {"t0": time.perf_counter()}
        self.stats.append(st)
        if audio is not None:
            self.state = State.PROCESSING
            text, lang = await asyncio.to_thread(self.stt.transcribe, audio)
            st["stt_ms"] = (time.perf_counter() - st["t0"]) * 1000
        elif not lang:
            lang = "de" if _DE.search(text or "") else "en"
        text = (text or "").strip()
        if gen != self.gen:
            return
        if len(re.sub(r"\W", "", text)) < 2:
            self.state = State.LISTENING
            return
        self.log(f"YOU ({lang}): {text}")
        low = re.sub(r"[^\w\s]", "", text.lower()).strip()
        low = re.sub(r"^(jarvis|ok|okay)\s+", "", low)
        if low in self.stop_words:          # "thanks" = stop now, say nothing
            self.log("  stop word: quiet")
            self.state = State.LISTENING
            return
        if await self._voice_command(gen, text, lang):
            return
        self.history.append({"role": "user", "content": text})
        keep = self.cfg["llm"].get("max_history", 20)   # trim: system prompt + last N messages (saves tokens, stays under ctx 8192)
        if len(self.history) > keep + 1:
            del self.history[1:len(self.history) - keep]
            while len(self.history) > 2 and self.history[1]["role"] != "user":
                del self.history[1]   # history must start with a user message
        await self._respond(gen, lang, st)

    async def _voice_command(self, gen, text, lang):
        low = re.sub(r"\bj\.?a\.?r\.?v\.?i\.?s\.?\b[,!]?", "", text.lower())   # "JARVIS, ..." is the wake name
        if len(low.split()) > 12 or not (_CMD.search(low) or "stimme" in low or "voice" in low):
            return False
        pairs = sorted(((a.lower(), n) for n, v in self.tts.voices.items() for a in v.get("aliases", []) + [n]),
                       key=lambda x: -len(x[0]))
        for a, name in pairs:
            if True:
                if re.search(r"\b" + re.escape(a) + r"\b", low):
                    self.state = State.PROCESSING
                    try:
                        await asyncio.get_running_loop().run_in_executor(self.tts_pool, self.tts.set_voice, name)
                        say = "Stimme gewechselt." if lang == "de" else "Voice switched."
                    except Exception as e:
                        self.log(f"  voice '{name}' failed: {e}")
                        say = "Diese Stimme geht nicht." if lang == "de" else "That voice is not available."
                    self.log(f"  voice -> {self.tts.voice}")
                    await self._speak_pieces(gen, [say], lang, {"t0": time.perf_counter()})
                    return True
        return False

    async def _respond(self, gen, lang, st):
        self.state = State.GENERATING
        q = asyncio.Queue()
        full = []
        self.cur_answer = full

        async def produce():
            ch = Chunker()
            first = True
            try:
                async for tok in self.llm.stream(self.history):
                    if first:
                        st["llm_first_ms"] = (time.perf_counter() - st["t0"]) * 1000
                        first = False
                    full.append(tok)
                    for piece in ch.feed(tok):
                        await q.put(piece)
                for piece in ch.flush():
                    await q.put(piece)
            except Exception as e:
                self.log(f"  LLM error: {e}")
            finally:
                await q.put(None)

        prod = asyncio.create_task(produce())
        self.player.played_text = []
        try:
            await self._speak_queue(gen, q, lang, st)
            if gen == self.gen:
                answer = clean("".join(full))
                if not answer:
                    rc = getattr(self.llm, "reasoning_chars", 0)
                    self.log(f"  empty answer (model thought {rc} chars). Turn thinking OFF for the model in LM Studio, or raise max_tokens.")
                self.history.append({"role": "assistant", "content": answer})
                self.log(f"JARVIS: {answer}")
                self._report(st)
                self.state = State.LISTENING
        except asyncio.CancelledError:
            said = " ".join(self.player.played_text)
            self.history.append({"role": "assistant",
                                 "content": (said + " ... [interrupted by user]").strip()})
            raise
        finally:
            prod.cancel()

    async def _speak_pieces(self, gen, pieces, lang, st):
        self.cur_answer = list(pieces)
        q = asyncio.Queue()
        for p in pieces + [None]:
            q.put_nowait(p)
        await self._speak_queue(gen, q, lang, st)
        if gen == self.gen:
            self.state = State.LISTENING

    async def _speak_queue(self, gen, q, lang, st):
        while True:
            piece = await q.get()
            if piece is None:
                break
            if not await self._synth_play(gen, piece, lang, st):
                return                       # stale: interrupted
        self.player.finish(gen)
        while self.player.busy() and gen == self.gen:
            await asyncio.sleep(0.03)
        if gen == self.gen and self.player.gaps:
            self.log(f"  voice ran dry {self.player.gaps}x in this answer (GPU busy)")

    def _stamp(self, st, t):
        if "tts_first_ms" not in st:
            st["tts_first_ms"] = (time.perf_counter() - t) * 1000
            st["first_audio_ms"] = (time.perf_counter() - st["t0"]) * 1000

    async def _synth_play(self, gen, piece, lang, st):
        t = time.perf_counter()
        loop = asyncio.get_running_loop()
        if not hasattr(self.tts, "stream"):
            pcm, sr = await loop.run_in_executor(self.tts_pool, self.tts.synth, expand(piece, lang), lang)
            if gen != self.gen:
                return False                 # stale audio: never queued
            self._stamp(st, t)
            self.player.play(gen, pcm, sr, piece)
            self.state = State.SPEAKING
            return True
        q = asyncio.Queue()

        def work():                          # GPU thread: stops at the next chunk after an interrupt
            try:
                for pcm, sr in self.tts.stream(expand(piece, lang), lang):   # short forms, %, money said as words
                    if gen != self.gen:
                        break
                    loop.call_soon_threadsafe(q.put_nowait, (pcm, sr))
            except Exception as e:
                loop.call_soon_threadsafe(q.put_nowait, e)
            finally:
                loop.call_soon_threadsafe(q.put_nowait, None)

        loop.run_in_executor(self.tts_pool, work)
        first = True
        while (item := await q.get()) is not None:
            if isinstance(item, Exception):
                self.log(f"  TTS error: {item}")
                continue
            if gen != self.gen:
                return False
            if "tts_first_ms" not in st:
                self.log(f"  first chunk: {len(item[0])} samples @ {item[1]} Hz, peak {float(np.abs(item[0]).max()):.2f}")
            self._stamp(st, t)
            self.player.play(gen, item[0], item[1], piece if first else "")
            first = False
            self.state = State.SPEAKING
        return gen == self.gen

    def _report(self, st):
        parts = [f"{k[:-3]} {st[k]:.0f} ms" for k in ("stt_ms", "llm_first_ms", "tts_first_ms", "first_audio_ms") if k in st]
        if parts:
            self.log("  timing: " + " | ".join(parts))
