"""One phone call as a Pipecat pipeline. Frames (audio, text, events) flow through processors, in order:

    phone ─► transport.input()      Plivo/Exotel JSON + μ-law 8 kHz  ->  audio frames (16 kHz)
             OwnerBridge            normally passes everything; when Amit takes over, the caller's audio goes
                                    to his dashboard instead, and his microphone goes to the caller
             stt                    Sarvam: audio -> text (interim + final)
             LiveTap                copies "what's being said" to the dashboard, live
             user aggregator        Silero VAD ("talking?") + Smart Turn v3 ("finished?") -> the caller's turn
                                    goes into the LLM context; caller speech while Tina talks = interruption
             llm                    the cloud LLM + Tina's tools (agent.py)
             tts                    Sarvam: text -> speech, sentence by sentence as the LLM writes
             transport.output() ─►  phone (and "clearAudio" when she's interrupted)
             recorder               both sides -> recording.wav at the end
             assistant aggregator   what Tina actually SAID (cut where interrupted) -> the LLM context

Everything project 3 built by hand (VAD, end of turn, barge-in, streaming TTS, echo of an interrupted reply
in the history) is here as standard Pipecat pieces. In JS terms: a stream pipeline (like Node streams), each
processor a Transform that may also push frames backwards ("upstream": e.g. "the bot stopped speaking").
"""

import asyncio
import base64
import json
import re

from loguru import logger
from pipecat.audio.filters.rnnoise_filter import RNNoiseFilter
from pipecat.audio.vad.silero import SileroVADAnalyzer
from pipecat.audio.vad.vad_analyzer import VADParams
from pipecat.observers.user_bot_latency_observer import MeasuredFrom, UserBotLatencyObserver
from pipecat.frames.frames import (BotStartedSpeakingFrame, BotStoppedSpeakingFrame, Frame, InputAudioRawFrame,
                                   InterimTranscriptionFrame, LLMContextFrame, OutputAudioRawFrame,
                                   LLMFullResponseEndFrame, LLMFullResponseStartFrame, LLMTextFrame,
                                   TranscriptionFrame, TTSSpeakFrame, VADUserStartedSpeakingFrame,
                                   VADUserStoppedSpeakingFrame,
                                   TTSAudioRawFrame)
from pipecat.pipeline.pipeline import Pipeline
from pipecat.pipeline.worker import PipelineParams, PipelineWorker
from pipecat.processors.aggregators.llm_context import LLMContext
from pipecat.processors.aggregators.llm_response_universal import (LLMContextAggregatorPair,
                                                                   LLMUserAggregatorParams)
from pipecat.processors.audio.audio_buffer_processor import AudioBufferProcessor
from pipecat.processors.frame_processor import FrameDirection, FrameProcessor
from pipecat.serializers.exotel import ExotelFrameSerializer
from pipecat.turns.user_start.min_words_user_turn_start_strategy import MinWordsUserTurnStartStrategy
from pipecat.turns.user_turn_strategies import UserTurnStrategies
from pipecat.serializers.plivo import PlivoFrameSerializer
from pipecat.transports.websocket.fastapi import FastAPIWebsocketParams, FastAPIWebsocketTransport
from pipecat.workers.runner import WorkerRunner

from . import agent, config, services
from .live import hub
from .session import CallSession, spoken

RATE = 16_000            # inside the pipeline (the serializer converts from/to the phone's 8 kHz)
IDLE_SECONDS = 9         # caller silent this long (after Tina finished): "are you still there?"

# Background noise (a fan, traffic, a TV, people talking nearby) must not count as the caller:
#   1. RNNoise removes non-speech noise from the caller's audio before anything listens to it
#   2. the VAD: Pipecat's defaults (confidence 0.7, min_volume 0.6). A stricter 0.78 was tried, calibrated on
#      the synthetic test voice (0.90): Amit's REAL voice on a laptop mic measured 0.62-0.65 (peaks 0.74-0.84),
#      so Tina missed most of what he said and kept asking "are you still there?". Calibrate on real voices.
#   3. Tina is interrupted only by a few real WORDS (BARGE_IN_WORDS), not by a cough or a "hmm" nearby
#   Background VOICES as loud as the caller need background-voice cancellation (Krisp, ai-coustics: paid).
VAD = VADParams(confidence=0.7, start_secs=0.2, stop_secs=0.2, min_volume=0.6)
BARGE_IN_WORDS = 3


