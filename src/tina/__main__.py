"""python -m tina [--port 8770] [--public]: start Tina's phone line."""

import argparse

from .server import serve

ap = argparse.ArgumentParser(description="Tina's phone line: webhook + WebSocket + dashboard")
ap.add_argument("--port", type=int, default=8770)
ap.add_argument("--public", action="store_true", help="listen on all interfaces (behind ngrok you don't need it)")
args = ap.parse_args()
serve(args.port, host="0.0.0.0" if args.public else "127.0.0.1")
