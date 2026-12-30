"""The owner's live screen: every open dashboard (a WebSocket) gets every event of every call, as it happens.

    hub.publish({"type": "transcript", "call": id, "who": "caller", "text": "..."})   -> all dashboards
    hub.send_audio(pcm)        while Amit has taken over a call: the caller's voice, to his dashboard

Events: call_started, transcript, interim (words while the caller is still talking), speaking, message_saved,
alert, takeover_request, takeover, call_ended (with the note), blocked, status. The page (web/dashboard.html)
draws them; it sends back commands (session.py) and, during a takeover, Amit's microphone as binary frames.
"""

import json

from fastapi import WebSocket
from loguru import logger

from . import config, routing, services


class Hub:
    def __init__(self):
        self.dashboards: set[WebSocket] = set()
        self.calls: dict = {}                       # call id -> CallSession, while the call is on

    async def publish(self, event: dict):
        text = json.dumps(event, ensure_ascii=False)
        for ws in list(self.dashboards):
            try:
                await ws.send_text(text)
            except Exception:                       # noqa: BLE001 (a closed tab)
                self.dashboards.discard(ws)

    async def send_audio(self, pcm: bytes):
        for ws in list(self.dashboards):
            try:
                await ws.send_bytes(pcm)
            except Exception:                       # noqa: BLE001
                self.dashboards.discard(ws)

    def snapshot(self) -> dict:
        """Everything a dashboard shows when it opens."""
        return {"type": "snapshot", "owner": config.OWNER, "services": services.describe(),
                "status": routing.owner_status(), "statuses": routing.LABELS,
                "calls": [s.view() for s in self.calls.values()],
                "inbox": config.read("inbox.json", [])[-50:][::-1],
                "spam": config.read("spam.json", [])[-30:][::-1],
                "blocked": config.read("blocked.json", []),
                "contacts": routing.contacts()}


hub = Hub()


def log(event: str, **details):
    logger.info(f"📞 {event} " + " ".join(f"{k}={v}" for k, v in details.items()))