class OwnerBridge(FrameProcessor):
    """Amit takes over the call from his dashboard (an internet call: no second phone line, no forwarding loop).

    While active: the caller's audio frames go to his dashboard and NOT on to Tina (STT, VAD); his microphone
    comes in through owner_audio() and goes down the pipeline as output audio, to the caller."""

    def __init__(self):
        super().__init__()
        self.active = self.pending = self.announcing = False
        self.tina_speaking = False

    def start_after_speaking(self):
        """Tina says "Amit is joining now" first (queued just before this). Switch when THAT line has been spoken:
        the next time she starts speaking, then stops. (Not when the sentence she may be in the middle of ends.)
        Already speaking? Then the line plays right after it, in the same burst: switch when the burst ends."""
        self.pending, self.announcing = True, self.tina_speaking

    def stop(self):
        self.active = self.pending = self.announcing = False

    async def owner_audio(self, pcm: bytes):
        if self.active:
            await self.push_frame(OutputAudioRawFrame(audio=pcm, sample_rate=RATE, num_channels=1))

    async def process_frame(self, frame: Frame, direction: FrameDirection):
        await super().process_frame(frame, direction)
        if isinstance(frame, (BotStartedSpeakingFrame, BotStoppedSpeakingFrame)):
            self.tina_speaking = isinstance(frame, BotStartedSpeakingFrame)
        if self.pending and isinstance(frame, BotStartedSpeakingFrame):
            self.announcing = True
        elif self.pending and self.announcing and isinstance(frame, BotStoppedSpeakingFrame):
            self.active, self.pending = True, False
        if self.active and isinstance(frame, InputAudioRawFrame):
            await hub.send_audio(frame.audio)
            return
        await self.push_frame(frame, direction)


class TinaMute(FrameProcessor):
    """After TTS: while Amit is on the call, Tina's voice is dropped (an answer the LLM was still writing must not
    talk over him). Amit's own audio is plain OutputAudioRawFrame, not TTSAudioRawFrame: it goes through."""

    def __init__(self, bridge: OwnerBridge):
        super().__init__()
        self.bridge = bridge

    async def process_frame(self, frame: Frame, direction: FrameDirection):
        await super().process_frame(frame, direction)
        if self.bridge.active and isinstance(frame, TTSAudioRawFrame):
            return
        await self.push_frame(frame, direction)


class VoiceActivity(FrameProcessor):
    """Tells the session when the caller and Tina make speech sounds (for the silence watchdog)."""

    def __init__(self, session: CallSession):
        super().__init__()
        self.session = session

    async def process_frame(self, frame: Frame, direction: FrameDirection):
        await super().process_frame(frame, direction)
        if isinstance(frame, (VADUserStartedSpeakingFrame, VADUserStoppedSpeakingFrame)):
            self.session.heard_voice(isinstance(frame, VADUserStartedSpeakingFrame))
        elif isinstance(frame, (BotStartedSpeakingFrame, BotStoppedSpeakingFrame)) \
                and direction == FrameDirection.UPSTREAM:
            self.session.tina_voice(isinstance(frame, BotStartedSpeakingFrame))
        await self.push_frame(frame, direction)


class NumberPatience(FrameProcessor):
    """Indians say a phone number in two groups with a pause: "98123 ... 45000". Smart Turn takes the pause as
    the end of the turn, so Tina answered half a number, her check refused it ("10 digits!"), she asked again,
    the caller said it the same way: an endless loop (seen in a test call, 8 times). So: a turn that ENDS in a
    partial number (3-9 digits) waits up to WAIT seconds for the rest. If the caller goes on, the aggregator
    sends a new context with both halves, and the held one is dropped."""

    WAIT = 2.5
    TRAILING = re.compile(r"((?:\d[\s\-.,]*){3,})[.!?]?\s*$")

    def __init__(self):
        super().__init__()
        self.held: asyncio.Task | None = None

    async def process_frame(self, frame: Frame, direction: FrameDirection):
        await super().process_frame(frame, direction)
        if isinstance(frame, LLMContextFrame) and not frame.speculation:
            if self.held:
                self.held.cancel()                       # a newer context (with the rest) replaces it
                self.held = None
            if self.partial_number(frame):
                self.held = asyncio.create_task(self.release(frame, direction))
                return
        await self.push_frame(frame, direction)

    async def release(self, frame: LLMContextFrame, direction: FrameDirection):
        await asyncio.sleep(self.WAIT)                   # nothing more came: answer what we have
        self.held = None
        await self.push_frame(frame, direction)

    def partial_number(self, frame: LLMContextFrame) -> bool:
        """Everything the caller said since Tina last spoke, together, ends in 3-9 digits."""
        said = []
        for m in reversed(frame.context.get_messages()):
            if m.get("role") == "assistant":
                break
            if m.get("role") == "user" and isinstance(m.get("content"), str):
                said.insert(0, m["content"])
        m = self.TRAILING.search(agent.digits_text(" ".join(said)))
        return bool(m) and 3 <= sum(c.isdigit() for c in m.group(1)) <= 9


