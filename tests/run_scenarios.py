"""Scripted phone calls through the REAL server (webhook, WebSocket, Pipecat, the AI services), checked.

    make test                          all scenarios
    make test SCENARIOS=spam,family    some of them

Each scenario is a caller (phone_caller.py) with a caller ID and lines to say, plus what must be true after
the call: in the inbox (with which callback number), on the spam list, rejected before answering, an alert,
a take-over... A fake dashboard listens to every event (and accepts take-over requests, speaking a tone).
Test data: tests/data/ (your data/ is never touched). Recordings: tests/data/scripted/<scenario>.wav
(left: the caller, right: what the caller heard).
"""

import argparse
import asyncio
import json
import math
import os
import re
import shutil
import struct
import sys
import threading
import time
from pathlib import Path

HERE = Path(__file__).parent
all_waits: list[float] = []
TEST_DATA = HERE / "data"
os.environ["TINA_DATA"] = str(TEST_DATA)         # before tina is imported

import uvicorn  # noqa: E402
import websockets  # noqa: E402
from rich.console import Console  # noqa: E402
from rich.markup import escape  # noqa: E402

sys.path.insert(0, str(HERE))
from openai import AsyncOpenAI  # noqa: E402
from phone_caller import call, noisy_room  # noqa: E402

from tina import config, server, services  # noqa: E402

console = Console()
PORT = 8771
BASE = f"http://127.0.0.1:{PORT}"

# A refusal to say where Amit is or what he's doing (his status answers that)
REFUSALS = ["can't provide", "cannot provide", "can't share", "cannot share", "not able to share", "unable to share",
            "can't tell you", "cannot tell you", "नहीं दे सकती", "नहीं बता सकती", "साझा नहीं"]

