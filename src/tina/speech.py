"""What reaches the voice: numbers digit by digit, and no stage directions.

Stage directions: the LLM once wrote "I'm sorry, this is Amit's phone. [End the call]" and Tina SAID "end the
call". Text in [square brackets], (round brackets) or *asterisks* is never spoken: "(डिजिट्स में बताइए)" either.

Numbers are spoken digit by digit: "98123 45000" -> "9 8 1 2 3, 4 5 0 0 0" ("nine eight one two three...").

A TTS reads "9876543210" as "nine billion eight hundred..." and "98123" as "ninety-eight thousand...". Callers
check a phone number digit by digit, so Tina must say it that way, ALWAYS: not "ninety-nine", not "thousand".
The prompt asks the LLM for it, but the LLM forgets (it once said "9876543210"), and code-written lines have
numbers too. So this is enforced in code, on everything Tina says, right before the TTS: a Pipecat text filter
(`text_filters=[SpokenText()]` on the TTS service), applied to every sentence.

    "Call me on +91 98123-45000"  ->  "Call me on plus 9 1, 9 8 1 2 3, 4 5 0 0 0"
    "ending in 1234"              ->  "ending in 1 2 3 4"
    "until 5:30 PM"               ->  unchanged (a time)
    "about 10 minutes"            ->  unchanged (1-2 digits on their own: a count, not a number to note down)

Only the spoken text changes: the transcript and the LLM history keep "98123 45000".
"""

import re

from pipecat.utils.text.base_text_filter import BaseTextFilter

DIGITS = "0-9०-९"
# A run of digits, possibly with spaces, dashes, dots or commas between them ("98123 45000", "98-123"),
# but not a clock time ("5:30").
RUN = re.compile(rf"\+?[{DIGITS}](?:[\s\-.,/]{{0,2}}[{DIGITS}])+")
TIME = re.compile(rf"^[{DIGITS}]{{1,2}}[:.][{DIGITS}]{{2}}$")
WESTERN = str.maketrans("०१२३४५६७८९", "0123456789")


def spell(run: str) -> str:
    digits = "".join(c for c in run.translate(WESTERN) if c.isdigit())
    if len(digits) < 3 or TIME.match(run.strip()):
        return run
    prefix = "plus " if run.lstrip().startswith("+") else ""
    if len(digits) == 12 and digits.startswith("91"):           # +91 98123 45000
        prefix, digits = f"{prefix}9 1, ", digits[2:]
    said = re.findall(rf"[{DIGITS}]+", run.translate(WESTERN))
    if len(digits) <= 5:                                         # "1500", "022", "9 8 1 2 3": one group
        groups = [digits]
    elif len(digits) == 10:                                      # an Indian mobile: two groups of five
        groups = [digits[:5], digits[5:]]
    elif len(said) > 1 and all(len(g) > 1 for g in said):       # keep the caller's grouping: "022 2345 6789"
        groups = said
    elif len(digits) <= 8:                                       # "482913" -> "4 8 2, 9 1 3"
        half = (len(digits) + 1) // 2
        groups = [digits[:half], digits[half:]]
    else:
        groups = [digits[i:i + 4] for i in range(0, len(digits), 4)]
    return prefix + ", ".join(" ".join(g) for g in groups if g)


def spoken_digits(text: str) -> str:
    def replace(m: re.Match) -> str:
        start, end = m.span()
        if text[start - 1:start] == ":" or text[end:end + 1] == ":":   # part of a time: "17:30", "5:30"
            return m.group(0)
        return spell(m.group(0))
    return RUN.sub(replace, text)


# A recap: "I'll tell Amit that Vikas called about...", "मैं अमित जी को बता दूँगी कि...". Said once per message.
RECAP = re.compile(r"\b(i[’']?ll|i will|let me)\s+(tell|inform|let|pass|update)\b|बता दूँगी|बता दूंगी|सूचित कर|"
                   r"संदेश (दे|पहुँचा)", re.IGNORECASE)
STAGE = re.compile(r"\[[^\]]*\]|\*[^*]+\*|\([^)]*\)")      # [actions], *actions*, (asides)


def spoken_text(text: str) -> str:
    return re.sub(r"\s{2,}", " ", spoken_digits(STAGE.sub("", text))).strip()


class SpokenText(BaseTextFilter):
    """The Pipecat text filter: every sentence goes through spoken_text() before the TTS.

    With the call's session, it also says the recap of a message only ONCE. The LLM said it twice in a row
    ("I'll tell Amit that Vikar called about a business meeting..." and again 7 s later: after saving the
    message, Pipecat asks it to go on, and it repeated itself). Once per CALL, not per saved message: a Hindi
    caller's "हाँ, इसी नंबर पर" made the LLM save the message again (now with the number) and recap it again."""

    def __init__(self, session=None):
        self.session = session
        self.recapped = False         # the recap was said (in this call)

    async def update_settings(self, settings):
        pass

    async def filter(self, text: str) -> str:
        if self.session is not None and RECAP.search(text):
            if self.recapped:
                return ""                                  # already said: not again
            self.recapped = True
        return spoken_text(text)

    async def handle_interruption(self):
        pass

    async def reset_interruption(self):
        pass
