"""Settings (from .env) and the small JSON files Tina reads and writes: who she works for, his status, contacts.

    data/owner.json      Amit's status right now ("in a meeting until 5:30"): the dashboard changes it
    data/contacts.json   known callers and the rules for them (family, VIP, blocked)
    data/inbox.json      the messages Tina took             data/spam.json   calls she screened out
    data/calls/<call>/   recording.wav + call.json (transcript, note) per call
"""

import json
import os
import threading
from pathlib import Path

from dotenv import load_dotenv

ROOT = Path(__file__).resolve().parents[2]
DATA = Path(os.getenv("TINA_DATA", ROOT / "data"))      # tests use their own folder
WEB = ROOT / "web"
load_dotenv(ROOT / ".env")

OWNER = os.getenv("OWNER_NAME", "Amit")
OWNER_HI = os.getenv("OWNER_NAME_HI", "अमित")
ASSISTANT, ASSISTANT_HI = "Tina", "टीना"

# --- AI services (services.py): the defaults are open source, on this Mac --------------------------------------
STT_PROVIDER = os.getenv("STT_PROVIDER", "qwen3-asr")          # qwen3-asr | whisper | sarvam
STT_LANGUAGE = os.getenv("STT_LANGUAGE", "auto")               # auto | en | hi   (qwen3-asr)
TTS_PROVIDER = os.getenv("TTS_PROVIDER", "kokoro")             # kokoro | sarvam
SARVAM_API_KEY = os.getenv("SARVAM_API_KEY")
SARVAM_STT_MODEL = os.getenv("SARVAM_STT_MODEL", "saaras:v4")              # v4: takes keyterms (names to expect)
SARVAM_STT_MODE = os.getenv("SARVAM_STT_MODE", "transcribe")    # transcribe | codemix | translit | verbatim
SARVAM_TTS_MODEL = os.getenv("SARVAM_TTS_MODEL", "bulbul:v4-flash")        # Sarvam's low-latency model
SARVAM_VOICE = os.getenv("SARVAM_VOICE", "simran_enhi_customer")           # Indian, English+Hindi, customer service
TTS_LANGUAGE = os.getenv("TTS_LANGUAGE", "hi-IN")               # hi-IN speaks Hindi AND English (Indian accent)
# Local voices (no Sarvam key). Amit chose samples 7 (Hindi) and 8 (English): hf_alpha for both.
# Never: af_heart for Hindi (sample 1: an American voice reading Hindi, garbled) or hm_omega (sample 4).
NEVER_VOICES = {"hm_omega"}
HINDI_VOICES = {"hf_alpha", "hf_beta", "hm_psi"}


def _voice(name: str, default: str, hindi: bool) -> str:
    voice = os.getenv(name, "").strip() or default
    if voice in NEVER_VOICES or (hindi and voice not in HINDI_VOICES):
        import logging
        logging.getLogger(__name__).warning(f"{name}={voice} is not allowed for Tina: using {default}")
        return default
    return voice


KOKORO_VOICE_EN = _voice("KOKORO_VOICE_EN", _voice("KOKORO_VOICE", "hf_alpha", hindi=False), hindi=False)  # sample 8
KOKORO_VOICE_HI = _voice("KOKORO_VOICE_HI", "hf_alpha", hindi=True)                                         # sample 7
LLM_PROVIDER = os.getenv("LLM_PROVIDER", "inception")           # inception (cloud, default) | ollama (local) | anthropic | google | openai
LLM_MODEL = os.getenv("LLM_MODEL")                              # empty = the provider's default below
# Inception: instant | low | medium. Measured (first words, 4 identical requests): instant 0.48-0.60 s every time;
# low 10.2, 4.4, 1.3, 0.7 s (it sometimes thinks for seconds: 7.4 s in a test call, the caller gave up).
# On a phone call a steady 0.5 s wins; instant's slips are caught by code checks (agent.py, bot.py).
LLM_REASONING = os.getenv("LLM_REASONING", "instant")

# --- the phone provider ------------------------------------------------------------------------------------
PLIVO_AUTH_ID = os.getenv("PLIVO_AUTH_ID")          # with these two, Tina hangs up through Plivo's API;
PLIVO_AUTH_TOKEN = os.getenv("PLIVO_AUTH_TOKEN")    # without them (the browser phone), by closing the stream

# --- notifications (notes.py) ------------------------------------------------------------------------------
NTFY_TOPIC = os.getenv("NTFY_TOPIC")                # set it + install the ntfy app = notes on your phone
RECORD_CALLS = os.getenv("RECORD_CALLS", "true").lower() == "true"
NOISE_FILTER = os.getenv("NOISE_FILTER", "true").lower() == "true"     # RNNoise on the caller's audio
LANGUAGE_MENU = os.getenv("LANGUAGE_MENU", "true").lower() == "true"   # ask "English or Hindi?" first, then keep to it
MAX_CALL_SECONDS = int(os.getenv("MAX_CALL_SECONDS", "300"))

def dashboard_token() -> str:
    """The secret that opens the dashboard, the phone simulator and the recordings from OUTSIDE this Mac (once
    ngrok makes the server public). Made once, kept in data/.dashboard_token; DASHBOARD_TOKEN in .env overrides."""
    if os.getenv("DASHBOARD_TOKEN"):
        return os.environ["DASHBOARD_TOKEN"]
    path = DATA / ".dashboard_token"
    if not path.exists():
        import secrets
        DATA.mkdir(parents=True, exist_ok=True)
        path.write_text(secrets.token_urlsafe(18))
    return path.read_text().strip()


def stream_key() -> str:
    """The secret in the Exotel stream URL (wss://.../ws?key=...). Exotel has no webhook before the stream, so
    without it anyone who learns the URL could open fake calls (and spend your AI credits)."""
    if os.getenv("STREAM_KEY"):
        return os.environ["STREAM_KEY"]
    path = DATA / ".stream_key"
    if not path.exists():
        import secrets
        DATA.mkdir(parents=True, exist_ok=True)
        path.write_text(secrets.token_urlsafe(18))
    return path.read_text().strip()


_lock = threading.RLock()       # the JSON files are written from several calls and the dashboard


def read(name: str, default):
    with _lock:
        path = DATA / name
        return json.loads(path.read_text()) if path.exists() else default


def write(name: str, value):
    with _lock:
        DATA.mkdir(parents=True, exist_ok=True)
        (DATA / name).write_text(json.dumps(value, indent=2, ensure_ascii=False))


def append(name: str, entry: dict) -> dict:
    with _lock:
        write(name, read(name, []) + [entry])
    return entry


def last10(number: str | None) -> str:
    """"+91 98765-43210", "919876543210", "09876543210" -> "9876543210": how Indian numbers are compared."""
    digits = "".join(c for c in (number or "") if c.isdigit())
    return digits[-10:]
