"""After the call: a structured note for Amit, and getting it to him.

  write_note()   the LLM reads the transcript and fills CallNote (Pipecat's run_inference with a JSON schema:
                 one request outside the call's pipeline). Code then checks it: a callback number nobody said
                 is dropped (project 3's grounding), the number confirmed during the call wins.
  notify()       a Mac notification, the dashboard, and (with NTFY_TOPIC in .env) a push to Amit's phone
                 through ntfy.sh: install the ntfy app, subscribe to the same topic. Pick a topic nobody can
                 guess: anyone who knows it can read the notes.
"""

import json
import re
import subprocess
from typing import Literal

import httpx
from loguru import logger
from pipecat.processors.aggregators.llm_context import LLMContext
from pydantic import BaseModel, Field, ValidationError, field_validator

from . import config
from .config import OWNER, last10


class CallNote(BaseModel):
    caller_name: str | None = Field(None, description="The caller's name if they said it, else null")
    reason: str = Field(description="Why they called, a few words")
    summary: str = Field(description=f"One or two sentences for {OWNER}, in English")
    callback_number: str | None = Field(None, description="Number to call back on, digits only, or null")
    urgency: Literal["low", "normal", "urgent"] = "normal"
    category: Literal["personal", "work", "delivery", "bank", "sales", "scam", "other"] = "other"
    spam: bool = Field(False, description="Sales, telemarketing, scam or fraud attempt")

    @field_validator("category", mode="before")
    @classmethod
    def known_category(cls, v):           # an LLM sometimes answers "" or "school": that's "other", not a crash
        return v if v in ("personal", "work", "delivery", "bank", "sales", "scam", "other") else "other"

    @field_validator("urgency", mode="before")
    @classmethod
    def known_urgency(cls, v):
        return v if v in ("low", "normal", "urgent") else "normal"


NOTE_PROMPT = f"""You write call notes for {OWNER}. His assistant Tina answered a phone call for him; you get the transcript.
Lines starting "Caller:" are the caller, "Tina:" is the assistant, "[{OWNER}]" are {OWNER}'s own words or instructions.
The caller is NOT {OWNER} the owner and NOT Tina, though a caller may share his first name (keep their full name). Use only facts from the transcript: never invent names, numbers or promises.
Reply with ONLY a JSON object with these fields: {json.dumps(CallNote.model_json_schema()["properties"])}"""


async def write_note(llm, transcript: list[dict], caller_id: str, confirmed: str | None) -> CallNote | None:
    who = {"caller": "Caller", "tina": "Tina", "amit": f"[{OWNER}]"}
    lines = "\n".join(f"{who.get(t['who'], 'Note')}: {t['text']}" for t in transcript)
    context = LLMContext(messages=[{"role": "user", "content": f"Caller ID: {caller_id or 'hidden'}\n\n{lines}"}])
    schema = CallNote.model_json_schema()
    for _ in range(2):
        try:
            try:
                text = await llm.run_inference(context, max_tokens=500, system_instruction=NOTE_PROMPT,
                                               response_schema=schema)
            except Exception as e:                  # noqa: BLE001  Ollama's MLX runner refuses schemas (project 3)
                logger.info(f"note: no structured output here ({str(e)[:80]}): asking for plain JSON")
                schema = None
                text = await llm.run_inference(context, max_tokens=500, system_instruction=NOTE_PROMPT)
            note = CallNote.model_validate_json(re.search(r"\{.*\}", text or "", re.S).group(0))
            break
        except (ValidationError, AttributeError) as e:
            logger.warning(f"note: not valid JSON ({e}), trying again")
    else:
        return None
    said = "".join(c for t in transcript if t["who"] == "caller" for c in t["text"] if c.isdigit())
    if confirmed:
        note.callback_number = confirmed             # what the caller said yes to, during the call
    elif note.callback_number and (len(last10(note.callback_number)) != 10 or
                                   (last10(note.callback_number) not in said and
                                    last10(note.callback_number) != last10(caller_id))):
        note.callback_number = None                  # never a part of a number, or a number nobody said
    return note


def notify(title: str, body: str, urgent: bool = False):
    subprocess.run(["osascript", "-e", "on run argv", "-e",
                    "display notification (item 2 of argv) with title (item 1 of argv)", "-e", "end run",
                    title, body], check=False, capture_output=True)
    if config.NTFY_TOPIC:
        try:
            httpx.post(f"https://ntfy.sh/{config.NTFY_TOPIC}", content=body.encode(), timeout=5,
                       headers={"Title": title.encode("utf-8").decode("latin-1", "ignore"),
                                "Priority": "urgent" if urgent else "default", "Tags": "telephone_receiver"})
        except httpx.HTTPError as e:
            logger.warning(f"ntfy failed: {e}")
