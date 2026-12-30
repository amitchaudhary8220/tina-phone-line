"""One call: what it knows (caller, transcript, saved message) and everything that ACTS on it.

Three kinds of things act on a call, and all of them go through here:
  Tina's tools (agent.py)       save_message, alert, request_takeover, end
  Amit's dashboard (live.py)    take_over / hand_back, instruct ("ask what it's about"), end, spam
  the pipeline (bot.py)         add (transcript), on_idle, caller_hung_up, save_recording, finish

How code makes Tina say or do something without the LLM: frames, queued into the call's pipeline worker.
    TTSSpeakFrame("...")              she says exactly this (and it goes into the conversation history)
    LLMMessagesAppendFrame([...], run_llm=True)    a new message for the LLM, which then answers
    EndFrame()                        hang up, after everything queued before it has been said
"""

import asyncio
import datetime as dt
import json
import re
import time
import uuid
import wave

from loguru import logger
from pipecat.frames.frames import EndFrame, LLMMessagesAppendFrame, TTSSpeakFrame

from . import config, notes, routing, services
from .agent import has_devanagari
from .config import OWNER, OWNER_HI, last10
from .live import hub, log

SAY = {   # what code says, in both languages
    "bye_done": ("Thanks for calling, have a good day. Goodbye!",           # the recap was said before: once
                 "कॉल करने के लिए धन्यवाद, आपका दिन शुभ हो। नमस्ते!"),
    "bye_spam": ("{o} isn't interested, thank you. Goodbye.", "{oh} जी को इसमें रुचि नहीं है, धन्यवाद। नमस्ते।"),
    "bye_wrong_number": ("No problem, I think you have the wrong number. Goodbye!",
                         "कोई बात नहीं, शायद आपने गलत नंबर लगाया है। नमस्ते!"),
    "bye_owner": ("I have to go now. {o} will get your message. Goodbye!",
                  "अब मुझे जाना होगा। {oh} जी तक आपका संदेश पहुँच जाएगा। नमस्ते!"),
    "bye_silence": ("I can't hear anything, so I'll hang up now. Please call again. Goodbye!",
                    "मुझे कुछ सुनाई नहीं दे रहा, मैं कॉल रख रही हूँ। कृपया दोबारा कॉल करें। नमस्ते!"),
    "still_there": ("Hello? Are you still there?", "हैलो? क्या आप लाइन पर हैं?"),
    "connecting": ("{o} is joining the call now, one moment.", "{oh} जी अभी कॉल पर आ रहे हैं, एक मिनट।"),
    "back": ("I'm back. Is there anything else I can help you with?",
             "मैं वापस आ गई हूँ। क्या मैं और कुछ मदद कर सकती हूँ?"),
}
TAKEOVER_WAIT = 25              # seconds Amit has to accept "the caller asks for you"


def spoken(text: str, interruptible: bool = True) -> list[TTSSpeakFrame]:
    """One frame per sentence. A TTS that makes a whole utterance before playing any of it (local Kokoro: 13 s of
    greeting) starts much later, or times out: Pipecat dropped the greeting, and without it in the history Tina
    answered English callers in Hindi. Sentence by sentence, the first one plays after a fraction of a second."""
    frames = [TTSSpeakFrame(s) for s in re.split(r"(?<=[.!?।])\s+", text.strip()) if s]
    for f in frames:
        f.interruptible = interruptible          # False: said in full even if the caller talks over it
    return frames


