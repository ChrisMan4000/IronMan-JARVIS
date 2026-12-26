"""The terminal conversation (main.py): the engine's ears and mouth with its own LLM."""

from __future__ import annotations

import asyncio
import re
from collections.abc import Callable
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

from .audio import Player
from .chunker import Chunker, clean
from .config import Config
from .engine import Answer, Ears, Engine, Heard, State, TurnStats
from .interfaces import ChatModel, TextToSpeech

_DE = re.compile(
    r"\b(ich|du|und|nicht|ist|was|wie|der|die|das|bitte|danke|stimme)\b", re.I
)
_CMD = re.compile(
    r"\b(switch|use|change|wechsel\w*|nimm|benutz\w*|verwende\w*)\b", re.I
)
_WAKE_NAME = re.compile(r"\bj\.?a\.?r\.?v\.?i\.?s\.?\b[,!]?")
MAX_COMMAND_WORDS = 12


def system_prompt(voice_rules: str) -> str:
    """One personality for HUD and voice: SOUL.md first, then the voice-only rules."""
    try:
        soul = (Path.home() / ".openjarvis" / "SOUL.md").read_text(encoding="utf-8")
    except OSError:
        return voice_rules
    soul = "\n".join(s for s in soul.splitlines() if not s.startswith("# ")).strip()
    return (soul + "\n\n" + voice_rules).strip() if soul else voice_rules


class ChatEngine(Engine):
    def __init__(
        self,
        cfg: Config,
        player: Player,
        tts: TextToSpeech,
        ears: Ears,
        llm: ChatModel,
        log: Callable[..., None] = print,
        tts_pool: ThreadPoolExecutor | None = None,
    ) -> None:
        super().__init__(cfg, player, tts, ears, log=log, tts_pool=tts_pool)
        self.llm = llm
        self.max_history = cfg["llm"].get("max_history", 20)
        prompt = system_prompt(cfg["llm"]["system_prompt"])
        self.history = [{"role": "system", "content": prompt}]

    async def _on_words(self, gen: int, heard: Heard, stats: TurnStats) -> None:
        text = heard.text or ""
        lang = heard.lang or ("de" if _DE.search(text) else "en")
        answer = Answer(gen, lang, stats)
        voice = self._wanted_voice(text)
        if voice:
            await self._switch_voice(answer, voice)
            return
        self._remember_question(text)
        await self._respond(answer)

    # ---------- voice commands ----------
    def _wanted_voice(self, text: str) -> str | None:
        """Voice named in a short command like "JARVIS, use my voice"."""
        low = _WAKE_NAME.sub("", text.lower())
        is_command = _CMD.search(low) or "stimme" in low or "voice" in low
        if len(low.split()) > MAX_COMMAND_WORDS or not is_command:
            return None
        names = [
            (alias.lower(), voice)
            for voice, spec in self.tts.voices.items()
            for alias in [*spec.get("aliases", []), voice]
        ]
        for alias, voice in sorted(names, key=lambda n: -len(n[0])):
            if re.search(r"\b" + re.escape(alias) + r"\b", low):
                return voice
        return None

    async def _switch_voice(self, answer: Answer, voice: str) -> None:
        self.state = State.PROCESSING
        german = answer.lang == "de"
        loop = asyncio.get_running_loop()
        try:
            await loop.run_in_executor(self.tts_pool, self.tts.set_voice, voice)
            reply = "Stimme gewechselt." if german else "Voice switched."
        except Exception as ex:
            self._on_failure(f"voice '{voice}'", ex)
            reply = (
                "Diese Stimme geht nicht." if german else "That voice is not available."
            )
        self.log(f"  voice -> {self.tts.voice}")
        await self._speak_pieces(answer, [reply])
        if answer.gen == self.gen:
            self.state = State.LISTENING

    # ---------- conversation ----------
    def _remember_question(self, text: str) -> None:
        """Keep the system prompt + the last messages, so the context does not fill up.
        The kept part must start with a user message."""
        self.history.append({"role": "user", "content": text})
        if len(self.history) > self.max_history + 1:
            del self.history[1 : len(self.history) - self.max_history]
            while len(self.history) > 2 and self.history[1]["role"] != "user":
                del self.history[1]

    def _remember_answer(self, text: str) -> None:
        self.history.append({"role": "assistant", "content": text})

    async def _think(
        self, stats: TurnStats, tokens: list[str], pieces: asyncio.Queue[str | None]
    ) -> None:
        """LLM -> speakable pieces, None at the end."""
        chunker = Chunker()
        try:
            async for token in self.llm.stream(self.history):
                if stats.llm_first_ms is None:
                    stats.llm_first_ms = stats.elapsed_ms()
                tokens.append(token)
                for piece in chunker.feed(token):
                    pieces.put_nowait(piece)
            for piece in chunker.flush():
                pieces.put_nowait(piece)
        except Exception as ex:
            self._on_failure("LLM", ex)
        finally:
            pieces.put_nowait(None)

    async def _respond(self, answer: Answer) -> None:
        self.state = State.GENERATING
        pieces: asyncio.Queue[str | None] = asyncio.Queue()
        tokens: list[str] = []
        self.cur_answer = tokens
        self.player.played_text = []
        thinking = asyncio.create_task(self._think(answer.stats, tokens, pieces))
        try:
            await self._speak_queue(answer, pieces)
        except asyncio.CancelledError:
            said = " ".join(self.player.played_text)
            self._remember_answer(f"{said} ... [interrupted by user]".strip())
            raise
        finally:
            thinking.cancel()
        if answer.gen != self.gen:
            return
        text = clean("".join(tokens))
        if not text:
            self.log(
                f"  empty answer (model thought {self.llm.reasoning_chars} chars)."
                " Turn thinking OFF for the model in LM Studio, or raise max_tokens."
            )
        self._remember_answer(text)
        self.log(f"JARVIS: {text}")
        self._report(answer.stats)
        self.state = State.LISTENING

    def _report(self, stats: TurnStats) -> None:
        times = {
            "stt": stats.stt_ms,
            "llm_first": stats.llm_first_ms,
            "tts_first": stats.tts_first_ms,
            "first_audio": stats.first_audio_ms,
        }
        parts = [f"{name} {ms:.0f} ms" for name, ms in times.items() if ms is not None]
        if parts:
            self.log("  timing: " + " | ".join(parts))