class QuickGoodbye(FrameProcessor):
    """Code goodbyes (project 3, step 5): the caller closes ("No, that's all. Thanks, bye.", "बस, धन्यवाद") and
    the message is saved: hang up now, without asking the LLM. It often didn't call end_call there: it repeated
    the recap and the call ended 20 s later on "are you still there?". Also faster: no LLM round."""

    def __init__(self, session: CallSession):
        super().__init__()
        self.session = session

    async def process_frame(self, frame: Frame, direction: FrameDirection):
        await super().process_frame(frame, direction)
        if isinstance(frame, LLMContextFrame) and not frame.speculation and self.closing(frame):
            await self.session.end("done")
            return                                      # the LLM is not asked: the turn ends here
        await self.push_frame(frame, direction)

    def closing(self, frame: LLMContextFrame) -> bool:
        s = self.session
        callers = sum(t["who"] == "caller" for t in s.transcript)
        # A message saved, or at least a real exchange first: the caller saying bye ends the call even when no
        # message was saved yet (a small LLM lectured "let me make sure everything..." at a "Bye."). The
        # after-call note still writes the message from the transcript.
        if s.ended or s.takeover != "off" or (not s.message and callers < 2):
            return False
        said = next((m.get("content") for m in reversed(frame.context.get_messages())
                     if m.get("role") == "user" and isinstance(m.get("content"), str)), "")
        words = said.split()
        # short, closing, and nothing new in it (no question, no number)
        if not (0 < len(words) <= 8 and agent.CLOSING.search(said) and "?" not in said
                and not any(c.isdigit() for c in said)):
            return False
        if agent.FAREWELL.search(said):                 # "bye", "that's all", "धन्यवाद": always a goodbye
            return True
        asked = s.tina_text()[-160:].lower()          # a bare "No." only after "anything else?"
        return "anything else" in asked or "और कुछ" in asked


class Filler(FrameProcessor):
    """Between the LLM and the voice: the LLM started an answer but no words came for AFTER seconds (a local
    model writing a tool call: 4.5 s measured, Ollama delivers it only when it's complete), so Tina says a
    short "One moment." instead of leaving the caller in silence. Once per answer, not added to the history.
    (Project 3, step 5 did the same: fillers.)"""

    AFTER = 1.5
    LINES = {"en": ["One moment.", "Okay, noting that.", "Sure, one second."],
             "hi": ["एक पल।", "ठीक है, नोट कर रही हूँ।", "जी, एक सेकंड।"]}

    def __init__(self, session: CallSession):
        super().__init__()
        self.session, self.timer, self.count = session, None, 0

    async def process_frame(self, frame: Frame, direction: FrameDirection):
        await super().process_frame(frame, direction)
        if isinstance(frame, LLMFullResponseStartFrame):
            self.cancel()
            self.timer = asyncio.create_task(self.fill())
        elif isinstance(frame, (LLMTextFrame, LLMFullResponseEndFrame)) or \
                isinstance(frame, BotStartedSpeakingFrame):
            self.cancel()                                # words are coming: no filler needed
        await self.push_frame(frame, direction)

    def cancel(self):
        if self.timer:
            self.timer.cancel()
            self.timer = None

    async def fill(self):
        await asyncio.sleep(self.AFTER)
        self.timer = None
        if self.session.ended or self.session.takeover == "on":
            return
        lines = self.LINES["hi" if self.session.lang == "hi" else "en"]
        self.count += 1
        frame = TTSSpeakFrame(lines[self.count % len(lines)], append_to_context=False)
        await self.push_frame(frame)


