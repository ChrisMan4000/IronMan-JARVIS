"""Stand-ins for torch and the chatterbox package, on numpy.

They do no speech, but answer in the same shapes and write down every call, so the
real loading, hooking, decoding and joining code runs without a graphics card.
"""

from __future__ import annotations

import sys
import types
from contextlib import nullcontext
from types import SimpleNamespace
from typing import Any

import numpy as np

RATE = 24000
PER_TOKEN = 960  # samples per speech token
START_SPEECH = 6561
STOP_SPEECH = 6562


class Tensor:
    def __init__(self, data: Any) -> None:
        self.data = np.asarray(data)

    @property
    def shape(self) -> tuple[int, ...]:
        return self.data.shape

    def dim(self) -> int:
        return self.data.ndim

    def item(self) -> Any:
        return self.data.item()

    def to(self, *_args: Any, **_kwargs: Any) -> Tensor:
        return self

    def cpu(self) -> Tensor:
        return self

    def float(self) -> Tensor:
        return Tensor(self.data.astype(np.float32))

    def squeeze(self, axis: int) -> Tensor:
        return Tensor(self.data.squeeze(axis))

    def numpy(self) -> np.ndarray:
        return self.data

    def __getitem__(self, key: Any) -> Tensor:
        return Tensor(self.data[key])

    def __rmul__(self, factor: float) -> Tensor:
        return Tensor(self.data * factor)


def plain(value: Any) -> Any:
    """A call argument in a form that can be compared with ==."""
    if isinstance(value, Tensor):
        return ("tensor", value.data.tolist())
    if isinstance(value, Voice):
        return ("voice", value.name, value.t3.emotion)
    if isinstance(value, T3Cond):
        return ("t3cond", value.speaker_emb, value.emotion)
    return value


def token_sound(token: int) -> np.ndarray:
    """What the fake S3Gen makes of one token: a tone, its pitch set by the token."""
    t = np.arange(PER_TOKEN) / RATE
    level = 0.2 + 0.05 * (token % 7)
    return (level * np.sin(2 * np.pi * (100 + 25 * (token % 50)) * t)).astype(
        np.float32
    )


class T3Cond:
    def __init__(
        self, *, speaker_emb: Any, cond_prompt_speech_tokens: Any, emotion_adv: Any
    ) -> None:
        self.speaker_emb = speaker_emb
        self.cond_prompt_speech_tokens = cond_prompt_speech_tokens
        self.emotion_adv = emotion_adv

    @property
    def emotion(self) -> float:
        return float(self.emotion_adv.data.flat[0])

    def to(self, **_kwargs: Any) -> T3Cond:
        return self


class Voice:
    """model.conds: what the model speaks with."""

    def __init__(self, name: str, exaggeration: float) -> None:
        self.name = name
        self.gen = "gen:" + name
        self.t3 = T3Cond(
            speaker_emb=name,
            cond_prompt_speech_tokens="prompt",
            emotion_adv=Tensor(np.full((1, 1, 1), exaggeration)),
        )


class SpeechEmbedding:
    def __init__(self) -> None:
        self.hooks: list[Any] = []

    def register_forward_pre_hook(self, hook: Any) -> Any:
        self.hooks.append(hook)
        return SimpleNamespace(remove=lambda: self.hooks.remove(hook))

    def __call__(self, ids: Tensor) -> None:
        for hook in list(self.hooks):
            hook(self, (ids,))


