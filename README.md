# Tina's Phone Line: a Production Voice Agent

![Python](https://img.shields.io/badge/Python-3776AB) ![Pipecat](https://img.shields.io/badge/Pipecat-5B21B6) ![React Native](https://img.shields.io/badge/React_Native-61DAFB) ![Sarvam AI](https://img.shields.io/badge/Sarvam_AI-FF6F00)

The Tina voice agent on a **real phone number**, built the way production voice agents are: on **Pipecat**, with an Indian phone provider (Plivo or Exotel) and Indian speech models (Sarvam). Plus a fully **offline Android version** of Tina that runs on the phone itself.

## Highlights

- **Call screening and spam blocking:** Tina finds out who's calling and why; sales, loan and OTP/KYC scams get a polite goodbye and never reach the inbox.
- **VIP and routing rules:** family, boss and blocked numbers each handled differently.
- **Live dashboard with take-over:** watch calls live, tell Tina what to say, or take over the call from the browser.
- **After every call:** a structured note (who, why, callback number, urgency), the recording, and a push notification; emergencies alert you during the call.
- **The model talks, code decides:** routing and safety rules live in code, not in the prompt.
- **Tested end to end:** scripted and LLM-played callers through the real server.
- **Offline Android app (`mobile/`):** Hindi speech recognition (IndicConformer via sherpa-onnx), Qwen3 1.7B in llama.cpp, on-device text-to-speech: no server, no internet.

**Tech stack:** Python · Pipecat · Plivo / Exotel · Sarvam STT + TTS · Silero VAD · Smart Turn v3 · FastAPI + WebSockets · React Native + Expo · sherpa-onnx · llama.cpp

## Part of a series

Five projects, each building on the last, from a single LLM call to a product:

| # | Project | What it adds |
|---|---|---|
| 1 | [llm-conversation-summarizer](https://github.com/amitchaudhary8220/llm-conversation-summarizer) | Structured summaries from a local LLM, with evals |
| 2 | [tool-calling-receptionist-agent](https://github.com/amitchaudhary8220/tool-calling-receptionist-agent) | An LLM agent that calls tools, built from scratch |
| 3 | [tina-voice-agent](https://github.com/amitchaudhary8220/tina-voice-agent) | A real-time voice agent (STT → LLM → TTS) on a Mac, English + Hindi |
| 4 | **tina-phone-line** (this repo) | That voice agent on a real phone line (Pipecat) + an offline Android app |
| 5 | [ai-job-search-agent](https://github.com/amitchaudhary8220/ai-job-search-agent) | An agent that finds hiring posts and drafts tailored applications |

---

## Project notes

_The detailed write-up from building it: setup, each step, and what I learned._

### Tina's phone line (learning project 4)

Project 3 built **Tina** by hand on your Mac: VAD, end of turn, STT, LLM with tools, streaming TTS, barge-in.
Project 4 puts her on a **real phone line**, the way production voice agents are built: on **Pipecat** (the
open-source voice-agent framework), with a phone provider (**Plivo** or **Exotel**, both used in India), Indian
speech models (**Sarvam**), and a cloud LLM. Plus what makes it a product, Truecaller-Assistant style:

| Feature | What it does |
|---|---|
| **Screening** | Tina finds out who's calling and why, before anything else |
| **Spam** | Sales, loans, OTP/KYC scams: polite goodbye, never in your inbox. Mark a caller as spam and their number is rejected before it rings |
| **VIP and routing rules** | `data/contacts.json`: family gets a warm personal greeting, your boss may ask for you, blocked numbers are never answered |
| **Live screen + take-over** | `/dashboard`: watch every call live, tell Tina what to say ("ask what it's about"), or **take over**: you talk to the caller from the browser |
| **Notes + notifications** | After every call: a note (who, why, callback number, urgency, category), the recording, a Mac notification and, with ntfy, a push to your phone |
| **Emergencies** | "Accident", "hospital", "flooding": you're alerted *during* the call, and can join it |
| **Status** | Set "in a meeting until 17:30" on the dashboard: Tina says it in her greeting ("until 5:30 PM"). A private note for Tina is never repeated to callers |

```bash
make setup      # once: install, .env, contacts, local stand-in models
make serve      # http://localhost:8770 = a phone to call Tina from, /dashboard = your live screen
make test       # 13 test calls through the real server (scripted + LLM-played callers), checked
```

## How a call flows

```
 Caller ──► Jio/Airtel ──► your number ──forwarding (**61*)──► Tina's Plivo/Exotel number
                                                                    │
            1. WEBHOOK   POST /answer  "a call from +91 98…"        ▼
                         routing.py: blocked? spam? a contact?  ──► <Hangup/>  (never rings Tina)
                         else: <Stream>wss://you/ws</Stream>
            2. STREAM    WebSocket /ws: JSON messages, μ-law audio 8 kHz, 50 per second, both ways
                                                                    │
 ┌──────────────────────────────── bot.py: one Pipecat pipeline per call ──────────────────────────────┐
 │ transport.input ─► OwnerBridge ─► Sarvam STT ─► LiveTap ─► user turns ─► LLM+tools ─► Sarvam TTS ─►  │
 │ (Plivo serializer)  (take-over)                  (dashboard)  (Silero VAD,   (agent.py)               │
 │                                                               Smart Turn v3)                           │
 │ ─► transport.output ─► recorder ─► assistant turns                                                     │
 └────────────────────────────────────────────────────────────────────────────────────────────────────────┘
            3. AFTER     session.py + notes.py: note (LLM, JSON schema) ─► inbox / spam list ─► notifications
```

Project 3's hand-made parts, and their standard Pipecat replacements:

| Project 3 (by hand) | Project 4 (Pipecat) |
|---|---|
| `listen.py`: Silero VAD + Smart Turn | `LLMUserAggregatorParams(vad_analyzer=SileroVADAnalyzer())`, Smart Turn v3 is the default |
| `call_duplex.py`: barge-in, history cut where interrupted | built in: `InterruptionFrame`, the assistant aggregator keeps only what was spoken |
| `speaker.py`: sentence-by-sentence TTS | built in: TTS services stream sentence by sentence |
| `line.py` + `from_scratch/`: μ-law, 8 kHz, Plivo messages | `PlivoFrameSerializer` / `ExotelFrameSerializer` + `FastAPIWebsocketTransport` |
| `after_call.py`: note with a JSON schema | `llm.run_inference(context, response_schema=...)` |
| the guardrails ("the model talks, code decides") | kept: tool handlers in `agent.py` check before acting (below) |
| step 5's latency table | `UserBotLatencyObserver`: the caller's wait, split into end of turn, STT, LLM, TTS |

## The model talks, code decides

Every one of these was a real failure in the test calls, now refused by code in `agent.py`:

| The LLM tried to... | Code says |
|---|---|
| save "98000 123 45000" (13 digits: STT misheard) | "Indian mobile numbers have 10 digits, ask again" |
| save a number the caller never said | "ask them for their number" |
| save a NEW number without reading it back | "read it back digit by digit, wait for yes" |
| use the caller ID when the caller said another number | "they said 9 8 1 2 3, 4 5 0 0 0: ask which one" |
| save a message with no name | "ask the caller's name first" |
| hang up as "spam" on "Kiran from the bank" | spam needs selling or secrets (OTP, PIN, loan, offer...) in what they said |
| hang up as "done" right after a question | the caller must have said bye / that's all / no |
| say goodbye while Amit was joining the call | "Amit is joining: ask the caller to hold" |
| hang up as "wrong number" on "This is Amit Verma, calling for Amit" | the caller asked for Amit: callers can share his name, take a message |

And code-only behaviour: **numbers are always spoken digit by digit** ("98123 45000" -> "9 8 1 2 3, 4 5 0 0 0",
never "ninety-eight thousand" or "ninety-nine": `speech.py`, a Pipecat text filter on the TTS; times like
"5:30 PM" stay natural); Tina's voice is muted while Amit is on the call; a message saved on a wrong number is
removed; the goodbye is always code, in the caller's language; everything code says is sent to TTS one sentence
at a time. (A longer greeting once made local Kokoro miss Pipecat's deadline: the greeting was silently dropped,
never reached the history, and Tina then answered English callers in Hindi. One failure, three symptoms.)

## Testing

`make test` calls Tina through the real server, the way Plivo would. Two kinds of callers:

- **scripted**: fixed lines (new caller, spam, family, blocked, emergency, silence, take-over). Repeatable.
- **LLM-played** (`persona=`): an LLM plays the caller with a goal ("you're Priya, call back on 9 8 1 2 3,
  4 5 0 0 0") and answers whatever Tina actually asks. That's how production voice agents are evaluated: a
  script can't answer a question it didn't expect. It found the "bank = spam", "this number" and wrong-number
  bugs above.

Each scenario checks what really matters afterwards: the inbox entry and its callback number, the spam list,
an alert, the take-over, how the call ended. Recordings: `tests/data/scripted/<scenario>.wav`. Latency per
answer is printed (`⏱ caller waited`). Without a Sarvam key, the Hindi and Hinglish scenarios are skipped.

## Files

```
src/tina/
  config.py     .env settings + the JSON files in data/
  services.py   STT / LLM / TTS: Sarvam + cloud LLM, or local stand-ins when keys are missing
  routing.py    before answering: contacts, groups, blocked numbers, Amit's status
  speech.py     numbers spoken digit by digit (a TTS text filter)
  agent.py      Tina's prompt and tools (take_message, notify_owner, transfer_to_owner, end_call) + checks
  session.py    one call: transcript, saved message, take-over, goodbye, the after-call note
  bot.py        the Pipecat pipeline; OwnerBridge (take-over audio) and LiveTap (live transcript)
  live.py       the dashboard hub: events out, commands in
  notes.py      the after-call note (CallNote) and notifications (Mac, ntfy)
  server.py     FastAPI: /answer, /ws, /live, the pages
web/
  phone.html    the phone simulator: plays Plivo + the phone network, shows every message on the wire
  dashboard.html  your live screen
  audio.js      mic + speaker at 8/16 kHz (AudioWorklet), μ-law
tests/
  phone_caller.py   a scripted caller speaking Plivo's protocol (macOS voices)
  run_scenarios.py  the scenarios and their checks
data/           owner.json, contacts.json, inbox.json, spam.json, blocked.json, calls/<call>/recording.wav
from_scratch/   the same phone line without Pipecat: μ-law, Plivo messages, a Line for project 3's Tina
mobile/         Tina Phone, the Android app (React Native + Expo): call Tina from your phone (mobile/README.md)
```

## Keys (`.env`)

| Key | For | Without it |
|---|---|---|
| `SARVAM_API_KEY` | STT + TTS made for Indian languages and phone audio ([dashboard.sarvam.ai](https://dashboard.sarvam.ai)) | local Whisper + Kokoro: fine for testing, weak on Hindi; Kokoro can't speak Hindi |
| `INCEPTION_API_KEY` (or `ANTHROPIC_`/`GOOGLE_`/`OPENAI_API_KEY` + `LLM_PROVIDER`) | the brain | `LLM_PROVIDER=ollama` (local, slower) |
| `PLIVO_AUTH_ID` + `PLIVO_AUTH_TOKEN` | Tina hangs up through Plivo's API | she hangs up by closing the stream (fine) |
| `NTFY_TOPIC` | notes pushed to your phone (ntfy app) | Mac notifications only |
| `LLM_REASONING` | Inception: `instant` (default: steady ~0.5 s) / `low` (measured 0.7 to 10 s!) / `medium` | |

**Latency** (caller stops talking -> Tina's first sound). Measured with the local stand-ins: ~4.5 s.

| part | local stand-ins (measured) | with Sarvam (production) |
|---|---|---|
| end of turn (Silero VAD + Smart Turn) | 0.2 s (more when the sentence sounds unfinished) | same |
| STT | local Whisper, after the turn: ~1.2 s | `saaras:v4` streams WHILE the caller talks: ~0.2-0.3 s left at the end |
| LLM, first words | Mercury `instant`: ~0.5 s, steady (`low` varied from 0.7 to 10 s) | same |
| TTS, first sound | local Kokoro: ~1.2 s | `bulbul:v4-flash` (low-latency model), streamed |
| **total** | **~4.5 s** | **expected ~1.5-2 s** (measure: `make test` prints `⏱` per answer) |

Accuracy at that speed: `saaras:v4` is trained on Indian phone speech and gets keyterms (Amit, Tina, your
contacts' names); the voice is `simran_enhi_customer` (Indian, English+Hindi). In production, run the server in
India (e.g. Mumbai) next to Plivo/Exotel and Sarvam: every network hop then costs milliseconds, not 200+ ms.

**Background noise** (bot.py). A real test call in a noisy room: Tina never got a word in for 90 s, every
reply was cut off by the next noise, and Whisper wrote sentences nobody said. Now, all standard Pipecat parts:

| layer | what it stops |
|---|---|
| `RNNoiseFilter` on the caller's audio | fans, traffic, hiss, hum (not voices) |
| VAD: Pipecat's defaults (`min_volume=0.6`) | A stricter 0.78, calibrated on the synthetic test voice (0.90), threw away Amit's REAL laptop-mic voice (0.62-0.65): Tina heard nothing and kept asking "are you still there?". Lesson: calibrate on real voices. `make test` now replays his real recording (`real_voice`) |
| `MinWordsUserTurnStartStrategy(3)` | Tina is interrupted by 3 real words, not by a cough or a "hmm" nearby |
| Whisper `no_speech_prob=0.4` | the stand-in STT drops what it doubts is speech |
| `SpokenText` filter | the LLM's "[End the call]" or "(डिजिट्स में बताइए)" is never said out loud |

The LANGUAGE of the call (`LANGUAGE_MENU=true`, the default): after the disclosure Tina asks "English or Hindi?";
the answer (or, if the caller just starts talking, the script they were heard in) fixes it for the whole call.
Qwen3-ASR then hears only that language, the LLM is told it every turn, and the TTS skips any sentence in the other
one (`LanguageMenu`, `services.off_language`). Every sentence picking its own language had mixed English and Hindi.
`LANGUAGE_MENU=false` goes back to that per-sentence choice.

Two more things code decides, both from real calls: the reply LANGUAGE (`ReplyLanguage`: the caller's last words
in Devanagari or not; Tina had answered "Yes, I'm still there" in Hindi), and the GOODBYE (`QuickGoodbye`: a short
"that's all, bye" after the message is saved ends the call without the LLM, which often just repeated the
recap). Local Whisper is pinned to English output: on phone audio it heard Amit's Hindi as Icelandic, and
forced to English it still gets the meaning. Hindi conversations need Sarvam.

Not solved by open source: background VOICES as loud as the caller (a laptop mic in a busy room). That needs
background-voice cancellation (Krisp VIVA or ai-coustics, both supported by Pipecat, both paid). On a real
phone the handset mic is next to the caller's mouth, so it rarely comes to that; in the simulator, use a headset.
`make test` has a `noisy_room` call (two people talking nearby + hiss).

**Security**: the dashboard, the phone simulator and the recordings are open from this Mac only. Through
ngrok they need `?token=...` (printed when the server starts; `data/.dashboard_token`). Plivo streams are
accepted only for calls that came through `/answer` first.

## A real phone number (when your KYC is done)

Both providers work with the same server; Pipecat recognises which one is calling from its first message.

**1. Make the server public**: `make serve`, and in another terminal `make tunnel` (ngrok prints
`https://xxxx.ngrok-free.app`). The server prints the secrets you need (`data/.dashboard_token`, `data/.stream_key`).

**2a. Plivo**: Console -> Voice -> XML Applications -> new application, Answer URL
`https://xxxx.ngrok-free.app/answer` (POST). Attach your Indian number to it. Put `PLIVO_AUTH_ID` and
`PLIVO_AUTH_TOKEN` in `.env`: Tina then hangs up through Plivo's API (tested: with wrong credentials the call
still ends cleanly).

**2b. Exotel**: App Bazaar -> new flow -> **Voicebot** applet (if it isn't in the list, Exotel enables it: ask
hello@exotel.in) with URL `wss://xxxx.ngrok-free.app/ws?key=<stream key>`, sample rate 8000. Next applet:
**Hangup**, so the call ends when Tina closes the stream. Attach your ExoPhone to the flow. There's no webhook
with Exotel, so the `?key=` is what stops strangers from opening calls on your server (tested: a wrong key is
refused). Exotel needs Tina's audio in pieces of >= 3,200 bytes in multiples of 320 (else gaps): handled in
`bot.py` (`ExotelSerializer`), checked by `make test` on every message.

**3. Call it**, then forward your own number: `**61*<Tina's number>#` (when you don't answer), `**67*…#`
(busy), `**62*…#` (unreachable). `##002#` turns all forwarding off.

**4. Watch** on `https://xxxx.ngrok-free.app/dashboard?token=<dashboard token>` (from your phone too).

The phone simulator and the real number use the same server and the same messages: nothing changes in the code.
