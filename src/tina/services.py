"""Tina's ears, brain and voice: Pipecat services, chosen in .env. The defaults are open source, on this Mac.

            .env switch       default (open source, local)               other choices
    ears    STT_PROVIDER      qwen3-asr: Alibaba Qwen3-ASR 0.6B (MLX)     whisper (OpenAI, local) | sarvam (cloud)
    brain   LLM_PROVIDER      ollama: qwen3.5:4b, thinking off            inception | anthropic | google | openai
    voice   TTS_PROVIDER      kokoro: hf_alpha, Hindi + English           sarvam (cloud)

Why Qwen3-ASR over Whisper locally (tested on Amit's real calls): Whisper heard his Hindi as ICELANDIC; Qwen3-ASR
wrote "मेरा नाम है विकास और मैं अमित को एक बिज़ा मीटिंग..."; ~0.45 s per sentence vs Whisper's ~1.2 s.
Every TTS gets SpokenText (speech.py): numbers digit by digit, no [stage directions], one recap per message.
Each call gets NEW service objects (they hold one call's state); local MODELS are loaded once and shared.
"""

import asyncio
import os
import re

import numpy as np
from loguru import logger
from pipecat.transcriptions.language import Language

from . import config
from .numbers import numbers_to_digits
from .speech import SpokenText

LLM_DEFAULTS = {"ollama": "qwen3.5:4b", "inception": "mercury-2", "anthropic": "claude-haiku-5-5",
                "google": "gemini-2.5-flash", "openai": "gpt-4.1-mini"}
QWEN_ASR = "mlx-community/Qwen3-ASR-0.6B-8bit"
CJK = re.compile(r"[\u3040-\u30ff\u3400-\u9fff\uac00-\ud7af]")    # Chinese/Japanese/Korean
OLLAMA_KEEP_ALIVE = "1h"           # keep the LLM in memory between calls (loading it takes seconds)


def describe() -> dict:
    """What's in use, for the dashboard and the logs."""
    stt = {"qwen3-asr": "Qwen3-ASR 0.6B (local, open source)", "whisper": "Whisper large-v3-turbo (local, open source)",
           "sarvam": f"Sarvam {config.SARVAM_STT_MODEL} (cloud)"}[config.STT_PROVIDER]
    tts = {"kokoro": f"Kokoro {config.KOKORO_VOICE_EN} (local, open source)",
           "sarvam": f"Sarvam {config.SARVAM_TTS_MODEL} {config.SARVAM_VOICE} (cloud)"}[config.TTS_PROVIDER]
    llm = config.LLM_MODEL or LLM_DEFAULTS[config.LLM_PROVIDER]
    where = "local, open source" if config.LLM_PROVIDER == "ollama" else "cloud"
    return {"stt": stt, "llm": f"{config.LLM_PROVIDER} {llm} ({where})", "tts": tts}


def prepare():
    """Load the local models ONCE, at startup: never in the middle of a call (seconds of loading, or a 300 MB
    download, while a caller waits). Then warm the local LLM: it loads into memory and caches Tina's prompt."""
    if config.STT_PROVIDER == "qwen3-asr":
        qwen_asr_model()
    elif config.STT_PROVIDER == "whisper":
        stt = make_stt()

        async def first_use():
            async for _ in stt.run_stt(np.zeros(16000, np.int16).tobytes()):
                pass
        asyncio.run(first_use())
    if config.TTS_PROVIDER == "kokoro":
        make_tts()                                   # downloads the Kokoro files the first time
    if config.LLM_PROVIDER == "ollama":
        warm_ollama()


# --- ears (STT) ---------------------------------------------------------------------------------------------
def keyterms() -> list[str]:
    """Words the STT should expect: the owner, Tina, and every contact's name (never a caller's name in advance).
    Names were project 3's worst STT errors ("Rahul Merta", "मंकित"); hints fix them at the source. At most 50."""
    from .agent import spoken_name
    from .routing import contacts
    names = [config.OWNER, config.OWNER_HI, config.ASSISTANT, config.ASSISTANT_HI]
    groups = contacts().get("groups", {})
    names += [spoken_name(c) for c in contacts().get("contacts", [])
              if groups.get(c.get("group"), {}).get("action") != "reject"]      # not blocked callers
    return list(dict.fromkeys(n for n in names if n))[:50]