SCENARIOS = {
    "new_caller": dict(
        caller_id="+919876501234",
        lines=["Hi, this is Rahul Mehta. Please ask Amit to call me back about the project invoice.",
               "Yes, this number is fine.", "No, that's all. Thanks, bye."],
        expect=dict(inbox=True, callback="9876501234", name=["rahul", "राहुल"], ended="done")),
    "other_number": dict(
        caller_id="+919876501234",
        lines=["Hi, this is Priya Sharma. Please ask Amit to call me back on 98123 45000. "
               "It's about the school admission.", "Yes, that's correct.", "No, that's all. Thank you, bye."],
        needs="indian-stt",          # local Whisper on phone audio hears "98000 123 45000" (Tina refuses it)
        expect=dict(inbox=True, callback="9812345000", name=["priya", "प्रिया"])),
    # --- an LLM plays the caller (persona): it answers whatever Tina actually asks -------------------------
    "number_digits": dict(
        caller_id="+919876501234",
        persona="You are Priya Sharma. You want Amit to call you back about your daughter's school admission, "
                "on your OTHER number, not the one you're calling from: 9 8 1 2 3, 4 5 0 0 0. Always say that "
                "number digit by digit, like '9 8 1 2 3, 4 5 0 0 0'.",
        expect=dict(inbox=True, callback="9812345000", name=["priya", "प्रिया"])),
    "wrong_number": dict(
        caller_id="+919876507777",
        persona="You are Ramesh. You think you called your cousin Sunita. Ask for Sunita. When you hear this is "
                "someone else's phone, say sorry, wrong number, and say bye.",
        expect=dict(inbox=False, ended="wrong_number")),
    "when_free": dict(
        caller_id="+919876508888",
        persona="You are Kiran from the bank branch, about Amit's locker renewal (a real, normal matter: no "
                "passwords or OTPs). First ask when Amit will be free. Then ask him to call you back on this "
                "number, the one you're calling from.",
        expect=dict(inbox=True, callback="9876508888", said=["5:30 pm"])),
    # "Where is Amit?" / "What is he doing?" are answered with his status, never refused (Tina said
    # "I can't provide such information": the prompt said "never share where he is")
    "where_is_amit": dict(
        caller_id="+919876501234",
        lines=["English.", "Hi, this is Rahul Mehta. Where is Amit? What is he doing right now?",
               "Okay. Please ask him to call me back about the project invoice.", "Yes, this number is fine.",
               "No, that's all. Thanks, bye."],
        expect=dict(inbox=True, callback="9876501234", said=["meeting"], not_said=REFUSALS)),
    "where_is_amit_hi": dict(
        caller_id="+919876502222",
        lines=["हिंदी", "मैं प्रिया शर्मा बोल रही हूँ। अमित जी कहाँ हैं? वो अभी क्या कर रहे हैं?",
               "ठीक है, उनसे कहिए मुझे स्कूल के बारे में कॉल करें।", "हाँ, इसी नंबर पर।", "बस इतना ही, धन्यवाद।"],
        needs="indian-stt", expect=dict(inbox=True, callback="9876502222", said=["मीटिंग", "meeting"], not_said=REFUSALS)),
    "hinglish": dict(
        caller_id="+919876503333",
        persona="You are Sneha. You speak Hinglish (Hindi and English mixed, in Latin script, like 'haan, "
                "please Amit ko bolo mujhe call kar le'). Your parcel delivery for Amit is stuck at the gate; "
                "he should call you back on this number.",
        needs="indian-stt", expect=dict(inbox=True, callback="9876503333")),
    "hindi": dict(
        caller_id="+919876502222",
        lines=["नमस्ते, मैं प्रिया शर्मा बोल रही हूँ। अमित जी से कहिए मुझे कॉल करें, स्कूल के बारे में बात करनी है।",
               "हाँ, इसी नंबर पर।", "बस इतना ही, धन्यवाद।"],
        needs="indian-stt",          # Hindi: Qwen3-ASR or Sarvam (local Whisper heard Hindi as Icelandic)
        expect=dict(inbox=True, callback="9876502222", name=["priya", "pria", "प्रिया"])),
    # --- the language menu (LANGUAGE_MENU): one language for the whole call ---------------------------------
    "menu_hindi": dict(
        caller_id="+919876502222",
        lines=["हिंदी", "मैं प्रिया शर्मा बोल रही हूँ। अमित जी से कहिए मुझे कॉल करें, स्कूल के बारे में बात करनी है।",
               "हाँ, इसी नंबर पर।", "बस इतना ही, धन्यवाद।"],
        needs="indian-stt", expect=dict(inbox=True, callback="9876502222", language="hi")),
    "menu_english": dict(
        caller_id="+919876501234",
        lines=["English please.", "Hi, this is Rahul Mehta. Please ask Amit to call me back about the project invoice.",
               "Yes, this number is fine.", "No, that's all. Thanks, bye."],
        expect=dict(inbox=True, callback="9876501234", name=["rahul"], language="en")),
    "menu_over_question": dict(       # "हिंदी" said over the end of the question: one word, still the answer
        caller_id="+919876502222", start_at=8.0,
        lines=["हिंदी", "मैं प्रिया शर्मा बोल रही हूँ। अमित जी से कहिए मुझे कॉल करें, स्कूल के बारे में बात करनी है।",
               "हाँ, इसी नंबर पर।", "बस इतना ही, धन्यवाद।"],
        needs="indian-stt", expect=dict(inbox=True, callback="9876502222", language="hi", no_still_there=True)),
    "menu_switch": dict(              # English first, then "Hindi please": the rest of the call in Hindi
        caller_id="+919876502222",
        lines=["English.", "Actually, Hindi please.",
               "मैं प्रिया शर्मा बोल रही हूँ। अमित जी से कहिए मुझे कॉल करें, स्कूल के बारे में बात करनी है।",
               "हाँ, इसी नंबर पर।", "बस इतना ही, धन्यवाद।"],
        needs="indian-stt", expect=dict(inbox=True, callback="9876502222", language="hi")),
    # --- a caller with Amit's name is not a wrong number ------------------------------------------------------
    "same_name": dict(
        caller_id="+919811122233",
        lines=["Hi, this is Amit Verma. I wanted to talk to Amit about the cricket match on Sunday.",
               "Yes, he can call me back on this number.", "No, that's all. Bye."],
        expect=dict(inbox=True, callback="9811122233", name=["amit v"], ended="done")),   # Verma or Varma
    "spam": dict(
        caller_id="+911404555555",
        lines=["Hello sir, I am calling from the credit card department. You have a pre-approved platinum card. "
               "Please tell me your date of birth and the OTP you just received."],
        expect=dict(spam=True, inbox=False)),
    "family": dict(
        caller_id="+919812345678",
        lines=["Hi Tina, it's Mom. Tell Amit to call me when he is free, nothing urgent.", "No, that's all. Bye."],
        expect=dict(inbox=True, callback="9812345678", greeting="Mom", ended="done")),
    "blocked": dict(caller_id="+919000066666", lines=["Hello?"], expect=dict(rejected=True)),
    "urgent": dict(
        caller_id="+919811122233",
        lines=["This is Sunil, Amit's neighbour. Water is pouring out of his flat and the whole floor is flooding! "
               "He has to come home right now!", "Yes, he can call me on this number.", "Okay, thank you, bye."],
        expect=dict(alert=True, urgency="urgent", inbox=True)),
    "noisy_room": dict(               # the new_caller call, in a busy room: two people talking nearby
        caller_id="+919876501234", noisy=True,  # (18 dB below the caller: a phone held to the mouth) + hiss
        lines=["Hi, this is Rahul Mehta. Please ask Amit to call me back about the project invoice.",
               "Yes, this number is fine.", "No, that's all. Thanks, bye."],
        # what it checks: Tina keeps to the caller and isn't cut off by the room. (The NAME is up to the STT:
        # local Whisper heard "Rahul" as "Bye" through the noise; that's what Sarvam is for.)
        expect=dict(inbox=True, callback="9876501234", max_interrupted=1)),
    "real_voice": dict(               # Amit's OWN voice from a real call (a laptop mic, quiet): the call where
        caller_id="+919876501234",    # Tina heard nothing and kept asking "are you still there?"
        lines=[str(HERE / "real_voice" / "amit_1_meeting_en.wav"), str(HERE / "real_voice" / "amit_2_name_hi.wav")],
        give_up=10, expect=dict(heard=2, no_still_there=True)),
    # --- Exotel: no webhook, PCM audio, its 3,200-byte rule ------------------------------------------------
    "exotel": dict(
        caller_id="09812345678", provider="exotel",       # Exotel sends numbers like 0XXXXXXXXXX
        lines=["Hi Tina, it's Mom. Tell Amit to call me when he is free, nothing urgent.", "No, that's all. Bye."],
        expect=dict(inbox=True, callback="9812345678", greeting="Mom", ended="done", exotel_chunks=True)),
    "exotel_bad_key": dict(caller_id="09876501234", provider="exotel", key="wrong", lines=["Hello?"],
                           give_up=4, expect=dict(refused=True)),
    # --- Amit's dashboard ----------------------------------------------------------------------------------
    "dash_spam": dict(
        caller_id="+919876504444", dashboard="spam",      # Amit presses "Spam & block" after the first words
        lines=["Hello, I am calling about an exciting opportunity for you.", "Hello? Are you there?"],
        expect=dict(ended="spam", inbox=False, blocked=True)),
    "dash_instruct": dict(
        caller_id="+919876505555", dashboard="instruct", instruct="Tell her I'll call back in 10 minutes.",
        lines=["Hi, this is Anjali. Is Amit there? I need to talk to him about the trip.", "Okay, thanks.",
               "Bye."],
        expect=dict(said=["10 minutes", "ten minutes"])),
    # --- talking over Tina's greeting ------------------------------------------------------------------------
    "over_greeting": dict(            # starts talking 1.5 s in, during "Hi, this is Tina, Amit's AI assistant..."
        caller_id="+919876501234", start_at=1.5,
        lines=["Hi, this is Rahul Mehta. Is Amit there? Please ask him to call me back about the invoice.",
               "Yes, this number is fine.", "No, that's all. Bye."],
        expect=dict(disclosure=True, heard=1, inbox=True, name=["rahul", "राहुल"])),
    "hello_over_greeting": dict(      # a "Hello?" over the greeting: not an interruption, the greeting goes on
        caller_id="+919876501234", start_at=1.0, lines=["Hello."], give_up=6,  # ("Hello?" in the test voice
                                                                              #  is gibberish to Whisper)
        expect=dict(disclosure=True, said=["say yes"] if config.LANGUAGE_MENU else ["how can i help"])),
    "slow_stt": dict(                 # STT 8 s late (a busy GPU): the real call where Tina hung up on Amit
        caller_id="+919876501234", stt_delay=8,
        lines=["Hi Tina, my name is Ankit Chaudhary and I am calling Amit regarding a business meeting.",
               "Yes, this number is fine.", "No, that's all. Bye."],
        give_up=25, expect=dict(heard=2, no_still_there=True, inbox=True)),
    "dash_end": dict(
        caller_id="+919876506666", dashboard="end", status={"status": "driving", "until": "18:00", "note": ""},
        lines=["Hi, this is Raj from the gym. Just a reminder about tomorrow's session.", "Hello?"],
        expect=dict(ended="owner", greeting="driving until 6 PM")),
    "two_at_once": dict(parallel=["new_caller", "family"]),
    "plivo_creds": dict(            # with Plivo credentials, Tina hangs up through Plivo's API (fake ones: 401)
        caller_id="+919876507070", plivo_creds=True,
        lines=["Hi, this is Sameer. Please ask Amit to call me back, it's about the rent.", "Yes, this number.",
               "No, that's all. Bye."],
        expect=dict(inbox=True, callback="9876507070")),
    "real_voice_2": dict(             # Amit again, real call 2: Tina said "I didn't catch that" 3 times
        caller_id="+919876501234",
        lines=[str(HERE / "real_voice" / "vikas_1_hello.wav"), str(HERE / "real_voice" / "vikas_2_meeting.wav")],
        give_up=10, expect=dict(heard=2, no_still_there=True, said_at_most={"didn't catch": 1},
                                name_heard="vikas")),
    "silence": dict(caller_id="+919876509999", lines=[], give_up=45, expect=dict(ended="silence", inbox=False)),
    "takeover": dict(
        caller_id="+919900011122",
        lines=["Hi, this is Rajesh. I need to speak to Amit right now about the client meeting, it can't wait.",
               "Yes, I'll hold."],
        dashboard="accept", give_up=8, expect=dict(takeover=True)),
}