class ReplyLanguage(FrameProcessor):
    """Code decides the reply language, every turn: just before the LLM, one line "[reply language] English"
    (or Hindi) is put at the end of the conversation, the previous one removed. The prompt's rule alone wasn't
    enough: Tina answered "Yes, I'm still there." in Hindi. The caller's last words decide (Devanagari or not);
    Amit's own instructions ("[Amit] ...") don't count."""

    MARK = "[reply language]"

    def __init__(self, session: CallSession):
        super().__init__()
        self.session = session

    async def process_frame(self, frame: Frame, direction: FrameDirection):
        await super().process_frame(frame, direction)
        if isinstance(frame, LLMContextFrame) and not frame.speculation:
            messages = [m for m in frame.context.get_messages()
                        if not str(m.get("content", "")).startswith(self.MARK)]
            said = next((m.get("content") for m in reversed(messages) if m.get("role") == "user"
                         and isinstance(m.get("content"), str) and not m["content"].startswith("[")), "")
            hindi = self.session.chosen == "hi" if self.session.chosen else agent.has_devanagari(said)
            only = " only: the caller chose it for this call, never switch" if self.session.chosen else ""
            hint = {"role": "system", "content": f"{self.MARK} " + (
                f"Hindi (Devanagari, feminine forms for yourself){only}" if hindi else f"English{only}")}
            if self.session.number and agent.THIS_NUMBER.search(said):
                hint["content"] += (f". The caller means the number they are calling from, ending in "
                                    f"{' '.join(agent.last10(self.session.number)[-4:])}: that is the callback "
                                    f"number (take_message with it), don't ask for a number")
            # Just BEFORE the caller's latest words, not after them: as the very last message it pulled the
            # LLM's attention from its tools (it repeated the recap instead of calling end_call).
            last_user = max((i for i, m in enumerate(messages) if m.get("role") == "user"), default=len(messages))
            frame.context.set_messages(messages[:last_user] + [hint] + messages[last_user:])
        await self.push_frame(frame, direction)


class LanguageMenu(FrameProcessor):
    """LANGUAGE_MENU: the caller's answer to "English or Hindi?" fixes the language of the whole call. It goes into
    session.chosen, which the STT (hears only that language), ReplyLanguage (the LLM) and the TTS (skips sentences in
    the other one) keep to. "Hindi" alone: Tina goes on with the greeting in Hindi. A caller who skips the menu
    and starts talking gets the language they were heard in, and an answer to what they said."""

    MARK = "[language chosen]"

    def __init__(self, session: CallSession):
        super().__init__()
        self.session = session

    async def process_frame(self, frame: Frame, direction: FrameDirection):
        await super().process_frame(frame, direction)
        if (config.LANGUAGE_MENU and self.session.chosen is None and isinstance(frame, LLMContextFrame)
                and not frame.speculation):
            messages = frame.context.get_messages()
            said = next((m.get("content") for m in reversed(messages) if m.get("role") == "user"
                         and isinstance(m.get("content"), str) and not m["content"].startswith("[")), "")
            if said:
                lang, only_choice = agent.choose_language(said, menu=True)
                self.session.chosen = self.session.lang = lang
                name = agent.LANGUAGE_NAME[lang]
                # The status was in the greeting before the menu: callers must still hear it, in their language
                next_step = "ask how you can help" if only_choice else "answer what they said"
                note = (f"{self.MARK} The caller chose {name} for this call: from now on speak only {name}. In this "
                        f"reply, first tell them {agent.OWNER}'s status in one short sentence, then {next_step}.")
                last_user = max(i for i, m in enumerate(messages) if m.get("role") == "user")
                frame.context.set_messages(messages[:last_user] + [{"role": "system", "content": note}]
                                           + messages[last_user:])
                logger.info(f"🌐 call {self.session.id}: {name} for this call (from {said!r})")
                await self.session.add("note", f"Language: {name}")
        elif (config.LANGUAGE_MENU and self.session.chosen and isinstance(frame, LLMContextFrame)
              and not frame.speculation):
            messages = frame.context.get_messages()     # later: "Hindi please" switches (a wrong guess, or a change)
            said = next((m.get("content") for m in reversed(messages) if m.get("role") == "user"
                         and isinstance(m.get("content"), str) and not m["content"].startswith("[")), "")
            if lang := agent.asked_to_switch(said, self.session.chosen):
                self.session.chosen = self.session.lang = lang
                name = agent.LANGUAGE_NAME[lang]
                last_user = max(i for i, m in enumerate(messages) if m.get("role") == "user")
                note = (f"{self.MARK} The caller asked for {name}: from now on speak only {name}. Say you'll go "
                        f"on in {name}, then continue where you were.")
                frame.context.set_messages(messages[:last_user] + [{"role": "system", "content": note}]
                                           + messages[last_user:])
                logger.info(f"🌐 call {self.session.id}: switched to {name} ({said!r})")
                await self.session.add("note", f"Language: {name} (the caller asked)")
        await self.push_frame(frame, direction)


