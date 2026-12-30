"""The server the phone provider and Amit's dashboard talk to (FastAPI: HTTP + WebSockets on one port).

    POST /answer       Plivo's Answer URL: "a call came in". Routing decides here, BEFORE anything is answered:
                       blocked/spam -> <Hangup/>; else <Stream> "send the audio to wss://.../ws"
    WS   /ws           the call's audio. Plivo and Exotel both work: Pipecat recognises which one from the first
                       message (Exotel has no webhook: its Voicebot applet opens this URL directly)
    WS   /live         Amit's dashboard: every event, his commands, his microphone during a take-over
    GET  /             the browser phone (stands in for Plivo + the phone network: same messages)
    GET  /dashboard    Amit's live screen
    GET  /data/calls/… recordings

Many calls at once are fine: each one is its own pipeline, and the models run at Sarvam and the LLM provider.
"""

import asyncio
import datetime as dt
import json
import os
import sys
from urllib.parse import parse_qs

import hmac

from fastapi import FastAPI, HTTPException, Request, WebSocket, WebSocketDisconnect
from starlette.requests import HTTPConnection
from fastapi.responses import FileResponse, Response
from fastapi.staticfiles import StaticFiles
from loguru import logger
from pipecat.runner.utils import parse_telephony_websocket

from . import config, routing
from .bot import run_call
from .live import hub, log
from .session import CallSession

logger.remove()                                   # Pipecat logs every frame at DEBUG: too much to read
logger.add(sys.stderr, level=os.getenv("LOG_LEVEL", "INFO"))

app = FastAPI(title="Tina's phone line")
app.mount("/web", StaticFiles(directory=config.WEB), name="web")
answered: dict[str, str] = {}          # Plivo CallUUID -> the caller's number (the webhook has it, the stream not)


def allowed(conn: HTTPConnection) -> bool:
    """Owner-only pages: open from this Mac; from anywhere else (through ngrok) only with ?token=... .
    ngrok connects from localhost too, but it adds X-Forwarded-For: that's how outside requests are told apart."""
    local = conn.client and conn.client.host in ("127.0.0.1", "::1") and "x-forwarded-for" not in conn.headers
    token = conn.query_params.get("token", "")
    return bool(local) or hmac.compare_digest(token, config.dashboard_token())


def owner_only(request: Request):
    if not allowed(request):
        raise HTTPException(status_code=403, detail="Add ?token=... (printed when the server starts)")


def xml(body: str) -> Response:
    return Response(f'<?xml version="1.0" encoding="UTF-8"?>\n<Response>\n{body}\n</Response>',
                    media_type="application/xml")


@app.get("/")
def phone_page(request: Request):
    owner_only(request)          # the simulator makes real (paid) AI calls: not for strangers
    return FileResponse(config.WEB / "phone.html")


@app.get("/dashboard")
def dashboard_page(request: Request):
    owner_only(request)
    return FileResponse(config.WEB / "dashboard.html")


@app.get("/data/calls/{folder}/recording.wav")
def recording(folder: str, request: Request):
    owner_only(request)
    path = (config.DATA / "calls" / folder / "recording.wav").resolve()
    if path.parent.parent != (config.DATA / "calls").resolve() or not path.exists():
        return Response(status_code=404)
    return FileResponse(path, media_type="audio/wav")


async def reject(number: str, route: routing.Route):
    """A call that never reaches Tina: logged, and shown on the dashboard."""
    log("rejected", number=number, why=route.reason)
    config.append("spam.json", {"at": dt.datetime.now().isoformat(timespec="seconds"),
                                "number": number, "category": "blocked", "summary": f"Rejected: {route.reason}"})
    await hub.publish({"type": "blocked", "number": number, "reason": route.reason})


@app.post("/answer")
async def answer(request: Request):
    # With --public (the phone app on the same Wi-Fi) anyone on the network could start AI calls: a request
    # straight from the network needs the token. Through ngrok (X-Forwarded-For) it's Plivo's webhook.
    direct = request.client and request.client.host not in ("127.0.0.1", "::1") \
        and "x-forwarded-for" not in request.headers
    if direct and not allowed(request):
        log("refused webhook", why="from the network without ?token=", ip=request.client.host)
        raise HTTPException(status_code=403, detail="Add ?token=... (printed when the server starts)")
    form = {k: v[0] for k, v in parse_qs((await request.body()).decode()).items()}
    number, call_uuid = form.get("From", ""), form.get("CallUUID", "")
    route = routing.route(number)
    log("incoming", number=number, to=form.get("To"), route=route.action, who=route.label)
    if route.action == "reject":
        await reject(number, route)
        return xml('  <Hangup reason="rejected"/>')
    answered[call_uuid] = number
    # wss:// behind ngrok (uvicorn trusts its X-Forwarded-Proto), ws:// on localhost
    url = str(request.url_for("phone_stream")).replace("http", "ws", 1)
    # Without Plivo credentials Tina can't hang up through the API: closing the stream must end the call then
    keep_alive = "true" if config.PLIVO_AUTH_ID and config.PLIVO_AUTH_TOKEN else "false"
    return xml(f'  <Stream bidirectional="true" keepCallAlive="{keep_alive}" '
               f'contentType="audio/x-mulaw;rate=8000">{url}</Stream>')