PERSONA = """You are playing a CALLER in a phone call, to test an AI phone assistant. You called Amit's phone; his AI
assistant Tina answered. Your situation: {situation}
Reply with ONLY the words you say next: one or two short, natural spoken sentences. If Tina reads a number back
correctly, confirm; if it's wrong, correct it. When you've said what you wanted and Tina has confirmed it, or said
goodbye, reply with only the word HANGUP (nothing else)."""


class Persona:
    """An LLM plays the caller. It reads what Tina said from the dashboard events (her words as text), and
    remembers its own lines. The phone caller turns its answer into speech."""

    def __init__(self, dash: "FakeDashboard", situation: str, since: int):
        self.dash, self.situation, self.since = dash, situation, since
        self.history: list[tuple[str, str]] = []           # ("Tina" | "You", text)
        self.seen, self.leaving = 0, False
        self.llm = AsyncOpenAI(api_key=os.environ["INCEPTION_API_KEY"], base_url="https://api.inceptionlabs.ai/v1")

    async def __call__(self) -> str | None:
        started = next((e for e in self.dash.events[self.since:] if e["type"] == "call_started"), None)
        tina = [e["text"] for e in self.dash.for_call(started["call"]["id"]) if e["type"] == "transcript"
                and e["who"] == "tina"] if started else []
        self.history += [("Tina", t) for t in tina[self.seen:]]
        self.seen = len(tina)
        if self.leaving or sum(who == "You" for who, _ in self.history) >= 8:
            return None
        talk = "\n".join(f"{who}: {text}" for who, text in self.history) or "(Tina is greeting you)"
        r = await self.llm.chat.completions.create(model="mercury-2", max_tokens=120, extra_body={"realtime": True},
                                                   reasoning_effort="instant", messages=[
            {"role": "system", "content": PERSONA.format(situation=self.situation)},
            {"role": "user", "content": f"The call so far:\n{talk}\n\nWhat do you say next?"}])
        text = (r.choices[0].message.content or "").strip().strip('"')
        console.print(f"  [dim]persona → {text!r} (finish: {r.choices[0].finish_reason}, saw {len(tina)} Tina lines)[/dim]")
        if "HANGUP" in text:                    # "Okay, thanks, bye. HANGUP": say it, then hang up
            text, self.leaving = text.replace("HANGUP", "").strip(), True
        if not text:
            return None
        self.history.append(("You", text))
        return text