def make_stt(session=None):
    if config.STT_PROVIDER == "sarvam":
        from pipecat.services.sarvam.stt import SarvamSTTService
        hints = {"keyterms": keyterms()} if config.SARVAM_STT_MODEL == "saaras:v4" else {}
        return SarvamSTTService(api_key=require("SARVAM_API_KEY"), mode=config.SARVAM_STT_MODE, **hints,
                                settings=SarvamSTTService.Settings(model=config.SARVAM_STT_MODEL))
    if config.STT_PROVIDER == "whisper":
        from pipecat.services.whisper.stt import MLXModel
        whisper = prompted_whisper()
        # no_speech_prob 0.4 (default 0.6): drop more segments Whisper doubts are speech (on noise it wrote whole
        # sentences nobody said). language=EN: Whisper's detection heard Hindi on phone audio as Icelandic.
        return whisper(settings=whisper.Settings(model=MLXModel.LARGE_V3_TURBO, no_speech_prob=0.4,
                                                 language=Language.EN))
    return qwen_asr(session)


_qwen = None


def qwen_asr_model():
    """Qwen3-ASR, loaded once (~1 GB, ~15 s) and shared by all calls."""
    global _qwen
    if _qwen is None:
        from mlx_audio.stt import load
        logger.info(f"Loading {QWEN_ASR}...")
        _qwen = load(QWEN_ASR)
    return _qwen


def agent_language(session) -> str | None:
    """The language the caller chose, as Qwen3-ASR names it (None: not chosen, detect it)."""
    return {"en": "English", "hi": "Hindi"}.get(getattr(session, "chosen", None))


def off_language(text: str, chosen: str) -> bool:
    """A sentence in the language the caller did NOT choose. English call: any Devanagari. Hindi call: a sentence
    with no Devanagari and 4+ English words (single words like "OK", names and numbers are fine in Hindi)."""
    from .agent import has_devanagari
    if chosen == "en":
        return has_devanagari(text)
    return not has_devanagari(text) and len(re.findall(r"[A-Za-z]+", text)) >= 4


def hint_echo(text: str, hints: list[str]) -> bool:
    """Qwen3-ASR wrote out its hotwords instead of what was said: 3+ words, nearly all of them hints."""
    words = [w.strip(".,!?;:।").lower() for w in text.split()]
    hinted = {w.lower() for h in hints for w in h.split()}
    return len(words) >= 3 and sum(w in hinted for w in words) >= 0.8 * len(words)


def qwen_asr(session=None):
    """Alibaba's Qwen3-ASR as a Pipecat STT service. Like Pipecat's own Whisper: SegmentedSTTService (the VAD
    cuts the caller's speech into segments, each is transcribed when they pause), raw 16-bit PCM in.
    hotwords = keyterms(): "Bicas" -> "Vikas" in a real call. numbers_to_digits: Qwen writes "nine eight one".
    STT_LANGUAGE: auto (default: it detects Hindi or English per sentence) | en | hi. Once the caller has chosen
    a language (LANGUAGE_MENU: session.chosen), every sentence is heard in that one."""
    from pipecat.frames.frames import ErrorFrame, TranscriptionFrame
    from pipecat.services.stt_service import SegmentedSTTService
    from pipecat.utils.time import time_now_iso8601

    language = {"en": "English", "hi": "Hindi"}.get(config.STT_LANGUAGE)

    class QwenASR(SegmentedSTTService):
        @property
        def wants_wav_segments(self) -> bool:
            return False                                     # raw 16-bit PCM, which the model reads directly

        async def hear(self, pcm, fixed: str | None, hints: list[str] | None):
            """(output, language). Not fixed: Qwen detects it. Qwen is a Chinese-first model: "Bye" once came out
            as "拜". Indian callers speak Hindi or English, so anything else is redone in English."""
            out = await asyncio.to_thread(qwen_asr_model().generate, pcm, language=fixed, hotwords=hints)
            said = out.language[0] if isinstance(out.language, list) and out.language else out.language
            if fixed is None and (said not in ("English", "Hindi") or CJK.search(out.text)):
                out = await asyncio.to_thread(qwen_asr_model().generate, pcm, language="English", hotwords=hints)
                said = "English"
            return out, fixed or said

        async def run_stt(self, audio: bytes):
            try:
                if os.getenv("TINA_TEST_STT_DELAY"):          # tests only: a slow STT (a busy GPU)
                    await asyncio.sleep(float(os.environ["TINA_TEST_STT_DELAY"]))
                await self.start_processing_metrics()
                pcm = np.frombuffer(audio, np.int16).astype(np.float32) / 32768.0
                fixed, hints = agent_language(session) or language, keyterms()
                out, detected = await self.hear(pcm, fixed, hints)
                if hint_echo(out.text, hints):
                    # A short answer ("हिंदी") came back as the hint list itself: "Amit, अमित, Tina, टीना, Mom,
                    # Rajesh". That sentence is heard again without the hints.
                    logger.info(f"STT: {out.text!r} is the hint list, not speech: heard again without hints")
                    out, detected = await self.hear(pcm, fixed, None)
                text = numbers_to_digits(out.text.strip())
                await self.stop_processing_metrics()
                if text:
                    lang = Language.HI if detected == "Hindi" else Language.EN
                    logger.debug(f"Transcription ({detected}): [{text}]")
                    yield TranscriptionFrame(text, self._user_id, time_now_iso8601(), lang)
            except Exception as e:                           # noqa: BLE001
                yield ErrorFrame(error=f"Qwen3-ASR failed: {e}")

    from pipecat.services.settings import STTSettings
    return QwenASR(settings=STTSettings(model=QWEN_ASR, language={"en": Language.EN, "hi": Language.HI}.get(
        config.STT_LANGUAGE)))