class MenuAnswerStart(MinWordsUserTurnStartStrategy):
    """Pipecat's barge-in rule (3 words while Tina speaks: noise and "hmm" don't cut her off), except that during
    the language menu the language's name alone is an answer: callers say "हिंदी" over the end of the question,
    and one word was thrown away (then "are you still there?"). Overrides Pipecat's word counting, nothing else."""

    def __init__(self, session: CallSession, **kwargs):
        super().__init__(**kwargs)
        self.session = session

    async def _handle_transcription(self, frame):
        if (config.LANGUAGE_MENU and self.session.chosen is None
                and any(p.search(frame.text) for p in (agent.CHOSE_HINDI, agent.CHOSE_ENGLISH,
                                                       agent.MENU_HINDI, agent.MENU_ENGLISH))):
            self._bot_speaking = False                     # count it like an answer after she stopped
        return await super()._handle_transcription(frame)


class LiveTap(FrameProcessor):
    """Copies to the dashboard what is happening right now: the caller's words as STT hears them, and who is
    speaking. Changes nothing: every frame goes on."""

    def __init__(self, session: CallSession):
        super().__init__()
        self.session = session

    async def process_frame(self, frame: Frame, direction: FrameDirection):
        await super().process_frame(frame, direction)
        if isinstance(frame, (InterimTranscriptionFrame, TranscriptionFrame)):
            await hub.publish({"type": "interim", "call": self.session.id, "text": frame.text,
                               "final": isinstance(frame, TranscriptionFrame)})
        elif isinstance(frame, (BotStartedSpeakingFrame, BotStoppedSpeakingFrame)):
            await hub.publish({"type": "speaking", "call": self.session.id,
                               "tina": isinstance(frame, BotStartedSpeakingFrame)})
        await self.push_frame(frame, direction)