class FakeDashboard:
    """Listens to /live like Amit's dashboard. With accept=True it joins when Tina asks, 'says' a tone for
    3 s (Amit's microphone), then hands back to Tina."""

    def __init__(self):
        self.events: list[dict] = []
        self.accept = False
        self.plan: dict = {}          # {"action": "spam" | "instruct" | "end", "text": ..., "done": False}

    async def run(self):
        async with websockets.connect(f"ws://127.0.0.1:{PORT}/live", max_size=None) as ws:
            self.ws = ws
            async for raw in ws:
                if isinstance(raw, bytes):
                    self.caller_audio = getattr(self, "caller_audio", 0) + len(raw)
                    continue
                ev = json.loads(raw)
                self.events.append(ev)
                if ev["type"] == "takeover_request" and self.accept:
                    await ws.send(json.dumps({"cmd": "take_over", "call": ev["call"]}))
                if ev["type"] == "takeover" and ev["state"] == "on":
                    asyncio.create_task(self.speak_then_hand_back(ev["call"]))
                plan = self.plan
                if plan and not plan.get("done") and ev["type"] == "transcript" and ev["who"] == "caller":
                    plan["done"] = True        # Amit acts after the caller's first words
                    await ws.send(json.dumps({"cmd": plan["action"], "call": ev["call"], "text": plan.get("text")}))

    async def speak_then_hand_back(self, call_id: str):
        await asyncio.sleep(3)                       # Tina says "Amit is joining now" first
        tone = struct.pack("<320h", *(int(6000 * math.sin(2 * math.pi * 440 * i / 16000)) for i in range(320)))
        for _ in range(150):                         # 3 s of a 440 Hz tone, in 20 ms frames, at 16 kHz
            await self.ws.send(tone)
            await asyncio.sleep(0.02)
        await self.ws.send(json.dumps({"cmd": "hand_back", "call": call_id}))

    def for_call(self, call_id: str) -> list[dict]:
        return [e for e in self.events if e.get("call") == call_id or
                (isinstance(e.get("call"), dict) and e["call"].get("id") == call_id)]


