"""A scripted caller on a pretend Plivo line, for testing without a human (and without a real number).

It does what the browser phone (web/phone.html) does: POST /answer, open the <Stream>, send "start", then one
media message every 20 ms (the caller's current line as μ-law 8 kHz, or silence), play what comes back in real
time, answer clearAudio and checkpoints. And it acts as the PERSON: says the next line once Tina has answered
(at least `answer` s of her voice since they stopped) and gone quiet for `pause` s; hangs up `give_up` s
after the last line if Tina hasn't.

Caller speech: macOS `say` voices (Aman = Indian English, Lekha = Hindi), made once and cached.
"""

import asyncio
import audioop                      # stdlib (Python 3.12): μ-law and mixing for the test phone
import base64
import hashlib
import json
import subprocess
import time
import uuid
import wave
import xml.etree.ElementTree as ET
from collections import deque
from pathlib import Path

import httpx
import websockets

RATE, PACKET = 8000, 160            # 20 ms of μ-law
SILENCE = b"\xff" * PACKET
PCM_SILENCE = b"\x00" * (2 * PACKET)    # the same 20 ms as 16-bit PCM
CACHE = Path(__file__).parent / ".voices"


def has_devanagari(text: str) -> bool:
    return any("ऀ" <= c <= "ॿ" for c in text)


def say_pcm(text: str, voice: str) -> bytes:
    """`text` spoken by a macOS voice, as 16-bit PCM at 8 kHz (cached)."""
    path = CACHE / f"{hashlib.md5(f'{voice}:{text}'.encode()).hexdigest()[:12]}.wav"
    if not path.exists():
        CACHE.mkdir(exist_ok=True)
        txt = path.with_suffix(".txt")
        txt.write_text(text, encoding="utf-8")
        subprocess.run(["say", "-v", voice, "-f", str(txt), "-o", str(path), f"--data-format=LEI16@{RATE}"],
                       check=True, capture_output=True)
        txt.unlink()
    try:
        with wave.open(str(path)) as w:
            return w.readframes(w.getnframes())
    except (EOFError, wave.Error):            # a clip half-written when a run was cut off: make it again
        path.unlink(missing_ok=True)
        return say_pcm(text, voice)


async def speech(text: str) -> bytes:
    """What the caller says, as 16-bit PCM at 8 kHz (+0.2 s of silence). A path to a .wav = a REAL recording
    (tests/real_voice/: Amit's own voice from a call), at its real level."""
    if text.endswith(".wav"):
        with wave.open(text) as w:
            pcm, rate, ch = w.readframes(w.getnframes()), w.getframerate(), w.getnchannels()
        if ch == 2:
            pcm = audioop.tomono(pcm, 2, 1, 0)
        return audioop.ratecv(pcm, 2, 1, rate, RATE, None)[0] + PCM_SILENCE * 10
    return say_pcm(text, "Lekha" if has_devanagari(text) else "Aman") + PCM_SILENCE * 10


BABBLE = ["So I told him the meeting was moved to Thursday, and he said fine.",
          "Can you pass me the remote? The match is starting in five minutes.",
          "We should order food, I'm hungry, what do you want tonight?",
          "Did you see the traffic today? It took me an hour to get home."]