class FakeChatterbox:
    """What the next speech looks like, and every call the code made."""

    def __init__(self) -> None:
        self.calls: list[tuple[Any, ...]] = []
        self.tokens: list[int] = []
        self.wav = np.zeros(2400, np.float32)
        # each entry fails one call of that step: "load", "t3" (after so many
        # tokens), "s3gen", "generate"
        self.fail: dict[str, list[Any]] = {}
        self.watermark_works = True
        self.gpu = False
        self.extra_samples = 0  # S3Gen seldom returns exactly 960 samples per token
        self.models: list[Any] = []

    def log(self, name: str, *args: Any, **kwargs: Any) -> None:
        self.calls.append(
            (
                name,
                tuple(plain(a) for a in args),
                {k: plain(v) for k, v in kwargs.items()},
            )
        )

    def names(self) -> list[str]:
        return [call[0] for call in self.calls]

    def take_failure(self, step: str) -> Any:
        planned = self.fail.get(step)
        return planned.pop(0) if planned else None

    def install(self, monkeypatch: Any) -> None:
        """Put the fake packages into sys.modules."""
        modules = {
            "torch": self._torch(),
            "chatterbox": types.ModuleType("chatterbox"),
            "chatterbox.mtl_tts": SimpleNamespace(
                ChatterboxMultilingualTTS=self._model_class("mtl"),
                SUPPORTED_LANGUAGES={"en": "English", "de": "German"},
                punc_norm=lambda text: text + ".",
            ),
            "chatterbox.tts_turbo": SimpleNamespace(
                ChatterboxTurboTTS=self._model_class("turbo")
            ),
            "chatterbox.models": types.ModuleType("chatterbox.models"),
            "chatterbox.models.t3": types.ModuleType("chatterbox.models.t3"),
            "chatterbox.models.t3.modules": types.ModuleType("modules"),
            "chatterbox.models.t3.modules.cond_enc": SimpleNamespace(T3Cond=T3Cond),
            "huggingface_hub": SimpleNamespace(hf_hub_download=self._download),
            "safetensors": types.ModuleType("safetensors"),
            "safetensors.torch": SimpleNamespace(load_file=self._load_file),
            "librosa": SimpleNamespace(
                effects=SimpleNamespace(time_stretch=self._time_stretch)
            ),
        }
        torch = modules["torch"]
        modules["torch.nn"] = torch.nn
        modules["torch.nn.functional"] = torch.nn.functional
        for name, module in modules.items():
            monkeypatch.setitem(sys.modules, name, module)
        # bound to whichever torch was there when it was first imported
        streaming = "openjarvis.speech.chatterbox_stream"
        monkeypatch.delitem(sys.modules, streaming, raising=False)

    def _torch(self) -> Any:
        def pad(tensor: Tensor, widths: tuple[int, int], value: int) -> Tensor:
            return Tensor(np.pad(tensor.data, ((0, 0), widths), constant_values=value))

        torch: Any = types.ModuleType("torch")
        torch.Tensor = Tensor  # scipy looks for it once torch is loaded
        torch.long = np.int64
        torch.inference_mode = nullcontext
        torch.tensor = lambda data, dtype, device: Tensor(np.array(data, dtype))
        torch.cat = lambda parts, dim: Tensor(
            np.concatenate([p.data for p in parts], dim)
        )
        torch.ones = lambda *shape: Tensor(np.ones(shape))
        torch.cuda = SimpleNamespace(
            is_available=lambda: self.gpu,
            empty_cache=lambda: self.log("empty_cache"),
        )
        torch.nn = types.ModuleType("torch.nn")
        torch.nn.functional = types.ModuleType("torch.nn.functional")
        torch.nn.functional.pad = pad
        return torch

    def _download(self, repo: str, file: str) -> str:
        self.log("download", repo, file)
        return file

    def _load_file(self, file: str) -> dict[str, Any]:
        self.log("load_file", file)
        if self.take_failure("weights"):
            raise OSError("no weights")
        return {"model": [{"weights": file}]}

    def _time_stretch(self, samples: np.ndarray, *, rate: float) -> np.ndarray:
        self.log("time_stretch", len(samples), str(samples.dtype), rate=rate)
        picked = np.arange(0, len(samples), rate).astype(int)
        return samples[picked]

    def _model_class(self, kind: str) -> Any:
        fake = self

        def from_pretrained(device: str) -> Any:
            fake.log("from_pretrained", kind, device=device)
            if fake.take_failure("load"):
                raise MemoryError("no graphics memory")
            model = FakeModel(fake, kind, device)
            fake.models.append(model)
            return model

        return SimpleNamespace(from_pretrained=from_pretrained)


class FakeT3:
    def __init__(self, fake: FakeChatterbox) -> None:
        self.fake = fake
        self.hp = SimpleNamespace(
            start_speech_token=START_SPEECH,
            stop_speech_token=STOP_SPEECH,
            start_text_token=255,
            stop_text_token=0,
        )
        self.speech_emb = SpeechEmbedding()

    def load_state_dict(self, weights: dict[str, Any]) -> None:
        self.fake.log("load_state_dict", weights)

    def to(self, device: str) -> FakeT3:
        return self

    def eval(self) -> None:
        self.fake.log("t3.eval")

    def inference(self, **kwargs: Any) -> None:
        self.fake.log("t3.inference", **kwargs)
        fail_after = self.fake.take_failure("t3")
        self.speech_emb(Tensor([[START_SPEECH]] * 2))  # both rows at once
        self.speech_emb(Tensor([[START_SPEECH]]))
        for made, token in enumerate(self.fake.tokens):
            if made == fail_after:
                raise RuntimeError("t3 broke")
            self.speech_emb(Tensor([[token]]))
        if fail_after is not None:
            raise RuntimeError("t3 broke")
        self.speech_emb(Tensor([[STOP_SPEECH]]))


class FakeModel:
    def __init__(self, fake: FakeChatterbox, kind: str, device: str) -> None:
        self.fake = fake
        self.device = device
        self.conds = Voice("built-in " + kind, 0.5)
        self.t3 = FakeT3(fake)
        self.s3gen = SimpleNamespace(inference=self._decode)
        self.tokenizer = SimpleNamespace(text_to_tokens=self._tokenize)
        self.watermarker = SimpleNamespace(apply_watermark=self._watermark)

    def _tokenize(self, text: str, *, language_id: str) -> Tensor:
        self.fake.log("text_to_tokens", text, language_id=language_id)
        return Tensor([[ord(c) for c in text]])

    def _decode(self, *, speech_tokens: Tensor, ref_dict: Any) -> tuple[Tensor, None]:
        self.fake.log("s3gen", speech_tokens=speech_tokens, ref_dict=ref_dict)
        if self.fake.take_failure("s3gen"):
            raise RuntimeError("s3gen broke")
        parts = [token_sound(int(t)) for t in speech_tokens.data]
        parts.append(np.zeros(self.fake.extra_samples, np.float32))
        return Tensor(np.concatenate(parts)[None]), None

    def _watermark(self, samples: np.ndarray, *, sample_rate: int) -> np.ndarray:
        self.fake.log("watermark", len(samples), sample_rate=sample_rate)
        if not self.fake.watermark_works:
            raise RuntimeError("no watermark")
        return samples.astype(np.float64) * 0.5

    def prepare_conditionals(
        self, clip: str, *, exaggeration: float, **kw: Any
    ) -> None:
        self.fake.log("prepare_conditionals", clip, exaggeration=exaggeration, **kw)
        self.conds = Voice(clip, exaggeration)

    def generate(self, text: str, **kwargs: Any) -> Tensor:
        self.fake.log("generate", text, self.conds, **kwargs)
        if self.fake.take_failure("generate"):
            raise RuntimeError("generate broke")
        return Tensor(self.fake.wav[None])