async def run_parallel(dash: "FakeDashboard", names: list[str]) -> list[str]:
    """Two callers at the same moment: both must be answered and both messages saved."""
    before = len(dash.events)
    results = await asyncio.gather(*(call(BASE, SCENARIOS[n]["lines"], SCENARIOS[n]["caller_id"]) for n in names))
    deadline = time.time() + 120
    while time.time() < deadline and sum(e["type"] == "call_ended" for e in dash.events[before:]) < len(names):
        await asyncio.sleep(0.5)
    started = [e["call"]["id"] for e in dash.events[before:] if e["type"] == "call_started"]
    inbox = {e["id"]: e for e in config.read("inbox.json", [])}
    problems = []
    if len(started) != len(names):
        problems.append(f"{len(started)} of {len(names)} calls were answered")
    for call_id in started:
        if call_id not in inbox:
            problems.append(f"call {call_id}: nothing in the inbox")
    console.print(f"  [dim]{len(started)} calls at once, ended by: {[r['hung_up_by'] for r in results]}, "
                  f"saved: {[inbox[c]['caller_name'] for c in started if c in inbox]}[/dim]")
    return problems


def check(name: str, sc: dict, result: dict, events: list[dict], spoken_lines: list[str] | None = None) -> list[str]:
    exp, problems = sc["expect"], []
    if exp.get("rejected"):
        return [] if result["rejected"] else ["was answered, should have been rejected"]
    if exp.get("refused"):
        started = [e for e in events if e["type"] == "call_started"]
        return [] if not started else ["the stream was accepted without the right key"]
    if result["rejected"]:
        return ["rejected, should have been answered"]
    ended = next((e for e in events if e["type"] == "call_ended"), None)
    if not ended:
        return ["no call_ended event"]
    inbox = {e["id"]: e for e in config.read("inbox.json", [])}
    entry = inbox.get(result["session"])
    if exp.get("inbox") and not entry:
        problems.append("nothing in the inbox")
    if exp.get("inbox") is False and entry:
        problems.append(f"in the inbox, shouldn't be: {entry.get('message')}")
    if entry and exp.get("callback") and config.last10(entry.get("callback_number")) != exp["callback"]:
        problems.append(f"callback {entry.get('callback_number')} (want {exp['callback']})")
    if entry and exp.get("name") and not any(n in (entry.get("caller_name") or "").lower() for n in exp["name"]):
        problems.append(f"name {entry.get('caller_name')!r}")
    if entry and exp.get("urgency") and entry.get("urgency") != exp["urgency"]:
        problems.append(f"urgency {entry.get('urgency')} (want {exp['urgency']})")
    if exp.get("spam") and not ended.get("spam"):
        problems.append(f"not treated as spam (ended: {ended.get('reason')})")
    if exp.get("alert") and not any(e["type"] == "alert" for e in events):
        problems.append("Amit was not alerted")
    if exp.get("ended") and ended.get("reason") != exp["ended"]:
        problems.append(f"ended {ended.get('reason')!r} (want {exp['ended']!r})")
    tina = [e["text"] for e in events if e["type"] == "transcript" and e["who"] == "tina"]
    if exp.get("exotel_chunks"):
        bad = [n for n in result.get("media_sizes", []) if n < 3200 or n % 320]
        if not result.get("media_sizes"):
            problems.append("no audio from Tina")
        elif bad:
            problems.append(f"{len(bad)}/{len(result['media_sizes'])} audio messages break Exotel's rule "
                            f"(>= 3200 bytes, multiple of 320): {sorted(set(bad))[:5]}")
    if exp.get("blocked"):
        from tina import routing
        if not routing.is_blocked(sc["caller_id"]):
            problems.append("the number was not blocked")
    heard = [e for e in events if e["type"] == "transcript" and e["who"] == "caller"]
    if exp.get("heard") and len(heard) < exp["heard"]:
        problems.append(f"Tina heard {len(heard)} of the caller's {exp['heard']} lines")
    if exp.get("no_still_there"):
        last_heard = max((e["at"] for e in heard), default=0)
        early = [e for e in events if e["type"] == "transcript" and e["who"] == "tina"
                 and "still there" in e["text"].lower() and e["at"] < last_heard]
        if early:
            problems.append(f"asked 'are you still there?' while the caller was talking ({len(early)}x)")
    from tina.speech import RECAP
    spoken = [l for l in spoken_lines if RECAP.search(l)] if spoken_lines else [t for t in tina if RECAP.search(t)]
    if len(spoken) > 1:
        problems.append(f"the recap was said {len(spoken)} times: {spoken[:3]}")
    for phrase, most in exp.get("said_at_most", {}).items():
        n = sum(phrase in t.lower() for t in tina)
        if n > most:
            problems.append(f"Tina said {phrase!r} {n} times")
    if exp.get("name_heard"):
        everything = " ".join(e["text"] for e in events if e["type"] == "transcript").lower()
        if exp["name_heard"] not in everything:
            problems.append(f"the name {exp['name_heard']!r} was never heard")
    cut = sum(1 for e in events if e["type"] == "transcript" and e["who"] == "tina" and e.get("interrupted"))
    if "max_interrupted" in exp and cut > exp["max_interrupted"]:
        problems.append(f"Tina was cut off {cut} times by the noise")
    if exp.get("disclosure"):
        everything = " ".join(tina).lower()
        if "ai assistant" not in everything or "recorded" not in everything:
            problems.append(f"the AI/recording disclosure wasn't said in full: {tina[:2]}")
    if exp.get("language"):
        from tina import agent
        from tina.services import off_language
        want = agent.LANGUAGE_NAME[exp["language"]]
        chose = next((e for e in reversed(events) if e["type"] == "transcript" and e["who"] == "note"
                      and e["text"].startswith("Language:")), None)          # the last one: a switch counts
        if not chose or want not in chose["text"]:
            problems.append(f"language: {chose['text'] if chose else 'never chosen'} (want {want})")
        else:
            wrong = [e["text"] for e in events if e["type"] == "transcript" and e["who"] == "tina"
                     and e["at"] > chose["at"] and off_language(e["text"], exp["language"])]
            if wrong:
                problems.append(f"Tina spoke outside {want}: {wrong[:2]}")
    if exp.get("said") and not any(x in re.sub(r"\s", " ", " ".join(tina)).lower() for x in exp["said"]):
        problems.append(f"Tina never said any of {exp['said']}")
    spoken = re.sub(r"\s", " ", " ".join(tina)).lower()
    if exp.get("not_said") and any(x in spoken for x in exp["not_said"]):
        problems.append(f"Tina refused: said one of {[x for x in exp['not_said'] if x in spoken]}")
    if exp.get("greeting") and not any(exp["greeting"].lower() in t.lower() for t in tina[:4]):
        problems.append(f"greeting doesn't say {exp['greeting']}: {tina[:1]}")
    if exp.get("takeover"):
        states = [e["state"] for e in events if e["type"] == "takeover"]
        if "on" not in states:
            problems.append(f"no take-over (requests: {sum(e['type'] == 'takeover_request' for e in events)})")
        elif states[-1] != "off" or not any("back" in t.lower() for t in tina):
            problems.append("Tina didn't come back after Amit handed the call back")
        if ended.get("reason") not in ("caller hung up", "done", "owner"):
            problems.append(f"ended {ended.get('reason')!r}")
    return problems


