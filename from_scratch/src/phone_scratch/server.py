"""The server a phone provider talks to: one webhook, one WebSocket, and Tina behind them.  (step 2)

    POST /answer     a call came in (Plivo calls this: the "Answer URL"). We answer with XML: "stream it to /stream"
    WS   /stream     the call's audio, both ways, in Plivo's JSON messages (plivo.py)
    GET  /           the browser phone: our stand-in for Plivo + the phone network, until a real number exists
    GET  /status     what Tina heard, said and saved (for the browser's side panel; not part of any provider)

FastAPI, because it does HTTP and WebSockets on ONE port (one ngrok tunnel later), and it's what most voice-agent
examples use. In JS terms: Express + the `ws` package. Its handlers are `async`; Tina is not (she's step 6's
threads). The bridge is small: the WebSocket handler only moves bytes (PhoneLine.receive, ~0.1 ms per packet),
and the call itself runs in its own thread, as in project 3.

One call at a time: the speech models share this Mac's one GPU. A second caller gets "busy". (A real deployment
runs many Tinas, on many GPUs or paid APIs.)
"""

import asyncio
import json
import threading
import time
import traceback
from pathlib import Path
from urllib.parse import parse_qs

from fastapi import FastAPI, Request, WebSocket, WebSocketDisconnect
from fastapi.responses import FileResponse, JSONResponse, Response

from responder import after_call, tools
from responder.after_call import AfterCall
from responder.call_duplex import BargeIn, DuplexCall, run_duplex
from responder.line import VirtualLine
from responder.llm import LLM
from responder.stt import get_engine as get_stt
from responder.tts import get_engine as get_tts

from . import plivo
from .mulaw import PACKET, PHONE_RATE
from .phone_line import PhoneLine

ROOT = Path(__file__).resolve().parents[2]
DATA = ROOT / "data"
PAGE = ROOT.parent / "web" / "phone.html"      # the same browser phone as the Pipecat version
SILENCE = bytes([0xFF]) * PACKET           # μ-law for 20 ms of silence

# Phone calls get this project's own inbox and recordings (project 3's practice calls stay there).
tools.INBOX = DATA / "inbox.json"
after_call.DATA, after_call.CALLS = DATA, DATA / "calls"


class Tina:
    """The models (loaded once, shared by all calls) and the call she's on."""

    def __init__(self):
        self.status, self.detail = "loading", "Loading the speech models and the LLM (30-60 s)..."
        self.aec = False
        self.call: PhoneCall | None = None
        self.last: dict | None = None            # the last finished call, for the page
        self.lock = threading.Lock()
        self.after_lock = threading.Lock()       # one after-call job at a time

    def load(self):
        try:
            self.stt, self.tts, self.llm = get_stt("qwen3-asr"), get_tts("kokoro"), LLM(keep_alive="1h")
            DuplexCall(self.llm, self.stt, self.tts, VirtualLine(aec=False)).warm_up()
            self.status, self.detail = "ready", "Ready for calls."
        except Exception as e:                   # noqa: BLE001 (shown on the page)
            traceback.print_exc()
            self.status, self.detail = "error", f"Loading failed: {e}"

    def answer(self, start: dict) -> "PhoneCall | None":
        """A new call, or None if busy. Checked BEFORE the call is made: a new DuplexCall resets tools.state,
        which belongs to the call that's already on."""
        with self.lock:
            if self.status != "ready" or self.call is not None:
                return None
            self.call = PhoneCall(start)
            return self.call

    def free(self):
        with self.lock:
            self.call = None

    def wait_for_no_call(self):
        """The after-call job steps aside while a call is on: the live caller needs the GPU."""
        while self.call is not None:
            time.sleep(0.5)


tina = Tina()


class PhoneCall:
    """One call: its line, Tina's conversation (project 3's DuplexCall) and the thread that runs it."""

    def __init__(self, start: dict):
        info = start["start"]
        self.stream_id, self.call_id = info["streamId"], info["callId"]
        self.caller_id = plivo.parse_extra(start.get("extra_headers")).get("from") or None
        self.line = PhoneLine(aec=tina.aec)
        self.call = DuplexCall(tina.llm, tina.stt, tina.tts, self.line)
        self.state = tools.state                 # THIS call's state (the next DuplexCall makes a new one)
        self.events: list[dict] = []
        self.started = time.time()
        self.thread = threading.Thread(target=self._run, daemon=True)

    def _run(self):
        try:
            with self.line:
                run_duplex(self.call, self.line, BargeIn("pause"), on_event=self._event, max_seconds=900)
        except Exception:                        # noqa: BLE001
            traceback.print_exc()

    def _event(self, at: float, kind: str, detail: str):
        self.events.append({"at": round(at, 1), "kind": kind, "detail": detail})

    @property
    def over(self) -> bool:
        """Tina's side is finished (she hung up, or noticed that the caller did)."""
        return not self.thread.is_alive()

    def hang_up(self):
        """The caller hung up (the WebSocket closed). run_duplex waits for audio frames, and none come any more:
        feed it silence until it has noticed. Blocking: run it in a thread."""
        if not self.over:
            self.state.ended = self.state.ended or "done"
            self.call.speaker.interrupt()
            while not self.over:
                self.line.receive(SILENCE)
                time.sleep(PACKET / PHONE_RATE)
        self.thread.join()

    def view(self) -> dict:
        return {"caller_id": self.caller_id, "seconds": round(time.time() - self.started),
                "log": [{"who": e["who"], "text": e["text"]} for e in list(self.call.log)],
                "events": self.events[-12:], "packets": dict(self.line.packets),
                "saved": dict(self.state.messages[-1]) if self.state.messages else None}

    def after(self):
        """Project 3's step 7 for this call (accurate transcript, the note for Amit), in the background. Then the
        phone part: the caller ID. On a real line we KNOW the number they called from: it's the callback number
        if they never said one."""
        with tina.after_lock:
            result = {**self.view(), "pending": False, "summary": None, "message": None}
            try:
                after = AfterCall(tina.llm)
                report = after.process(self.call, state=self.state, inbox=tools.INBOX, wait=tina.wait_for_no_call)
                after.unload()
                if report:
                    self.line.save(report.folder / "phone_line.wav")
                    result["summary"] = report.summary.model_dump() if report.summary else None
                    result["message"] = add_caller_id(report.message, self.caller_id)
                    result["folder"] = str(report.folder.relative_to(ROOT))
            except Exception as e:               # noqa: BLE001
                traceback.print_exc()
                result["error"] = str(e)
            tina.last = result


