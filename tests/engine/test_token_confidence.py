"""Tests for the confidence measured from token probabilities."""

from __future__ import annotations

import math
import threading

import httpx
import pytest
import respx

from openjarvis.core.types import Message, Role
from openjarvis.engine import token_confidence
from openjarvis.engine.openai_compat_engines import LMStudioEngine


def _tokens(*pairs: tuple[str, float]) -> list[dict]:
    return [{"token": text, "logprob": math.log(p)} for text, p in pairs]


@pytest.mark.parametrize(
    "guess",
    [["0", "%", " confidence", " "], ["NN", "95", "%", " confidence", ".", "\n"], []],
)
def test_own_guess_and_source_list_do_not_count(guess: list[str]) -> None:
    tokens = _tokens(
        *((text, 0.01) for text in guess),
        ("Paris", 0.8),
        (".", 0.8),
        ("\n", 0.8),
        ("Links", 0.01),
        (":", 0.01),
        (" https://a.example", 0.01),
    )
    assert token_confidence.score(tokens) == 80


@pytest.mark.parametrize("tokens", [None, [], [{"token": "a"}], [{"logprob": None}]])
def test_no_score_without_usable_tokens(tokens: list | None) -> None:
    assert token_confidence.score(tokens) is None


def test_only_a_guess_has_no_score() -> None:
    assert token_confidence.score(_tokens(("0%", 0.9), (" confidence", 0.9))) is None


def test_score_is_taken_once_and_per_thread() -> None:
    token_confidence.remember(70)
    seen: list[int | None] = []
    thread = threading.Thread(target=lambda: seen.append(token_confidence.take()))
    thread.start()
    thread.join()
    assert seen == [None]
    assert [token_confidence.take(), token_confidence.take()] == [70, None]


@pytest.mark.parametrize("with_logprobs, expected", [(True, 50), (False, None)])
def test_lmstudio_answers_are_scored(with_logprobs: bool, expected: int | None) -> None:
    choice: dict = {"message": {"content": "Hello"}, "finish_reason": "stop"}
    if with_logprobs:
        choice["logprobs"] = {"content": _tokens(("Hello", 0.5))}
    token_confidence.remember(99)  # of an earlier answer
    with respx.mock:
        route = respx.post("http://testhost:1234/v1/chat/completions").mock(
            return_value=httpx.Response(200, json={"choices": [choice]})
        )
        LMStudioEngine(host="http://testhost:1234").generate(
            [Message(role=Role.USER, content="Hi")], model="m"
        )
    assert b'"logprobs":true' in route.calls[0].request.content.replace(b" ", b"")
    assert token_confidence.take() == expected


def test_lmstudio_questions_with_tools_ask_for_no_logprobs() -> None:
    """LM Studio refuses both together; the engine then dropped the tools."""
    tools = [{"type": "function", "function": {"name": "web_search"}}]
    answer = {"message": {"content": "Hello"}, "finish_reason": "stop"}
    with respx.mock:
        route = respx.post("http://testhost:1234/v1/chat/completions").mock(
            return_value=httpx.Response(200, json={"choices": [answer]})
        )
        LMStudioEngine(host="http://testhost:1234").generate(
            [Message(role=Role.USER, content="Hi")], model="m", tools=tools
        )
    sent = route.calls[0].request.content
    assert b"logprobs" not in sent
    assert b"web_search" in sent