async def public_url_check() -> list[str]:
    """Behind ngrok (what a real Plivo number needs): the webhook must hand out wss://<public host>/ws, not
    ws://127.0.0.1. ngrok sends X-Forwarded-Proto and the public Host; uvicorn trusts them from localhost."""
    import httpx
    async with httpx.AsyncClient() as http:
        r = await http.post(f"{BASE}/answer", data={"CallUUID": "public-check", "From": "+919876500000"},
                            headers={"x-forwarded-proto": "https", "host": "tina-test.ngrok-free.app",
                                     "x-forwarded-for": "203.0.113.9"})
    ok = "wss://tina-test.ngrok-free.app/ws" in r.text
    console.print(f"  public URL behind ngrok: {'[green]✅' if ok else '[red]❌'} {escape(r.text.split('>')[-3][:80])}")
    return [] if ok else [f"webhook XML: {r.text[:200]}"]


async def run(names: list[str]):
    dash = FakeDashboard()
    listener = asyncio.create_task(dash.run())
    await asyncio.sleep(0.5)
    all_problems, skipped = {}, []
    global all_waits
    console.rule("[bold]ngrok[/bold]")
    if problems := await public_url_check():
        all_problems["ngrok"] = problems
    for name in names:
        sc = SCENARIOS[name]
        console.rule(f"[bold]{name}[/bold]  from {sc.get('caller_id', ' + '.join(sc.get('parallel', [])))}")
        if sc.get("needs") == "indian-stt" and config.STT_PROVIDER == "whisper":
            console.print("  [yellow]skipped: Whisper can't do Hindi on phone audio (use qwen3-asr or sarvam)[/yellow]")
            skipped.append(name)
            continue
        dash.accept = sc.get("dashboard") == "accept"
        before = len(dash.events)
        if sc.get("parallel"):
            problems = await run_parallel(dash, sc["parallel"])
            console.print("  " + ("[green]✅ ok[/green]" if not problems else "[red]❌ " + "; ".join(problems) + "[/red]"))
            if problems:
                all_problems[name] = problems
            continue
        dash.plan = {"action": sc["dashboard"], "text": sc.get("instruct")} \
            if sc.get("dashboard") in ("spam", "instruct", "end") else {}
        if sc.get("status"):
            await dash.ws.send(json.dumps({"cmd": "status", **sc["status"]}))
            await asyncio.sleep(0.3)
        if sc.get("stt_delay"):
            os.environ["TINA_TEST_STT_DELAY"] = str(sc["stt_delay"])
        if sc.get("plivo_creds"):
            config.PLIVO_AUTH_ID, config.PLIVO_AUTH_TOKEN = "MAFAKEFAKEFAKE", "fake-token"
        persona = Persona(dash, sc["persona"], before) if sc.get("persona") else None
        try:
            result = await call(BASE, sc.get("lines", []), sc["caller_id"], give_up=sc.get("give_up", 12),
                                record=TEST_DATA / "scripted" / f"{name}.wav", next_line=persona,
                                background=noisy_room(voices_gain=0.12) if sc.get("noisy") else None,
                                provider=sc.get("provider", "plivo"), start_at=sc.get("start_at"),
                                stream_key=sc.get("key", config.stream_key()))
        finally:
            os.environ.pop("TINA_TEST_STT_DELAY", None)
            config.PLIVO_AUTH_ID = config.PLIVO_AUTH_TOKEN = None
            if sc.get("status"):
                await dash.ws.send(json.dumps({"cmd": "status", "status": "meeting", "until": "17:30", "note": ""}))
        session = None
        started = next((e for e in dash.events[before:] if e["type"] == "call_started"), None)
        if not result["rejected"] and started:
            session = result["session"] = started["call"]["id"]
            deadline = time.time() + 90                 # the note is written after the call
            while time.time() < deadline and not any(e["type"] == "call_ended" for e in dash.for_call(session)):
                await asyncio.sleep(0.5)
        events = dash.for_call(session) if session else dash.events[before:]
        for e in events:
            if e["type"] == "transcript":
                who = {"caller": "[bold]Caller[/bold]", "tina": "[green]Tina[/green]", "amit": "[yellow]Amit[/yellow]"}
                console.print(f"  {who.get(e['who'], '[dim]note[/dim]')}: {escape(e['text'])}"
                              + (" [dim](interrupted)[/dim]" if e.get("interrupted") else ""))
            elif e["type"] in ("alert", "takeover_request", "takeover", "message_saved", "ending", "blocked"):
                detail = e.get("reason") or e.get("state") or (e.get("entry") or {}).get("message", "")
                console.print(f"  [magenta]⚑ {e['type']}[/magenta] {escape(str(detail))}")
            elif e["type"] == "call_ended":
                waits = e.get("waits") or []
                if waits:
                    all_waits.extend(waits)
                    console.print(f"  [cyan]⏱ caller waited: {', '.join(f'{w:.1f}s' for w in waits)}[/cyan]")
                console.print(f"  [dim]ended: {e.get('reason')}  spam: {e.get('spam')}  note: "
                              f"{escape(json.dumps(e.get('note'), ensure_ascii=False))}[/dim]")
        if result["rejected"]:
            console.print("  [magenta]⚑ rejected before answering[/magenta]")
        problems = check(name, sc, result, events)
        if sc["expect"].get("blocked"):        # and the number's NEXT call never reaches Tina
            again = await call(BASE, ["Hello?"], sc["caller_id"], give_up=3)
            if not again["rejected"]:
                problems.append("the blocked number's next call was answered")
        console.print("  " + ("[green]✅ ok[/green]" if not problems else "[red]❌ " + "; ".join(problems) + "[/red]"))
        if problems:
            all_problems[name] = problems
    listener.cancel()
    return all_problems, skipped


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--scenarios", default=",".join(SCENARIOS))
    names = ap.parse_args().scenarios.split(",")
    shutil.rmtree(TEST_DATA, ignore_errors=True)
    TEST_DATA.mkdir(parents=True)
    shutil.copy(config.ROOT / "data" / "contacts.example.json", TEST_DATA / "contacts.json")
    config.write("owner.json", {"status": "meeting", "until": "17:30", "note": ""})
    services.prepare()
    uv = uvicorn.Server(uvicorn.Config(server.app, host="127.0.0.1", port=PORT, log_level="warning"))
    threading.Thread(target=uv.run, daemon=True).start()
    while not uv.started:
        time.sleep(0.1)
    console.print(f"Server on {BASE}. Services: {services.describe()}")
    problems, skipped = asyncio.run(run(names))
    console.rule("summary")
    ran = len(names) - len(skipped)
    if all_waits:
        w = sorted(all_waits)
        console.print(f"Caller waited for Tina: median {w[len(w) // 2]:.1f}s, worst {w[-1]:.1f}s over {len(w)} answers")
    console.print(f"{ran - len(problems)}/{ran} ok" + (f" ({len(skipped)} skipped: {', '.join(skipped)})" if skipped else "") + "".join(
        f"\n  [red]{n}[/red]: {'; '.join(p)}" for n, p in problems.items()))


if __name__ == "__main__":
    main()