def add_caller_id(message: dict | None, caller_id: str | None) -> dict | None:
    if not message or not caller_id:
        return message
    with tools.INBOX_LOCK:
        inbox = json.loads(tools.INBOX.read_text())
        for entry in inbox:
            if entry == message:
                entry["caller_id"] = caller_id
                if not entry.get("callback_number"):
                    entry["callback_number"], entry["callback_from"] = caller_id, "caller ID"
                tools.INBOX.write_text(json.dumps(inbox, indent=2, ensure_ascii=False))
                return entry
    return message


app = FastAPI(title="Tina's phone line")


@app.get("/")
def page():
    return FileResponse(PAGE)


@app.get("/status")
def status():
    call = tina.call
    return JSONResponse({"status": tina.status, "detail": tina.detail,
                         "call": call.view() if call else None, "last": tina.last})


@app.post("/answer")
async def answer(request: Request):
    """The webhook. Plivo sends form fields (CallUUID, From, To, Direction, ...); our browser phone sends the same."""
    form = {k: v[0] for k, v in parse_qs((await request.body()).decode()).items()}
    print(f"📞 /answer  From={form.get('From')}  To={form.get('To')}  CallUUID={form.get('CallUUID')}")
    if tina.status != "ready" or tina.call is not None:
        return Response(plivo.busy_xml(), media_type="application/xml")
    # ws:// for http, wss:// for https (behind ngrok: uvicorn reads the X-Forwarded-Proto header)
    stream_url = str(request.url_for("stream")).replace("http", "ws", 1)
    xml = plivo.answer_xml(stream_url, {"from": form.get("From", ""), "to": form.get("To", "")})
    return Response(xml, media_type="application/xml")


@app.websocket("/stream")
async def stream(ws: WebSocket):
    await ws.accept()
    phone: PhoneCall | None = None
    goodbye_at = None                  # when we asked the phone to tell us that Tina's last words were heard
    try:
        while True:
            message = json.loads(await ws.receive_text())
            event = message.get("event")
            if event == "start":
                phone = tina.answer(message)
                if phone is None:
                    await ws.close(reason="busy")
                    return
                phone.thread.start()
                print(f"📞 call {phone.call_id[:8]} from {phone.caller_id}: Tina answers")
            elif event == "media" and phone:
                out = phone.line.receive(plivo.payload(message))
                if phone.line.take_clear():
                    await ws.send_json(plivo.clear_audio(phone.stream_id))
                if out:
                    await ws.send_json(plivo.play_audio(out))
                if phone.over and not phone.line.queued and goodbye_at is None:
                    # Tina hung up. Her goodbye is SENT, but maybe not heard yet (the phone buffers a little):
                    # a checkpoint asks the phone to tell us when it has played up to here.
                    await ws.send_json(plivo.checkpoint(phone.stream_id, "goodbye"))
                    goodbye_at = time.monotonic()
                if goodbye_at and time.monotonic() - goodbye_at > 5:
                    break                      # never confirmed: hang up anyway
            elif event == "playedStream" and message.get("name") == "goodbye":
                break                          # the caller heard her goodbye: now hang up
            elif phone and event in ("playedStream", "clearedAudio", "dtmf"):
                phone._event(phone.line.now, event, message.get("name") or message.get("dtmf", {}).get("digit", ""))
    except WebSocketDisconnect:
        pass                                   # the caller hung up
    finally:
        if phone:
            print(f"📞 call {phone.call_id[:8]} over ({'Tina' if phone.over else 'the caller'} hung up)")
            await asyncio.to_thread(phone.hang_up)
            tina.last = {**phone.view(), "pending": True}
            tina.free()
            threading.Thread(target=phone.after, daemon=True).start()
        try:
            await ws.close()
        except RuntimeError:
            pass                               # already closed by the caller


def serve(port: int = 8766, aec: bool = False, host: str = "127.0.0.1"):
    import uvicorn
    tina.aec = aec
    threading.Thread(target=tina.load, daemon=True).start()
    uvicorn.run(app, host=host, port=port, log_level="warning")
