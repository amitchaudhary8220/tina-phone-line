"""A scripted caller on a pretend phone: Plivo + the phone network + a person, in Python, so the whole path
(webhook, WebSocket, μ-law, PhoneLine, Tina) can be tested without a human.  (step 2)

It does exactly what the browser phone does:
  - POST /answer like Plivo, read the XML, open the <Stream> URL, send "start"
  - every 20 ms, one media message: the caller's current line (μ-law, 8 kHz), or silence
  - play what comes back in real time (playAudio), drop it on clearAudio, answer checkpoints when played
and the PERSON: says the next line once Tina has been quiet for `pause` s after talking, and hangs up after
the last line if she doesn't.

    result = await scripted_call("http://127.0.0.1:8766", ["Hi, is Amit there?", ...])
"""

import asyncio
import base64
import json
import time
import uuid
import xml.etree.ElementTree as ET
from collections import deque

import httpx
import numpy as np
import websockets

from responder.audio import STT_RATE, resample, save_wav
from responder.call_duplex import caller_audio

from .mulaw import PACKET, PHONE_RATE, decode, encode

TICK = PACKET / PHONE_RATE        # 20 ms


async def scripted_call(base: str, lines: list[str], caller_id: str = "+919876501234", pause: float = 1.5, answer: float = 1.2,
                        give_up: float = 10.0, max_seconds: float = 240, save: str | None = None) -> dict:
    async with httpx.AsyncClient() as http:
        r = await http.post(f"{base}/answer", data={"CallUUID": str(uuid.uuid4()), "From": caller_id,
                                                    "To": "+918000000000", "Direction": "inbound"})
    stream = ET.fromstring(r.text).find("Stream")
    if stream is None:
        return {"busy": True, "xml": r.text}
    clips = [encode(resample(caller_audio(t), STT_RATE, PHONE_RATE)) for t in lines]

    playing: deque = deque()          # Tina's audio not played yet: bytes, or ("mark", name)
    sent, heard, log = [], [], []     # (8 kHz) what the caller said / heard, and what happened when
    state = {"closed": False, "by": None, "answered": 0.0}   # answered: seconds of Tina since the caller's line
    stream_id = str(uuid.uuid4())

    async with websockets.connect(stream.text.strip()) as ws:
        await ws.send(json.dumps({"event": "start", "sequenceNumber": 1, "start": {
            "callId": str(uuid.uuid4()), "streamId": stream_id, "accountId": "MA_TEST", "tracks": ["inbound"],
            "mediaFormat": {"encoding": "audio/x-mulaw", "sampleRate": 8000}},
            "extra_headers": stream.get("extraHeaders", "")}))

        async def receive():
            try:
                async for raw in ws:
                    m = json.loads(raw)
                    if m["event"] == "playAudio":
                        playing.append(base64.b64decode(m["media"]["payload"]))
                    elif m["event"] == "clearAudio":
                        playing.clear()
                        state["answered"] = 0.0            # cut off: whatever she said doesn't count
                        log.append((t(), "clearAudio"))
                        await ws.send(json.dumps({"event": "clearedAudio", "streamId": stream_id}))
                    elif m["event"] == "checkpoint":
                        playing.append(("mark", m["name"]))
            except websockets.ConnectionClosed:
                pass
            state["closed"], state["by"] = True, state["by"] or "Tina"

        start = time.monotonic()

        def t() -> float:
            return round(time.monotonic() - start, 2)

        receiver = asyncio.create_task(receive())
        talking = None                    # the bytes left of the line being said
        next_line, quiet = 0, 0.0
        seq, tick_at = 1, time.monotonic()
        while not state["closed"] and time.monotonic() - start < max_seconds:
            # 1. what the caller's phone sends: the line being said, or silence
            if talking:
                chunk, talking = talking[:PACKET], talking[PACKET:]
                chunk = chunk.ljust(PACKET, b"\xff")
            else:
                chunk = b"\xff" * PACKET
            seq += 1
            await ws.send(json.dumps({"event": "media", "sequenceNumber": seq, "streamId": stream_id, "media": {
                "track": "inbound", "timestamp": str(int(time.time() * 1000)), "chunk": seq,
                "payload": base64.b64encode(chunk).decode()}}))
            sent.append(chunk)
            # 2. what the caller hears in these 20 ms
            out = bytearray()
            while len(out) < PACKET and playing:
                item = playing[0]
                if isinstance(item, tuple):
                    playing.popleft()
                    await ws.send(json.dumps({"event": "playedStream", "streamId": stream_id, "name": item[1]}))
                    continue
                take = item[:PACKET - len(out)]
                out += take
                if len(take) == len(item):
                    playing.popleft()
                else:
                    playing[0] = item[len(take):]
            heard.append(bytes(out).ljust(PACKET, b"\xff"))
            # 3. the person: talk when Tina has answered and gone quiet (or never answers)
            quiet = 0.0 if out else quiet + TICK
            if out and not talking:
                state["answered"] += TICK
            if not talking and next_line < len(clips) and \
                    ((state["answered"] >= answer and quiet >= pause) or quiet >= give_up):
                talking = clips[next_line]
                log.append((t(), f"caller says: {lines[next_line]}"))
                next_line, state["answered"] = next_line + 1, 0.0
            elif not talking and next_line == len(clips) and quiet >= give_up:
                log.append((t(), "caller hangs up"))
                state["by"] = "caller"
                break
            tick_at += TICK
            await asyncio.sleep(max(0.0, tick_at - time.monotonic()))
        if not state["closed"]:
            await ws.close()
        await receiver

    if save:
        n = min(len(sent), len(heard))
        save_wav(save, np.stack([decode(b"".join(sent[:n])), decode(b"".join(heard[:n]))], axis=1), PHONE_RATE)
    return {"busy": False, "hung_up_by": state["by"], "seconds": t(), "log": log, "lines_said": next_line}