def whisper_prompt() -> str:
    """Whisper's initial_prompt: words to expect (the Whisper version of keyterms). Tested on Amit's own call:
    "Hi Tina, this is because the site" -> "Hi Tina, this is Vikas"; "called to a miss" -> "called to Amit"."""
    names = [n for n in keyterms() if n.isascii() and n not in (config.OWNER, config.ASSISTANT)]
    return (f"A phone call to {config.ASSISTANT}, {config.OWNER}'s assistant, in India. Callers often say their "
            f"name, like {', '.join(names[:8]) or 'Rahul or Priya'}, and ask {config.OWNER} to call back.")


def prompted_whisper():
    """Pipecat's MLX Whisper, with an initial_prompt (its own run_stt has no way to pass one)."""
    from pipecat.frames.frames import ErrorFrame, TranscriptionFrame
    from pipecat.services.whisper.stt import WhisperSTTServiceMLX
    from pipecat.utils.time import time_now_iso8601

    class PromptedWhisper(WhisperSTTServiceMLX):
        async def run_stt(self, audio: bytes):
            try:
                import mlx_whisper
                if os.getenv("TINA_TEST_STT_DELAY"):
                    await asyncio.sleep(float(os.environ["TINA_TEST_STT_DELAY"]))
                await self.start_processing_metrics()
                result = await asyncio.to_thread(
                    mlx_whisper.transcribe, np.frombuffer(audio, np.int16).astype(np.float32) / 32768.0,
                    path_or_hf_repo=self._settings.model, temperature=self._settings.temperature,
                    language=self._settings.language, initial_prompt=whisper_prompt(),
                    condition_on_previous_text=False)
                # Pipecat's own filters: drop segments Whisper doubts are speech, and its hallucination signature
                text = " ".join(seg.get("text", "").strip() for seg in result.get("segments", [])
                                if seg.get("compression_ratio") != 0.5555555555555556
                                and seg.get("no_speech_prob", 0.0) < self._settings.no_speech_prob).strip()
                text = numbers_to_digits(text)
                await self.stop_processing_metrics()
                if text:
                    await self._handle_transcription(text, True, self._settings.language)
                    logger.debug(f"Transcription: [{text}]")
                    yield TranscriptionFrame(text, self._user_id, time_now_iso8601(), self._settings.language)
            except Exception as e:                      # noqa: BLE001
                yield ErrorFrame(error=f"Whisper failed: {e}")

    return PromptedWhisper


# --- voice (TTS) --------------------------------------------------------------------------------------------
def make_tts(session=None):
    """session: the call, so the text filter can say a recap only once (speech.py)."""
    if config.TTS_PROVIDER == "sarvam":
        from pipecat.services.sarvam.tts import SarvamTTSService
        return SarvamTTSService(api_key=require("SARVAM_API_KEY"), text_filters=[SpokenText(session)],
                                settings=SarvamTTSService.Settings(model=config.SARVAM_TTS_MODEL,
                                                                   voice=config.SARVAM_VOICE,
                                                                   language=Language(config.TTS_LANGUAGE)))
    return bilingual_kokoro(session)