def noisy_room(seconds: float = 120, voices_gain: float = 0.25, hiss: float = 300) -> bytes:
    """Background of a busy room, looped: two other people talking nearby (quieter than the caller) + hiss."""
    import random
    rnd = random.Random(7)
    talk = b"".join(say_pcm(t, v) + PCM_SILENCE * rnd.randint(5, 40)
                    for t, v in zip(BABBLE * 4, ["Samantha", "Daniel", "Rishi", "Karen"] * 4))
    talk = audioop.mul(talk, 2, voices_gain)
    other = audioop.mul(talk[len(talk) // 3:] + talk[:len(talk) // 3], 2, 0.7)    # a second, overlapping talker
    n = int(seconds * RATE) * 2
    loop = lambda b: (b * (n // len(b) + 1))[:n]                                     # noqa: E731
    noise = b"".join(rnd.randint(-int(hiss), int(hiss)).to_bytes(2, "little", signed=True) for _ in range(n // 2))
    return audioop.add(audioop.add(loop(talk), loop(other), 2), noise, 2)


async def call(base: str, lines: list[str], caller_id: str, pause: float = 1.5, answer: float = 1.2,
               give_up: float = 12.0, max_seconds: float = 180, record: Path | None = None,
               next_line=None, background: bytes | None = None, provider: str = "plivo",
               stream_key: str = "", start_at: float | None = None) -> dict:
    """One call. Returns {"rejected", "hung_up_by", "seconds", "lines_said", "log", "media_sizes"}.

    provider: "plivo" (webhook /answer first, then a stream of μ-law) or "exotel" (no webhook: the Voicebot
    applet opens wss://.../ws?key=... directly, audio is 16-bit PCM). media_sizes: the size in bytes of every
    audio message Tina sent (Exotel needs >= 3,200 and multiples of 320).
    next_line: an LLM-played caller instead of fixed `lines`: `await next_line()` returns what to say next
    (it knows what Tina said), or None to hang up. Asked in the background: the 20 ms clock never stops.
    background: 16-bit PCM (noisy_room()) mixed into everything the caller's phone sends, all the time.
    start_at: say the first line this many seconds after connecting, even while Tina is talking (talking over
    her greeting)."""
    call_id, stream_id = str(uuid.uuid4()), str(uuid.uuid4())
    exotel = provider == "exotel"
    if exotel:
        url = f"{base.replace('http', 'ws', 1)}/ws?key={stream_key}"
        start = {"event": "start", "sequence_number": 1, "stream_sid": stream_id, "start": {
            "stream_sid": stream_id, "call_sid": call_id, "account_sid": "test_account", "from": caller_id,
            "to": "08000000000", "custom_parameters": {},
            "media_format": {"encoding": "raw/slin", "sample_rate": "8000", "bit_rate": "128kbps"}}}
    else:
        async with httpx.AsyncClient() as http:
            r = await http.post(f"{base}/answer", data={"CallUUID": call_id, "From": caller_id,
                                                        "To": "+918000000000", "Direction": "inbound"})
        stream = ET.fromstring(r.text).find("Stream")
        if stream is None:
            return {"rejected": True, "xml": r.text, "hung_up_by": "server", "lines_said": 0, "log": [],
                    "media_sizes": []}
        url = stream.text.strip()
        start = {"event": "start", "sequenceNumber": 1, "start": {
            "callId": call_id, "streamId": stream_id, "accountId": "MA_TEST", "tracks": ["inbound"],
            "mediaFormat": {"encoding": "audio/x-mulaw", "sampleRate": RATE}}}
    clips = [await speech(t) for t in lines]

    FRAME = 2 * PACKET                # 20 ms of 16-bit PCM: everything inside is PCM, μ-law only on the wire
    playing: deque = deque()          # Tina's audio not played yet: PCM bytes, or ("mark", name)
    sent, heard, log, sizes = [], [], [], []
    state = {"closed": False, "by": None, "answered": 0.0, "started": time.monotonic()}

    def now() -> float:
        return round(time.monotonic() - state["started"], 1)

    def media(pcm: bytes, seq: int) -> str:
        if exotel:
            return json.dumps({"event": "media", "sequence_number": seq, "stream_sid": stream_id, "media": {
                "chunk": seq, "timestamp": str(seq * 20), "payload": base64.b64encode(pcm).decode()}})
        return json.dumps({"event": "media", "sequenceNumber": seq, "streamId": stream_id, "media": {
            "track": "inbound", "timestamp": str(int(time.time() * 1000)), "chunk": seq,
            "payload": base64.b64encode(audioop.lin2ulaw(pcm, 2)).decode()}})

    def played(name: str) -> str:
        if exotel:
            return json.dumps({"event": "mark", "stream_sid": stream_id, "mark": {"name": name}})
        return json.dumps({"event": "playedStream", "streamId": stream_id, "name": name})

    async with websockets.connect(url) as ws:
        if exotel:
            await ws.send(json.dumps({"event": "connected"}))
        await ws.send(json.dumps(start))

        async def receive():
            try:
                async for raw in ws:
                    m = json.loads(raw)
                    if m["event"] in ("playAudio", "media"):            # Plivo / Exotel: Tina's voice
                        audio = base64.b64decode(m["media"]["payload"])
                        sizes.append(len(audio))
                        playing.append(audio if exotel else audioop.ulaw2lin(audio, 2))
                    elif m["event"] in ("clearAudio", "clear"):         # she was interrupted
                        playing.clear()
                        state["answered"] = 0.0          # cut off: it doesn't count as her answer
                        log.append((now(), "clear"))
                        if not exotel:
                            await ws.send(json.dumps({"event": "clearedAudio", "streamId": stream_id}))
                    elif m["event"] in ("checkpoint", "mark"):
                        playing.append(("mark", m.get("name") or m.get("mark", {}).get("name")))
            except websockets.ConnectionClosed:
                pass
            state["closed"], state["by"] = True, state["by"] or "Tina"

        receiver = asyncio.create_task(receive())
        talking, said, quiet, seq = b"", 0, 0.0, 1
        thinking: asyncio.Task | None = None      # the LLM caller deciding what to say
        tick_at = time.monotonic()
        try:
            while not state["closed"] and now() < max_seconds:
                pcm, talking = (talking[:FRAME].ljust(FRAME, b"\x00"), talking[FRAME:]) if talking \
                    else (PCM_SILENCE, b"")
                if background:
                    at = (seq * FRAME) % (len(background) - FRAME)
                    pcm = audioop.add(pcm, background[at:at + FRAME], 2)
                seq += 1
                try:
                    await ws.send(media(pcm, seq))
                except websockets.ConnectionClosed:
                    break                          # Tina hung up
                sent.append(pcm)
                out = bytearray()                  # what the caller hears in these 20 ms
                while len(out) < FRAME and playing:
                    item = playing[0]
                    if isinstance(item, tuple):
                        playing.popleft()
                        try:
                            await ws.send(played(item[1]))
                        except websockets.ConnectionClosed:
                            pass
                        continue
                    take = item[:FRAME - len(out)]
                    out += take
                    playing[0] = item[len(take):]
                    if not playing[0]:
                        playing.popleft()
                heard.append(bytes(out).ljust(FRAME, b"\x00"))
                quiet = 0.0 if out or talking else quiet + 0.02     # silence AFTER the caller stopped
                if out and not talking:
                    state["answered"] += 0.02
                turn = not talking and ((state["answered"] >= answer and quiet >= pause) or quiet >= give_up)
                if start_at is not None and said == 0 and not talking:
                    turn = now() >= start_at          # the first line comes at a fixed moment
                if next_line and turn and thinking is None:
                    thinking = asyncio.create_task(next_line())
                if thinking is not None and thinking.done():
                    text, thinking = thinking.result(), None
                    if text is None:
                        log.append((now(), "caller hangs up"))
                        state["by"] = "caller"
                        break
                    talking = await speech(text)
                    log.append((now(), f"caller: {text}"))
                    said, state["answered"] = said + 1, 0.0
                elif not next_line and turn and said < len(clips):
                    talking = clips[said]
                    log.append((now(), f"caller: {lines[said]}"))
                    said, state["answered"] = said + 1, 0.0
                elif not next_line and not talking and said == len(clips) and quiet >= give_up:
                    log.append((now(), "caller hangs up"))
                    state["by"] = "caller"
                    break
                tick_at += 0.02
                await asyncio.sleep(max(0.0, tick_at - time.monotonic()))
        finally:
            if not state["closed"]:
                await ws.close()
            await receiver
    if record:
        record.parent.mkdir(parents=True, exist_ok=True)
        caller, tina = b"".join(sent), b"".join(heard)
        n = min(len(caller), len(tina))
        with wave.open(str(record), "wb") as w:                  # left: caller, right: what the caller heard
            w.setnchannels(2), w.setsampwidth(2), w.setframerate(RATE)
            w.writeframes(audioop.add(audioop.tostereo(caller[:n], 2, 1, 0), audioop.tostereo(tina[:n], 2, 0, 1), 2))
    return {"rejected": False, "hung_up_by": state["by"], "seconds": now(), "lines_said": said, "log": log,
            "media_sizes": sizes}
