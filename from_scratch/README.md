# The phone line, by hand (no Pipecat)

The same idea as the main project, written from scratch to see what Pipecat does underneath. It puts
project 3's Tina (`DuplexCall`, step 6) on a phone line:

| File | What it shows |
|---|---|
| `src/phone_scratch/mulaw.py` | G.711 μ-law: 8,000 one-byte samples per second, and what phone audio does to STT |
| `src/phone_scratch/plivo.py` | every Plivo message: the webhook XML, `start`, `media`, `playAudio`, `clearAudio`, `checkpoint` |
| `src/phone_scratch/phone_line.py` | `PhoneLine`: a project 3 `Line` whose clock is the caller's 20 ms packets |
| `src/phone_scratch/server.py` | FastAPI webhook + WebSocket, one call at a time on the Mac's GPU |
| `src/phone_scratch/test_phone.py` | a scripted caller speaking Plivo's protocol |

Run (from `04-phone-line/`): `make scratch` and open http://localhost:8766 (the same browser phone as the main project).
Scripted: `cd from_scratch && env -u VIRTUAL_ENV uv run python steps/step2_phone_call.py --scripted`.

What we learned from it: phone audio (8 kHz μ-law) made the local STT garble "98765 43210" into
"ninety eight thousand seven six five…". That's why the main project uses Sarvam, whose models are trained on
Indian phone audio.