class CallSession:
    def __init__(self, route: routing.Route, provider: str, call_id: str | None = None):
        self.id = call_id or uuid.uuid4().hex[:12]
        self.route, self.number, self.provider = route, route.number, provider
        self.started = time.time()
        self.transcript: list[dict] = []        # {"who": caller|tina|amit|note, "text", "at"}
        self.message: dict | None = None        # the inbox entry saved during this call
        self.unverified: set[str] = set()       # numbers saved although the caller was never heard saying them
        self.asked_which_number = False         # the caller said a number but Tina offered the caller ID
        self.close_after_reply = False          # the message was saved after the caller said bye
        self.alerted = False
        self.ended: str | None = None           # why it ended: done | spam | wrong_number | owner | silence | hung up
        self.takeover = "off"                   # off | requested | on
        self.idle = 0
        self.worker = self.bridge = None        # set by bot.py
        self.recording: str | None = None
        self.lang = "en"
        self.chosen: str | None = None           # the language the caller chose (LANGUAGE_MENU): fixed
        self.waits: list[float] = []             # seconds the caller waited for each answer
        # silence watchdog (watch_silence): based on VOICE, not on transcribed words
        self.caller_talking = self.tina_talking = self.awaiting_words = False
        self.last_sound = time.monotonic()

    # --- what the pipeline tells us ---------------------------------------------------------------------
    async def add(self, who: str, text: str, **extra):
        if not text:
            return
        if who == "caller":
            self.lang, self.idle = self.chosen or ("hi" if has_devanagari(text) else "en"), 0
            self.awaiting_words, self.last_sound = False, time.monotonic()
        item = {"who": who, "text": text, "at": round(time.time() - self.started, 1), **extra}
        self.transcript.append(item)
        await hub.publish({"type": "transcript", "call": self.id, **item})

    async def latency(self, seconds: float, parts: list[str]):
        """Pipecat's measurement: caller stopped talking -> Tina's first sound (endpointing, STT, LLM, TTS)."""
        self.waits.append(round(seconds, 2))
        logger.info(f"⏱ caller waited {seconds:.2f}s: " + " | ".join(p.strip() for p in parts))
        await hub.publish({"type": "latency", "call": self.id, "seconds": round(seconds, 2), "parts": parts})

    def caller_text(self) -> str:
        return " ".join(t["text"] for t in self.transcript if t["who"] == "caller")

    def tina_text(self) -> str:
        return " ".join(t["text"] for t in self.transcript if t["who"] == "tina")

    def line(self, key: str) -> str:
        en, hi = SAY[key]
        return (hi if self.lang == "hi" else en).format(o=OWNER, oh=OWNER_HI)

    async def say(self, key_or_text: str):
        text = self.line(key_or_text) if key_or_text in SAY else key_or_text
        await self.worker.queue_frames(spoken(text))

    def heard_voice(self, talking: bool):
        """Voice activity (Silero VAD) from the pipeline: the caller started or stopped making speech sounds."""
        self.caller_talking, self.last_sound = talking, time.monotonic()
        if not talking:
            self.awaiting_words = True               # until their words come back from STT

    def tina_voice(self, talking: bool):
        self.tina_talking, self.last_sound = talking, time.monotonic()

    async def watch_silence(self, idle: float, stt_grace: float = 10.0):
        """"Are you still there?" only after real silence: nobody talking for `idle` s. Pipecat's own idle timer
        counted from the last TRANSCRIBED words: while a caller talked and STT was slow, Tina asked "are you
        still there?" and hung up on them (a real call: their words arrived 20 s late). Words still being
        transcribed get `stt_grace` s more."""
        while not self.ended:
            await asyncio.sleep(0.5)
            now = time.monotonic()
            if self.caller_talking or self.tina_talking or self.takeover == "on":
                self.last_sound = now
                continue
            if now - self.last_sound >= idle + (stt_grace if self.awaiting_words else 0):
                self.last_sound, self.awaiting_words = now, False
                await self.on_idle()

    async def on_idle(self):
        """The caller has said nothing for a while: ask once, then hang up."""
        self.idle += 1
        if self.takeover == "on":
            return
        if self.idle == 1:
            await self.say("still_there")
        else:
            await self.end("silence")

    # --- Tina's tools ------------------------------------------------------------------------------------
    async def save_message(self, name: str, message: str, number: str | None, urgency: str, verified: bool) -> dict:
        """Into the inbox NOW, so nothing is lost if the line drops. A second save in the same call updates it."""
        entry = {"id": self.id, "at": dt.datetime.now().isoformat(timespec="seconds"), "caller_name": name,
                 "caller_id": self.number, "contact": self.route.label if self.route.contact else None,
                 "message": message, "callback_number": number, "urgency": urgency,
                 **({} if verified else {"callback_unverified": True})}
        inbox = [e for e in config.read("inbox.json", []) if e.get("id") != self.id]
        config.write("inbox.json", inbox + [entry])
        self.message = entry
        log("message saved", call=self.id, name=name, number=number)
        await hub.publish({"type": "message_saved", "call": self.id, "entry": entry})
        return entry

    async def alert(self, reason: str):
        self.alerted = True
        notes.notify(f"🚨 URGENT call from {self.route.label if self.route.contact else self.pretty_number()}",
                     reason, urgent=True)
        await self.add("note", f"Tina alerted {OWNER}: {reason}")
        await hub.publish({"type": "alert", "call": self.id, "reason": reason})

    async def request_takeover(self, reason: str):
        """The caller needs Amit himself: his dashboard rings. No answer in TAKEOVER_WAIT s: Tina carries on."""
        self.takeover = "requested"
        notes.notify(f"📞 {self.route.label} asks for you", reason or "Open the dashboard to join the call",
                     urgent=self.alerted)
        await hub.publish({"type": "takeover_request", "call": self.id, "reason": reason})

        async def no_answer():
            await asyncio.sleep(TAKEOVER_WAIT)
            if self.takeover == "requested" and not self.ended:
                await self.decline_takeover()
        asyncio.create_task(no_answer())

    async def end(self, reason: str):
        """Goodbye (code, in the caller's language), then hang up once it has been heard."""
        if self.ended:
            return
        self.ended = reason
        key = f"bye_{reason}" if f"bye_{reason}" in SAY else "bye_done"
        await self.worker.queue_frames([*spoken(self.line(key)), EndFrame()])
        await hub.publish({"type": "ending", "call": self.id, "reason": reason})

    # --- Amit's dashboard --------------------------------------------------------------------------------
    async def take_over(self):
        """Amit joins: Tina says so, then the caller hears Amit's microphone and Amit hears the caller (bot.py's
        OwnerBridge). Tina stops listening: what they say to each other is theirs, and not recorded."""
        if self.ended or self.takeover == "on":
            return
        self.takeover = "on"
        await self.say("connecting")
        self.bridge.start_after_speaking()
        await self.add("note", f"{OWNER} joined the call")
        await hub.publish({"type": "takeover", "call": self.id, "state": "on"})

    async def decline_takeover(self):
        self.takeover = "off"
        await self.instruct(f"I can't join right now. Tell the caller kindly, and take a message instead.")
        await hub.publish({"type": "takeover", "call": self.id, "state": "off"})

    async def hand_back(self):
        if self.takeover != "on" or self.ended:
            return
        self.takeover = "off"
        self.bridge.stop()
        await self.add("note", f"{OWNER} left the call, Tina is back")
        await self.worker.queue_frames([LLMMessagesAppendFrame(
            [{"role": "user", "content": f"[{OWNER}] I spoke with the caller myself; you're back on the call."}],
            run_llm=False)])
        await self.say("back")
        await hub.publish({"type": "takeover", "call": self.id, "state": "off"})

    async def instruct(self, text: str):
        """Amit, watching live: "ask what it's about", "tell her I'll call back in 10 minutes"."""
        await self.add("amit", text)
        await self.worker.queue_frames([LLMMessagesAppendFrame(
            [{"role": "user", "content": f"[{OWNER}] {text}"}], run_llm=True)])

    async def mark_spam(self):
        routing.block(self.number)
        await self.add("note", f"{OWNER} marked this caller as spam: their number is blocked")
        await self.end("spam")

    # --- the end ------------------------------------------------------------------------------------------
    def caller_hung_up(self):
        self.ended = self.ended or "caller hung up"     # (also stops watch_silence)

    def save_recording(self, audio: bytes, sample_rate: int, channels: int):
        folder = config.DATA / "calls" / self.folder_name()
        folder.mkdir(parents=True, exist_ok=True)
        with wave.open(str(folder / "recording.wav"), "wb") as w:
            w.setnchannels(channels)
            w.setsampwidth(2)
            w.setframerate(sample_rate)
            w.writeframes(audio)
        self.recording = f"calls/{self.folder_name()}/recording.wav"

    def folder_name(self) -> str:
        return f"{dt.datetime.fromtimestamp(self.started):%Y%m%d-%H%M%S}-{self.id}"

    def pretty_number(self) -> str:
        n = last10(self.number)
        return f"+91 {n[:5]} {n[5:]}" if len(n) == 10 else (self.number or "hidden number")

    async def finish(self):
        """After the call: the note, the inbox (or the spam list), Amit's notification. In the background."""
        hub.calls.pop(self.id, None)
        if not any(t["who"] == "caller" for t in self.transcript):
            await hub.publish({"type": "call_ended", "call": self.id, "note": None, "reason": self.ended})
            return
        note = None
        try:
            note = await notes.write_note(services.make_llm(), self.transcript, self.number,
                                          (self.message or {}).get("callback_number")
                                          if not (self.message or {}).get("callback_unverified") else None)
        except Exception as e:                     # noqa: BLE001 (the call must be logged anyway)
            logger.exception(f"note failed: {e}")
        # The note's category counts too: a credit-card "OTP" caller ended by silence (Tina never called it spam)
        # was noted as category "scam" with spam false, and landed in Amit's inbox.
        spam = self.ended == "spam" or bool(note and (note.spam or note.category in ("scam", "sales")))
        entry = None
        if self.ended == "wrong_number" and self.message:       # saved before Tina realised: not for Amit
            config.write("inbox.json", [e for e in config.read("inbox.json", []) if e.get("id") != self.id])
            self.message = None
        if spam:
            config.append("spam.json", {"id": self.id, "at": dt.datetime.now().isoformat(timespec="seconds"),
                                        "number": self.number, "category": note.category if note else "sales",
                                        "summary": note.summary if note else "", "recording": self.recording})
        else:
            entry = self.update_inbox(note)
        (config.DATA / "calls" / self.folder_name()).mkdir(parents=True, exist_ok=True)
        (config.DATA / "calls" / self.folder_name() / "call.json").write_text(json.dumps(
            {"id": self.id, "caller_id": self.number, "contact": self.route.contact, "ended": self.ended,
             "seconds": round(time.time() - self.started), "waits": self.waits, "transcript": self.transcript,
             "note": note.model_dump() if note else None, "inbox": entry, "spam": spam},
            indent=1, ensure_ascii=False))
        if entry and (self.message or note or self.route.group.get("notify") == "always"):
            who = entry.get("caller_name") or self.route.label
            notes.notify(f"{'🚨 ' if entry.get('urgency') == 'urgent' else ''}Call from {who}",
                         entry.get("summary") or entry.get("message", ""), urgent=entry.get("urgency") == "urgent")
        log("call over", call=self.id, ended=self.ended, spam=spam, saved=bool(entry))
        await hub.publish({"type": "call_ended", "call": self.id, "reason": self.ended, "spam": spam, "waits": self.waits,
                           "note": note.model_dump() if note else None, "entry": entry})

    def update_inbox(self, note: notes.CallNote | None) -> dict | None:
        """The message saved during the call gets the note; with nothing saved, the note BECOMES the message
        (the line dropped half-way, the caller just said "tell him Neha called"). The caller ID is the
        callback number when nobody said one: on a phone line, we know it."""
        if not self.message and (self.ended == "wrong_number" or
                                 not (note and (note.caller_name or note.callback_number or note.reason))):
            return None                          # a wrong number, or nothing to pass on
        entry = dict(self.message or {
            "id": self.id, "at": dt.datetime.now().isoformat(timespec="seconds"),
            "caller_name": (note.caller_name if note else None) or self.route.label, "caller_id": self.number,
            "contact": self.route.label if self.route.contact else None, "message": note.reason if note else "",
            "callback_number": note.callback_number if note else None,
            "urgency": note.urgency if note else "normal", "saved_after_call": True})
        if note:
            entry.update(summary=note.summary, category=note.category,
                         urgency=max(entry.get("urgency", "normal"), note.urgency,
                                     key=["low", "normal", "urgent"].index))
        if not entry.get("callback_number") and len(last10(self.number)) == 10:
            entry["callback_number"], entry["callback_from"] = last10(self.number), "caller ID"
        entry.update(recording=self.recording, seconds=round(time.time() - self.started), ended=self.ended)
        inbox = [e for e in config.read("inbox.json", []) if e.get("id") != self.id]
        config.write("inbox.json", inbox + [entry])
        return entry

    def view(self) -> dict:
        return {"id": self.id, "number": self.pretty_number(), "contact": self.route.label if self.route.contact
                else None, "group": (self.route.contact or {}).get("group"), "started": self.started,
                "transcript": self.transcript, "message": self.message, "takeover": self.takeover,
                "alerted": self.alerted, "can_take_over": bool(self.route.group.get("can_take_over"))}
