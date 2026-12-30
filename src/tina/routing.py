"""Who is calling, and what to do about it: decided BEFORE Tina says a word.  (Truecaller's "screening" layer)

    route(caller_number) -> Route
      "reject"   blocked contact, or a number Amit marked as spam: the call is never answered
      "answer"   Tina answers, with the caller's contact entry and its rules (family, VIP...) if known

data/contacts.json (edit it, or start from data/contacts.example.json):
    {"groups":   {"family": {"rule": "...", "notify": "always", "can_take_over": true}, ...},
     "contacts": [{"name": "Mom", "number": "+91 98123 45678", "group": "family"}, ...]}

    rule            told to Tina for this caller ("Be warm. Say Amit will call back within the hour.")
    notify          "always": Amit gets a notification even for "just checking in"; else only for messages
    can_take_over   Tina may offer to get Amit on the line (transfer_to_owner)
    action          "reject": never answered (the "blocked" group)

Blocked and spam numbers are compared by their last 10 digits (Indian mobile numbers, with or without +91).
"""

from dataclasses import dataclass, field

from . import config

STATUSES = {        # what the dashboard can set -> how Tina says it to callers
    "busy": "busy right now",
    "meeting": "in a meeting",
    "driving": "driving",
    "sleeping": "not available right now",
    "away": "away from his phone",
    "available": "not taking calls himself right now",
}
LABELS = {"busy": "Busy", "meeting": "In a meeting", "driving": "Driving", "sleeping": "Sleeping",
          "away": "Away from the phone", "available": "Available (Tina still answers)"}


@dataclass
class Route:
    action: str                       # "answer" | "reject"
    number: str                       # the caller's number as the provider sent it
    contact: dict | None = None       # {"name", "number", "group"}
    group: dict = field(default_factory=dict)
    reason: str = ""

    @property
    def label(self) -> str:
        if self.contact:
            return f"{self.contact['name']} ({self.contact.get('group', 'contact')})"
        return "unknown caller"


def contacts() -> dict:
    return config.read("contacts.json", None) or config.read("contacts.example.json", {"groups": {}, "contacts": []})


def find_contact(number: str) -> dict | None:
    key = config.last10(number)
    if not key:
        return None
    return next((c for c in contacts().get("contacts", []) if config.last10(c.get("number")) == key), None)


def is_blocked(number: str) -> bool:
    return bool(config.last10(number)) and config.last10(number) in {config.last10(n) for n in
                                                                      config.read("blocked.json", [])}


def block(number: str):
    """Amit marked this caller as spam: their next calls are rejected before ringing Tina."""
    blocked = config.read("blocked.json", [])
    if config.last10(number) and config.last10(number) not in {config.last10(n) for n in blocked}:
        config.write("blocked.json", blocked + [number])


def route(number: str) -> Route:
    contact = find_contact(number)
    group = contacts().get("groups", {}).get(contact.get("group", ""), {}) if contact else {}
    if is_blocked(number):
        return Route("reject", number, contact, group, "number marked as spam")
    if group.get("action") == "reject":
        return Route("reject", number, contact, group, f"contact in group '{contact['group']}'")
    return Route("answer", number, contact, group)


def owner_status() -> dict:
    """{"status": "meeting", "until": "17:30", "note": "..."}: the dashboard sets it."""
    return config.read("owner.json", {"status": "busy", "until": "", "note": ""})


def spoken_time(hhmm: str) -> str:
    """"17:30" -> "5:30 PM" (how people say it); anything else as it was typed."""
    try:
        h, m = (int(x) for x in hhmm.strip().split(":"))
        return f"{h % 12 or 12}{f':{m:02d}' if m else ''} {'AM' if h < 12 else 'PM'}"
    except ValueError:
        return hhmm.strip()


def status_text() -> str:
    """What callers may hear: "in a meeting until 5:30 PM". Amit's note is NOT part of it (private_note)."""
    s = owner_status()
    text = STATUSES.get(s.get("status"), "busy right now")
    if s.get("until"):
        text += f" until {spoken_time(s['until'])}"
    return text


def private_note() -> str:
    return owner_status().get("note", "").strip()