class ExotelSerializer(ExotelFrameSerializer):
    """Exotel plays Tina's audio well only in pieces of at least 3,200 bytes (100 ms) and in multiples of 320
    bytes (its docs: smaller pieces cause gaps from network jitter; a piece that isn't a multiple of 320 makes
    it wait 20 ms). Pipecat's default writes 40 ms (640 bytes). So for Exotel calls the pipeline writes 200 ms
    at Exotel's own 8 kHz (exactly 3,200 bytes: EXOTEL_OUT), and the last piece of a sentence is padded with
    silence to a valid size here."""

    async def serialize(self, frame: Frame):
        if isinstance(frame, OutputAudioRawFrame):
            pcm = await self._output_resampler.resample(frame.audio, frame.sample_rate, self._exotel_sample_rate)
            if not pcm:
                return None
            size = max(3200, -(-len(pcm) // 320) * 320)
            return json.dumps({"event": "media", "stream_sid": self._stream_sid,
                               "media": {"payload": base64.b64encode(pcm.ljust(size, b"\0")).decode()}})
        return await super().serialize(frame)


EXOTEL_OUT = {"rate": 8000, "chunks_10ms": 20}      # 200 ms at 8 kHz, 16-bit = 3,200 bytes per message


def serializer_for(provider: str, call_data: dict):
    if provider == "exotel":
        return ExotelSerializer(stream_sid=call_data["stream_id"], call_sid=call_data.get("call_id"))
    hang_up_by_api = bool(config.PLIVO_AUTH_ID and config.PLIVO_AUTH_TOKEN)
    return PlivoFrameSerializer(stream_id=call_data["stream_id"], call_id=call_data.get("call_id"),
                                auth_id=config.PLIVO_AUTH_ID, auth_token=config.PLIVO_AUTH_TOKEN,
                                params=PlivoFrameSerializer.InputParams(auto_hang_up=hang_up_by_api))


async def run_call(websocket, provider: str, call_data: dict, session: CallSession):
    exotel = provider == "exotel"
    transport = FastAPIWebsocketTransport(websocket, FastAPIWebsocketParams(
        audio_in_enabled=True, audio_out_enabled=True, add_wav_header=False,
        audio_out_10ms_chunks=EXOTEL_OUT["chunks_10ms"] if exotel else 4,
        audio_in_filter=RNNoiseFilter() if config.NOISE_FILTER else None,
        serializer=serializer_for(provider, call_data)))
    stt, tts = services.make_stt(session), services.make_tts(session)
    # The system prompt is only the RULES, the same on every call; the tools follow it in the model's template.
    # What's particular to this call (time, status, caller ID, contact) comes as the first message after them.
    # A local LLM (Ollama) caches the identical start: the first answer measured 2.6 s with the call's facts
    # inside the system prompt (the cache broke right there, before the tools).
    llm = services.make_llm(system_instruction=agent.RULES)
    agent.register_tools(llm, session)
    context = LLMContext(messages=[{"role": "system", "content": agent.this_call(session.route)}],
                         tools=agent.TOOLS)
    turns = LLMContextAggregatorPair(context, user_params=LLMUserAggregatorParams(
        vad_analyzer=SileroVADAnalyzer(params=VAD),        # silence: session.watch_silence, not user_idle_timeout
        user_turn_strategies=UserTurnStrategies(start=[MenuAnswerStart(session, min_words=BARGE_IN_WORDS)])))
    bridge, recorder = OwnerBridge(), AudioBufferProcessor(num_channels=2)
    session.bridge = bridge

    pipeline = Pipeline([transport.input(), bridge, stt, LiveTap(session), turns.user(), VoiceActivity(session), LanguageMenu(session),
                         NumberPatience(), QuickGoodbye(session),
                         ReplyLanguage(session),
                         llm, Filler(session), tts,
                         TinaMute(bridge), transport.output(), recorder, turns.assistant()])
    # How long the caller waits: from the end of their sentence to Tina's first sound, part by part
    latency = UserBotLatencyObserver()
    worker = PipelineWorker(pipeline, params=PipelineParams(
        audio_in_sample_rate=RATE, audio_out_sample_rate=EXOTEL_OUT["rate"] if exotel else RATE, enable_metrics=True),
                            observers=[latency], idle_timeout_secs=config.MAX_CALL_SECONDS + 60)
    session.worker = worker

    @transport.event_handler("on_client_connected")
    async def on_connected(transport, client):
        if config.RECORD_CALLS:
            await recorder.start_recording()
        asyncio.create_task(session.watch_silence(IDLE_SECONDS))
        disclosure, rest = agent.greeting(session.route)
        # The disclosure can't be interrupted, but Tina hears the caller during it (unlike muting them, which
        # throws their words away): "Hi, this is Rahul, is Amit there?" is answered right after it.
        await worker.queue_frames(spoken(disclosure, interruptible=False) + spoken(rest))

    @transport.event_handler("on_client_disconnected")
    async def on_disconnected(transport, client):
        session.caller_hung_up()
        await worker.cancel()

    @turns.user().event_handler("on_user_turn_stopped")
    async def on_caller_turn(aggregator, strategy, message):
        await session.add("caller", message.content)

    @turns.assistant().event_handler("on_assistant_turn_stopped")
    async def on_tina_turn(aggregator, message):
        await session.add("tina", message.content, interrupted=message.interrupted)
        if session.close_after_reply and not session.ended and message.content:
            await session.end("done")           # the recap is said; the caller had already said bye

    waited: list[float] = []

    @latency.event_handler("on_latency_measured")          # the caller's VAD went silent -> Tina's first sound
    async def on_waited(observer, seconds):
        waited.append(seconds)

    @latency.event_handler("on_latency_breakdown")         # comes right after, with the parts (when it can tell)
    async def on_latency(observer, breakdown):
        if waited:
            parts = list(breakdown.turn_contribution_lines()) \
                if breakdown.measured_from is MeasuredFrom.USER_SILENCE else []
            await session.latency(waited.pop(), parts)

    @recorder.event_handler("on_audio_data")
    async def on_audio(buffer, audio, sample_rate, num_channels):
        session.save_recording(audio, sample_rate, num_channels)

    logger.info(f"📞 call {session.id} from {session.number} ({session.route.label}) via {provider}: "
                f"{services.describe()}")
    runner = WorkerRunner(handle_sigint=False)
    await runner.add_workers(worker)
    await runner.run()
