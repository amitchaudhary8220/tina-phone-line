"""Phone audio: 8,000 samples per second, one byte each (G.711 μ-law). What a phone call sounds like.  (step 1)

Your mic gives 16,000+ float numbers per second. A phone call carries much less:

  8 kHz          8,000 samples per second. A sample rate can only hold sounds up to HALF of it (4 kHz), and the
                 phone network keeps roughly 300-3,400 Hz: enough to understand words, not enough for "s" vs
                 "f" (their energy is above 4 kHz). That's why spelling a name on the phone needs "S for Sugar".
  μ-law          each sample squeezed into ONE byte (256 levels). Not 256 even steps: steps are fine near
                 silence and coarse for loud sounds, like a logarithm, because ears work that way. 8 bits of
                 μ-law sound about as good as 13-14 bits of plain numbers.
                 8,000 bytes/s = 64 kbit/s: the size of one phone call since the 1970s. Still used today.

    payload = encode(audio_8k)        # float32 between -1 and 1  ->  bytes (one per sample)
    audio_8k = decode(payload)        # bytes  ->  float32
    phone_audio = telephone(audio)    # 16 kHz in, 16 kHz out, but sounding like it went through a phone call

Every provider (Plivo, Twilio, Exotel) streams a call like this: 160 bytes = 20 ms, base64 inside JSON.
"""

import numpy as np
from scipy.signal import butter, sosfilt

from responder.audio import STT_RATE, resample

PHONE_RATE = 8_000
PACKET = PHONE_RATE // 50          # 160 samples = 20 ms: one message on the WebSocket
BIAS, CLIP = 0x84, 32635           # from the G.711 standard: 132 is added so every value has a leading 1 bit


def encode(audio: np.ndarray) -> bytes:
    """float32 (-1..1) -> μ-law bytes. Each byte = sign (1 bit) + segment (3 bits) + step inside it (4 bits).
    The segment is "which doubling of loudness" (0 = quietest); inside it, 16 even steps."""
    x = np.clip(np.round(np.asarray(audio, np.float32) * 32768), -32768, 32767).astype(np.int32)
    sign = np.where(x < 0, 0x80, 0)
    x = np.minimum(np.abs(x), CLIP) + BIAS                  # 132 .. 32767
    segment = np.frexp(x)[1] - 8                            # position of the highest 1 bit: 0 .. 7
    step = (x >> (segment + 3)) & 0x0F                      # the 4 bits after it
    return (~(sign | (segment << 4) | step) & 0xFF).astype(np.uint8).tobytes()   # inverted, by the standard


def _decode_byte(b: int) -> int:
    b = ~b & 0xFF
    x = ((((b & 0x0F) << 3) + BIAS) << ((b & 0x70) >> 4)) - BIAS
    return -x if b & 0x80 else x


DECODE = np.array([_decode_byte(b) for b in range(256)], np.float32) / 32768    # only 256 possible bytes: a table


def decode(payload: bytes) -> np.ndarray:
    """μ-law bytes -> float32 (-1..1)."""
    return DECODE[np.frombuffer(payload, np.uint8)]


_BAND = butter(4, [300, 3400], btype="bandpass", fs=PHONE_RATE, output="sos")


def telephone(audio: np.ndarray, rate: int = STT_RATE) -> np.ndarray:
    """What a recording sounds like after a phone call: 300-3,400 Hz, 8 kHz, μ-law. Same rate back, so the
    STT engines can compare it with the original."""
    narrow = sosfilt(_BAND, resample(audio, rate, PHONE_RATE)).astype(np.float32)
    return resample(decode(encode(narrow)), PHONE_RATE, rate)