def bilingual_kokoro(session=None):
    """Kokoro with ONE voice for both languages (Tina is one person): hf_alpha (Amit's choice: voice samples 7
    and 8), with Hindi pronunciation for sentences in Devanagari and English for the rest. The American voice
    af_heart reading Hindi came out as "ही नमस्ते एनोस, ही मा तीना हुनोस" (garbled): never for Hindi (config.py)."""
    from pipecat.services.kokoro.tts import KokoroTTSService

    from .agent import has_devanagari

    class BilingualKokoro(KokoroTTSService):
        async def run_tts(self, text: str, context_id: str):
            chosen = session.chosen if session else None
            if chosen and off_language(text, chosen):
                logger.info(f"TTS: skipped, not in {chosen} (the caller's language): {text!r}")
                return                                                     # the other language is not spoken
            hindi = chosen == "hi" if chosen else has_devanagari(text)    # chosen: one language; else per sentence
            self._settings.language = "hi" if hindi else "en-us"
            self._settings.voice = config.KOKORO_VOICE_HI if hindi else config.KOKORO_VOICE_EN
            async for frame in super().run_tts(text, context_id):
                yield frame

    return BilingualKokoro(text_filters=[SpokenText(session)],
                           settings=KokoroTTSService.Settings(voice=config.KOKORO_VOICE_EN))


# --- brain (LLM) --------------------------------------------------------------------------------------------
def require(key: str) -> str:
    if not os.getenv(key):
        raise SystemExit(f"{key} is missing in .env (or switch to the open-source default in .env)")
    return os.environ[key]


def make_llm(system_instruction: str | None = None):
    """system_instruction: Tina's prompt for a call; None for the after-call note (run_inference brings its own)."""
    provider = config.LLM_PROVIDER
    model = config.LLM_MODEL or LLM_DEFAULTS[provider]
    if provider == "ollama":
        from pipecat.services.ollama.llm import OLLamaLLMService
        # Project 3's lessons: thinking OFF (qwen3.5 otherwise writes hundreds of hidden tokens before every answer:
        # seconds of silence on a call), and keep the model loaded between calls.
        return OLLamaLLMService(settings=OLLamaLLMService.Settings(
            model=model, system_instruction=system_instruction,
            extra={"reasoning_effort": "none", "extra_body": {"keep_alive": OLLAMA_KEEP_ALIVE}}))
    if provider == "inception":
        from pipecat.services.inception.llm import InceptionLLMService
        # reasoning_effort=instant: steady ~0.5 s to the first words (config.LLM_REASONING). The note can think.
        return InceptionLLMService(api_key=require("INCEPTION_API_KEY"), settings=InceptionLLMService.Settings(
            model=model, system_instruction=system_instruction,
            reasoning_effort=config.LLM_REASONING if system_instruction else None))
    if provider == "anthropic":
        from pipecat.services.anthropic.llm import AnthropicLLMService
        return AnthropicLLMService(api_key=require("ANTHROPIC_API_KEY"), settings=AnthropicLLMService.Settings(
            model=model, system_instruction=system_instruction))
    if provider == "google":
        from pipecat.services.google.llm import GoogleLLMService
        return GoogleLLMService(api_key=require("GOOGLE_API_KEY"), settings=GoogleLLMService.Settings(
            model=model, system_instruction=system_instruction))
    if provider == "openai":
        from pipecat.services.openai.llm import OpenAILLMService
        return OpenAILLMService(api_key=require("OPENAI_API_KEY"), settings=OpenAILLMService.Settings(
            model=model, system_instruction=system_instruction))
    raise SystemExit(f"Unknown LLM_PROVIDER={provider!r}: choose from {list(LLM_DEFAULTS)}")


def warm_ollama():
    """Load the local LLM into memory and let Ollama cache the start of Tina's prompt (it's the same on every
    call: agent.py puts the per-call facts at the END). Project 3: the first answer took ~4 s cold, ~0.8 s warm,
    and with this runner the cache worked only from the second request: so two."""
    import httpx

    from . import agent, routing
    tools = [{"type": "function", "function": t.to_default_dict()} for t in agent.TOOLS.standard_tools]
    for line in ("Hello?", "Hi, who is this?"):
        try:
            httpx.post("http://localhost:11434/v1/chat/completions", timeout=120, json={
                "model": config.LLM_MODEL or LLM_DEFAULTS["ollama"], "max_tokens": 20, "reasoning_effort": "none",
                "keep_alive": OLLAMA_KEEP_ALIVE, "tools": tools,
                "messages": [{"role": "system", "content": agent.RULES},
                             {"role": "system", "content": agent.this_call(routing.Route("answer", "+919876500000"))},
                             {"role": "user", "content": line}]})
        except httpx.HTTPError as e:
            raise SystemExit(f"Ollama isn't answering ({e}). Start it: brew services start ollama") from e
