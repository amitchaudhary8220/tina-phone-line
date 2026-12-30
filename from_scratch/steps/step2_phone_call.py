"""STEP 2 - A phone call over a WebSocket: browser "phone" -> our server -> Tina (project 3).

Until a real Plivo number exists, the browser plays the part of Plivo and the phone network. It speaks Plivo's
exact protocol (webhook, then a WebSocket of JSON messages with μ-law audio), so swapping in the real number
later changes nothing on this side.

    browser phone ──POST /answer──►  server  ──XML──► "<Stream>ws://.../stream</Stream>"
    browser phone ◄──WebSocket────►  server: PhoneLine (8 kHz μ-law ⇄ 16 kHz) ⇄ DuplexCall (project 3, step 6)

Run:  make scratch              (from 04-phone-line/: server + browser phone: http://localhost:8766, talk with headphones or not)
      ... --scripted            (scripted callers through the SAME server, no human: checks what was saved)
Calls go to this project's inbox: data/inbox.json. Recordings: data/calls/<time>/ (phone_line.wav = the call
as it sounded on the line: left caller, right Tina, 8 kHz).
"""

import argparse
import asyncio
import json
import threading
import time
import webbrowser

from rich.console import Console
from rich.markup import escape

from phone_scratch import server
from phone_scratch.test_phone import scripted_call
from responder import tools
from responder.metrics import digits

console = Console()
CALLER_ID = "+919876501234"
CALLERS = {     # (what the caller says, the callback number that must end up in the inbox)
    "english": (["Hi, is Amit there?",
                 "This is Rahul Mehta. Can you ask him to call me back? My number is 98765 43210.",
                 "Yes, that's right.", "No, that's all. Thanks, bye."], "9876543210"),
    "hindi": (["नमस्ते, क्या अमित जी हैं?",
               "मैं प्रिया शर्मा बोल रही हूँ। उनसे कहिए मुझे 98123 45678 पर कॉल करें।",
               "हाँ, सही है।", "बस इतना ही, धन्यवाद।"], "9812345678"),
    # No number said: on a phone line we know it anyway (the caller ID), step 2 adds it after the call.
    "no_number": (["Hi, this is Neha Kapoor. Please tell Amit the documents are ready for signing.",
                   "He can call me back on this number. That's all, bye."], CALLER_ID[3:]),
}


def run_server_in_background(port: int, aec: bool):
    import uvicorn
    server.tina.aec = aec
    threading.Thread(target=server.tina.load, daemon=True).start()
    uv = uvicorn.Server(uvicorn.Config(server.app, host="127.0.0.1", port=port, log_level="warning"))
    threading.Thread(target=uv.run, daemon=True).start()
    while server.tina.status == "loading":
        time.sleep(0.5)
    if server.tina.status != "ready":
        raise SystemExit(server.tina.detail)


def scripted(port: int, names: list[str], aec: bool):
    base = f"http://127.0.0.1:{port}"
    console.print(f"Loading Tina and starting the server on {base} ...")
    run_server_in_background(port, aec)
    tools.INBOX = server.DATA / "test_inbox.json"         # scripted calls stay out of your inbox
    tools.INBOX.unlink(missing_ok=True)
    problems = []
    for name in names:
        lines, number = CALLERS[name]
        console.rule(f"[bold]{name}[/bold] caller, on the phone line")
        folder = server.DATA / "scripted"
        folder.mkdir(parents=True, exist_ok=True)
        server.tina.last = None
        result = asyncio.run(scripted_call(base, lines, caller_id=CALLER_ID, save=str(folder / f"{name}.wav")))
        if result["busy"]:
            problems.append(f"{name}: busy")
            continue
        while server.tina.last is None or server.tina.last.get("pending"):      # step 7 runs after the call
            time.sleep(0.5)
        last = server.tina.last
        for e in last["log"]:
            who = "[bold]Caller[/bold] (heard)" if e["who"] == "caller" else "[bold green]Tina[/bold green]"
            console.print(f"  {who}: {escape(e['text'])}")
        for e in last["events"]:
            console.print(f"  [dim]{e['at']:5.1f}s {e['kind']}: {escape(e['detail'])}[/dim]")
        msg = last.get("message")
        console.print(f"  [dim]packets: {last['packets']}   hung up by: {result['hung_up_by']}   "
                      f"{result['seconds']:.0f} s   recording: {folder / name}.wav[/dim]")
        console.print(f"  [bold]inbox:[/bold] {escape(json.dumps(msg, ensure_ascii=False)) if msg else '-'}")
        issues = []
        if not msg:
            issues.append("nothing in the inbox")
        elif digits(msg.get("callback_number") or "") != number:
            issues.append(f"callback number {msg.get('callback_number')} (want {number})")
        if result["lines_said"] < len(lines):
            issues.append(f"only {result['lines_said']}/{len(lines)} lines said")
        console.print("  " + ("[green]✅ ok[/green]" if not issues else "[red]❌ " + "; ".join(issues) + "[/red]"))
        problems += [f"{name}: {i}" for i in issues]
    console.print(f"\n[bold]Problems:[/bold] {problems or 'none'}")


def main(args):
    if args.scripted:
        scripted(args.port, args.callers.split(","), args.aec)
        return
    console.print(f"Tina's phone line: [bold]http://localhost:{args.port}[/bold]  (Ctrl+C to stop)")
    console.print("[dim]The page shows when Tina is loaded. Then press Call. Headphones give the cleanest audio.[/dim]")
    if not args.no_browser:
        threading.Timer(1.5, webbrowser.open, [f"http://localhost:{args.port}"]).start()
    server.serve(args.port, aec=args.aec)


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("--scripted", action="store_true", help="scripted callers instead of you")
    ap.add_argument("--callers", default=",".join(CALLERS), help=f"comma-separated: {', '.join(CALLERS)}")
    ap.add_argument("--port", type=int, default=8766)
    ap.add_argument("--aec", action="store_true", help="also cancel echo on Tina's side (the browser already does)")
    ap.add_argument("--no-browser", action="store_true")
    main(ap.parse_args())
