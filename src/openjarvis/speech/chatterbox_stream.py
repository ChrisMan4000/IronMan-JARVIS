"""Streaming for Chatterbox Multilingual: sound while the speech is still being made.

The T3 model makes speech tokens one by one in its own thread; about once per second
of speech S3Gen turns the new ones into sound. Imports torch: load it only when needed.
"""

from __future__ import annotations

import logging
import queue
import threading
from collections.abc import Iterator
from contextlib import closing
from itertools import islice
from typing import Any

import numpy as np
import torch
import torch.nn.functional as F
from chatterbox.mtl_tts import punc_norm

from openjarvis.speech.chatterbox_audio import (
    SAMPLE_RATE,
    TOKENS_PER_SECOND,
    ChunkJoiner,
    Samples,
    longest_normal_seconds,
)
from openjarvis.speech.chatterbox_model import CFG_WEIGHT, SpeechSettings

logger = logging.getLogger(__name__)

FIRST_CHUNK_TOKENS = 18  # first piece (~0.7 s of speech): fast first sound
NEXT_CHUNK_TOKENS = 35  # later pieces
MAX_NEW_TOKENS = 1000
WORKER_STOP_SECONDS = 30


class _StopGeneration(Exception):
    """Raised inside the T3 model to end it early."""


def _generate_tokens(model: Any, text: str, settings: SpeechSettings) -> None:
    """Run T3; the tokens are picked up by a hook, the return value is not used."""
    t3 = model.t3
    with torch.inference_mode():
        text_tokens = model.tokenizer.text_to_tokens(
            punc_norm(text), language_id=settings.language
        ).to(model.device)
        # twice: with and without the voice (classifier-free guidance)
        text_tokens = torch.cat([text_tokens, text_tokens], dim=0)
        text_tokens = F.pad(text_tokens, (1, 0), value=t3.hp.start_text_token)
        text_tokens = F.pad(text_tokens, (0, 1), value=t3.hp.stop_text_token)
        t3.inference(
            t3_cond=model.conds.t3,
            text_tokens=text_tokens,
            max_new_tokens=MAX_NEW_TOKENS,
            temperature=settings.temperature,
            cfg_weight=CFG_WEIGHT,
            repetition_penalty=2.0,
            min_p=0.05,
            top_p=1.0,
        )


def speech_tokens(model: Any, text: str, settings: SpeechSettings) -> Iterator[int]:
    """Yield each speech token as soon as T3 has made it; an error in T3 is raised here.

    A hook on T3's token embedding sees every new token. Closing the generator stops T3.
    """
    max_tokens = int((longest_normal_seconds(text) + 1) * TOKENS_PER_SECOND)
    first_special_token = model.t3.hp.start_speech_token
    made: queue.Queue[int | Exception | None] = queue.Queue()  # None = finished
    cancelled = threading.Event()
    count = 0

    def catch_token(_module: Any, inputs: tuple[Any, ...]) -> None:
        nonlocal count
        ids = inputs[0]
        if ids.dim() != 2 or ids.shape != (1, 1):
            return
        token = int(ids.item())
        if token >= first_special_token:
            return
        made.put(token)
        count += 1
        if count > max_tokens or cancelled.is_set():
            raise _StopGeneration

    def work() -> None:
        end: Exception | None = None
        try:
            _generate_tokens(model, text, settings)
        except _StopGeneration:
            logger.info(
                "Chatterbox stream: stopped after %.1f s of speech",
                count / TOKENS_PER_SECOND,
            )
        except Exception as exc:
            end = exc
        finally:
            made.put(end)

    hook = model.t3.speech_emb.register_forward_pre_hook(catch_token)
    worker = threading.Thread(target=work, daemon=True)
    worker.start()
    try:
        while (item := made.get()) is not None:
            if isinstance(item, Exception):
                raise item
            yield item
    finally:
        cancelled.set()
        hook.remove()
        worker.join(timeout=WORKER_STOP_SECONDS)


def _decode(model: Any, tokens: list[int]) -> Samples:
    """Speech tokens -> sound, in the voice prepared on the model."""
    with torch.inference_mode():
        ids = torch.tensor(tokens, dtype=torch.long, device=model.device)
        wav, _ = model.s3gen.inference(speech_tokens=ids, ref_dict=model.conds.gen)
    return wav.squeeze(0).float().cpu().numpy()


def _watermark(model: Any, samples: Samples) -> Samples:
    """Add Resemble's inaudible watermark, as model.generate() does."""
    try:
        marked = model.watermarker.apply_watermark(samples, sample_rate=SAMPLE_RATE)
        return np.asarray(marked, np.float32)
    except Exception:
        logger.debug("Chatterbox stream: watermark skipped", exc_info=True)
        return samples


def stream_speech(model: Any, text: str, settings: SpeechSettings) -> Iterator[Samples]:
    """Yield the speech in pieces of about a second that join without a gap.

    S3Gen decodes the new tokens plus a few already sent ones as context; the overlap
    is blended. When T3 fails after the first piece, the sound of the tokens made so
    far is still sent before the error is raised.
    """
    tokens: list[int] = []
    joiner = ChunkJoiner()
    wanted = FIRST_CHUNK_TOKENS
    failure: Exception | None = None
    finished = False
    with closing(speech_tokens(model, text, settings)) as source:
        while not finished:
            goal = len(tokens) + wanted
            try:
                for token in islice(source, wanted):
                    tokens.append(token)
            except Exception as exc:
                if not joiner.started:
                    raise
                failure = exc
            finished = len(tokens) < goal
            if not tokens:
                logger.warning("Chatterbox stream: the model made no speech")
                return
            window = _decode(model, tokens[joiner.first_token :])
            piece = joiner.add(window, last=finished)
            if piece is not None:
                yield _watermark(model, piece)
            wanted = NEXT_CHUNK_TOKENS
    if failure is not None:
        raise failure
