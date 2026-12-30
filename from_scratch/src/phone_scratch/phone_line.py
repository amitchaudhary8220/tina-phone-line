"""PhoneLine: a phone call's audio, arriving over a WebSocket, as one more step 6 Line.  (step 2)

Project 3, step 6 made Tina talk to a Line, not to a microphone:
    DeviceLine     your Mac's mic + speakers         (sounddevice gives 30 ms blocks)
    VirtualLine    a simulated call                   (a thread makes 30 ms blocks)
    PhoneLine      a phone call through a provider    (the WebSocket brings 20 ms packets)   <- this file
DuplexCall and run_duplex (VAD, end of turn, barge-in, tools, TTS) don't know which one they're talking to.

    line = PhoneLine()
    out = line.receive(packet)     # 20 ms of the caller (μ-law, 8 kHz) in -> 20 ms of Tina (μ-law) out, or None
    line.take_clear()              # True once after Tina was stopped: tell the phone to drop its queued audio

The CALLER'S PACKETS ARE THE CLOCK. A phone sends 50 packets per second, sound or silence, for the whole call.
Each one is a tick, like a sounddevice callback: what came in is handed to the VAD, and the same amount of
Tina's queued audio goes out. So she's sent at exactly the speed she's heard, and `line.played` (how much of
each sentence the caller heard, for barge-in) stays true. Sending her whole reply at once would be simpler,
but then "stop" would mean "ask the phone to throw away 5 seconds it already has".

Two conversions on the way: μ-law <-> float, and 8 kHz <-> 16 kHz (what the VAD and STT want). A resampler that
works on 20 ms pieces must remember the end of the last piece; scipy's resample_poly doesn't, and its edges
make a click every 20 ms (a 50 Hz buzz). soxr's ResampleStream keeps that state.

Echo: on a real phone, the HANDSET cancels its own speaker's echo, so what arrives here is clean. The browser
phone does the same (getUserMedia's echoCancellation). So Tina's own echo canceller is off by default.
"""

import numpy as np
import soxr

from responder.line import RATE, Line

from .mulaw import PHONE_RATE, decode, encode


class PhoneLine(Line):
    def __init__(self, aec: bool = False):
        super().__init__(aec)
        if self.aec:
            self.aec.set_stream_delay_ms(150)      # a guess: network + the phone's playback buffer
        self._up = soxr.ResampleStream(PHONE_RATE, RATE, 1, dtype="float32")
        self._down = soxr.ResampleStream(RATE, PHONE_RATE, 1, dtype="float32")
        self._clear = False
        self.recording: dict[str, list] = {"caller": [], "tina": []}      # 8 kHz, as on the line
        self.packets = {"in": 0, "out": 0}

    def receive(self, packet: bytes) -> bytes | None:
        """One tick. None = Tina is silent: nothing to send (a phone plays silence by itself)."""
        caller = decode(packet)
        out = self._tick(self._up.resample_chunk(caller))
        tina = self._down.resample_chunk(out)
        self.recording["caller"].append(caller)
        self.recording["tina"].append(tina)
        self.packets["in"] += 1
        if not np.any(out):
            return None
        self.packets["out"] += 1
        return encode(tina)

    def stop(self):
        """Tina was interrupted: her queue here is dropped (step 6), and the phone must drop ITS queue too."""
        if self.queued:
            self._clear = True
        super().stop()

    def take_clear(self) -> bool:
        clear, self._clear = self._clear, False
        return clear

    def save(self, path):
        """The call as it went over the line: left = caller, right = Tina, 8 kHz (listen: that's a phone)."""
        from responder.audio import save_wav
        caller, tina = np.concatenate(self.recording["caller"]), np.concatenate(self.recording["tina"])
        n = min(len(caller), len(tina))
        save_wav(path, np.stack([caller[:n], tina[:n]], axis=1), PHONE_RATE)