@app.websocket("/ws")
async def phone_stream(websocket: WebSocket):
    await websocket.accept()
    provider, data = await parse_telephony_websocket(websocket)
    # CallData is a pydantic model: the caller's number is .from_number ("from" on the wire). dict(data) drops
    # the alias, and Exotel calls arrived with no number (no "Hi Mom!", no caller-ID callback): read it here.
    call_data = {**dict(data), "from": data.get("from_number") or getattr(data, "from_number", None)}
    if provider == "plivo" and call_data.get("call_id") not in answered:
        log("refused stream", why="no webhook for this call", call=call_data.get("call_id"))
        await websocket.close()          # every real Plivo call comes through /answer first
        return
    if provider == "exotel" and not hmac.compare_digest(websocket.query_params.get("key", ""), config.stream_key()):
        log("refused stream", why="Exotel stream without the right ?key=", call=call_data.get("call_id"))
        await websocket.close()          # Exotel has no webhook: the key in the URL is the proof
        return
    if provider not in ("plivo", "exotel"):
        log("refused stream", why=f"unknown provider {provider!r}")
        await websocket.close()
        return
    number = call_data.get("from") or answered.pop(call_data.get("call_id", ""), "")
    route = routing.route(number)
    if route.action == "reject":                  # Exotel calls arrive here directly, with no webhook first
        await reject(number, route)
        await websocket.close()
        return
    session = CallSession(route, provider, call_id=(call_data.get("call_id") or "")[:12] or None)
    hub.calls[session.id] = session
    await hub.publish({"type": "call_started", "call": session.view()})
    try:
        await run_call(websocket, provider, call_data, session)
    except Exception:                             # noqa: BLE001
        logger.exception(f"call {session.id} failed")
    finally:
        asyncio.create_task(session.finish())     # the note is written after the line is free


@app.websocket("/live")
async def live(websocket: WebSocket):
    """Amit's dashboard. Text = commands {"cmd": ..., "call": id}; binary = his microphone (16 kHz PCM)."""
    if not allowed(websocket):
        await websocket.close(code=4403)
        return
    await websocket.accept()
    hub.dashboards.add(websocket)
    await websocket.send_text(json.dumps(hub.snapshot(), ensure_ascii=False))
    try:
        while True:
            message = await websocket.receive()
            if message.get("type") == "websocket.disconnect":
                break
            if message.get("bytes"):
                for session in hub.calls.values():
                    if session.takeover == "on" and session.bridge:
                        await session.bridge.owner_audio(message["bytes"])
                continue
            await command(json.loads(message.get("text") or "{}"))
    except WebSocketDisconnect:
        pass
    finally:
        hub.dashboards.discard(websocket)


async def command(c: dict):
    if c.get("cmd") == "status":
        config.write("owner.json", {k: c.get(k, "") for k in ("status", "until", "note")})
        await hub.publish({"type": "status", "status": routing.owner_status()})
        return
    if c.get("cmd") == "unblock":
        config.write("blocked.json", [n for n in config.read("blocked.json", [])
                                      if config.last10(n) != config.last10(c.get("number"))])
        await hub.publish(hub.snapshot())
        return
    if c.get("cmd") == "block":
        routing.block(c.get("number", ""))
        await hub.publish(hub.snapshot())
        return
    session = hub.calls.get(c.get("call", ""))
    if session is None:
        return
    actions = {"take_over": session.take_over, "hand_back": session.hand_back, "decline": session.decline_takeover,
               "spam": session.mark_spam, "end": lambda: session.end("owner"),
               "instruct": lambda: session.instruct(c.get("text", "").strip())}
    if c.get("cmd") == "instruct" and not c.get("text", "").strip():
        return
    if c.get("cmd") in actions:
        log("dashboard", cmd=c["cmd"], call=session.id)
        await actions[c["cmd"]]()


def serve(port: int = 8770, host: str = "127.0.0.1"):
    import uvicorn
    from . import services
    logger.info(f"Tina's phone line: http://localhost:{port} (phone)  http://localhost:{port}/dashboard (Amit)")
    logger.info(f"From outside this Mac (ngrok), add ?token={config.dashboard_token()} to those two URLs")
    logger.info(f"Exotel Voicebot applet URL: wss://<your-public-host>/ws?key={config.stream_key()}")
    logger.info(f"AI services: {services.describe()}")
    services.prepare()
    uvicorn.run(app, host=host, port=port, log_level="warning")
