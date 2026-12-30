"""Plivo's audio-stream protocol: every message between a phone call and our server.  (step 2)

A call to a Plivo number, from the first ring to the hang-up:

  1. WEBHOOK   Plivo -> POST /answer   (form fields: CallUUID, From, To, Direction ...)  "a call came in, what now?"
               we    -> XML            <Stream bidirectional="true">wss://our-server/stream</Stream>
                                       "connect its audio to this WebSocket, both ways"
  2. STREAM    Plivo opens the WebSocket and sends JSON messages (text frames):
                 {"event": "start", "start": {"callId", "streamId", "mediaFormat": {...}}, "extra_headers": "..."}
                 {"event": "media", "media": {"payload": "<base64 μ-law, 20 ms>", ...}}   x 50 per second
                 {"event": "playedStream", "name": ...}     a checkpoint we sent has been PLAYED to the caller
                 {"event": "clearedAudio"}                  the audio we sent but not played yet is gone
               we send:
                 {"event": "playAudio", "media": {"payload": ...}}     Tina's voice (any length)
                 {"event": "clearAudio", "streamId": ...}              the caller interrupted: drop what's queued
                 {"event": "checkpoint", "streamId": ..., "name": ...} "tell me when the caller has heard up to here"
  3. HANG-UP   either side closes the WebSocket.

From https://www.plivo.com/docs/voice-agents/audio-streaming/ . Exotel and Twilio do the same with other names
(Twilio: "media", "clear", "mark"): an adapter of ~30 lines each. In JS terms: this file is the API's type
definitions, nothing more.
"""

import base64
from html import escape

CONTENT_TYPE = "audio/x-mulaw"


def answer_xml(stream_url: str, extra: dict[str, str]) -> str:
    """The webhook's answer: stream this call to us. `extra` comes back in the start message (extra_headers):
    the way to pass "who called" from the webhook to the WebSocket."""
    headers = ";".join(f"{k}={v}" for k, v in extra.items())
    return ('<?xml version="1.0" encoding="UTF-8"?>\n<Response>\n'
            f'  <Stream bidirectional="true" keepCallAlive="true" contentType="{CONTENT_TYPE};rate=8000"'
            f' extraHeaders="{escape(headers)}">{escape(stream_url)}</Stream>\n</Response>')


def busy_xml() -> str:
    """The webhook's answer when Tina is already on a call (this Mac runs one at a time)."""
    return '<?xml version="1.0" encoding="UTF-8"?>\n<Response>\n  <Hangup reason="busy"/>\n</Response>'


def parse_extra(extra_headers: str | None) -> dict[str, str]:
    """"from=+9198...;to=+9180..." -> {"from": "+9198...", "to": "+9180..."}"""
    pairs = (p.split("=", 1) for p in (extra_headers or "").split(";") if "=" in p)
    return {k.strip(): v.strip() for k, v in pairs}


def payload(message: dict) -> bytes:
    """The audio bytes inside a media message."""
    return base64.b64decode(message["media"]["payload"])


def play_audio(audio: bytes) -> dict:
    return {"event": "playAudio",
            "media": {"contentType": CONTENT_TYPE, "sampleRate": 8000, "payload": base64.b64encode(audio).decode()}}


def clear_audio(stream_id: str) -> dict:
    return {"event": "clearAudio", "streamId": stream_id}


def checkpoint(stream_id: str, name: str) -> dict:
    return {"event": "checkpoint", "streamId": stream_id, "name": name}
