"""Inverse text normalization (ITN): number WORDS -> digits. "nine eight one two three" -> "98123".

Qwen3-ASR writes spoken digits as words ("my number is nine eight one two three four five zero zero zero"),
in Hindi too ("अठानवे बारह चौंतीस"). Tina's checks (a callback number has 10 digits, was said, was read back)
and the LLM need digits. From project 3 (responder/metrics.py), where it was tested on English and Hindi calls:
Hindi 0-99 with spelling variants, English tens, "double nine", and "thousand" inside a phone number.
"""

import re
import string

_PUNCT = string.punctuation + "।॥“”‘’…–—"

_EN_UNITS = "zero one two three four five six seven eight nine".split()
_EN_TEENS = "ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen".split()
_EN_TENS = {w: str(n) for n, w in enumerate("twenty thirty forty fifty sixty seventy eighty ninety".split(), 2)}
_HI_0_99 = """
शून्य एक दो तीन चार पांच छह सात आठ नौ
दस ग्यारह बारह तेरह चौदह पंद्रह सोलह सत्रह अठारह उन्नीस
बीस इक्कीस बाईस तेईस चौबीस पच्चीस छब्बीस सत्ताईस अट्ठाईस उनतीस
तीस इकतीस बत्तीस तैंतीस चौंतीस पैंतीस छत्तीस सैंतीस अड़तीस उनतालीस
चालीस इकतालीस बयालीस तैंतालीस चवालीस पैंतालीस छियालीस सैंतालीस अड़तालीस उनचास
पचास इक्यावन बावन तिरपन चौवन पचपन छप्पन सत्तावन अट्ठावन उनसठ
साठ इकसठ बासठ तिरसठ चौंसठ पैंसठ छियासठ सड़सठ अड़सठ उनहत्तर
सत्तर इकहत्तर बहत्तर तिहत्तर चौहत्तर पचहत्तर छिहत्तर सतहत्तर अठहत्तर उन्यासी
अस्सी इक्यासी बयासी तिरासी चौरासी पचासी छियासी सत्तासी अट्ठासी नवासी
नब्बे इक्यानवे बानवे तिरानवे चौरानवे पचानवे छियानवे सत्तानवे अट्ठानवे निन्यानवे
""".split()
# Other spellings STT engines produce (heard in step 1 with real voices).
_HI_VARIANTS = {"जीरो": "0", "छः": "6", "छे": "6", "छै": "6", "आथ": "8", "आत": "8", "ग्यारा": "11", "बारा": "12",
                "चौदा": "14", "पंद्रा": "15", "सोला": "16", "अठारा": "18", "चौसठ": "64", "छाछठ": "66",
                "अठातर": "78", "अठत्तर": "78"}
_REPEAT = {"double": 2, "triple": 3, "डबल": 2, "ट्रिपल": 3}  # "double nine" -> 99 (common in Indian English)
# STT turns a phone number into an amount: 98765 43210 -> "ninety eight thousand 76543 thousand 210". Inside a
# phone-length run these words are noise; in a short run ("five thousand rupees") they are real, so kept.
_SCALE = {"hundred", "thousand", "lakh", "सौ", "हजार", "लाख"}
PHONE_LENGTH = 8


def _key(word: str) -> str:
    """One spelling per number word: lowercase, no punctuation, and Hindi spelling variants folded together
    (अट्ठानवे = अठानवे, निन्यानबे = निन्यानवे, पाँच = पांच, ज़ीरो = जीरो)."""
    w = word.lower().strip(_PUNCT).replace("\u093c", "").replace("ँ", "ं")  # nukta, chandrabindu
    w = re.sub(r"(\S)\u094d\1", r"\1", w).replace("ट्ठ", "ठ")            # doubled consonants: त्त -> त
    return re.sub(r"बे$", "वे", w)


NUMBER_WORDS = {
    **{w: str(n) for n, w in enumerate(_EN_UNITS)}, "oh": "0",
    **{w: str(n) for n, w in enumerate(_EN_TEENS, 10)},
    **{w: d + "0" for w, d in _EN_TENS.items()},
    **{_key(w): str(n) for n, w in enumerate(_HI_0_99)},
    **{_key(w): d for w, d in _HI_VARIANTS.items()},
}


def _run_to_digits(keys: list[str]) -> str:
    """Consecutive number words -> digits: ["ninety", "eight", "double", "one"] -> "9811"."""
    said, repeat = "", 1
    for i, k in enumerate(keys):
        if k.isdigit():                                 # digits STT already wrote: "76543"
            said += k
            continue
        if k in _SCALE:
            continue
        if k in _REPEAT:
            repeat = _REPEAT[k]
            continue
        d = NUMBER_WORDS[k]
        if k in _EN_TENS and i + 1 < len(keys) and keys[i + 1] in _EN_UNITS[1:]:
            d = _EN_TENS[k]                             # "ninety eight" -> "9" + "8", not "90" + "8"
        said, repeat = said + d * repeat, 1
    return said


def numbers_to_digits(text: str, min_digits: int = 3) -> str:
    """Inverse text normalization (ITN): "my number is nine eight one two three" -> "my number is 98123",
    "मेरा नंबर अठानवे बारह चौंतीस" -> "मेरा नंबर 981234". STT engines often write digits as words, especially
    in Hindi. Small LLMs then lose or garble them, so convert them BEFORE the LLM sees them.
    Only runs that make min_digits or more digits: "दस बजे" and "one moment" stay as they are."""
    text = re.sub(r"\b(%s)-(%s)\b" % ("|".join(_EN_TENS), "|".join(_EN_UNITS[1:])), r"\1 \2", text or "",
                  flags=re.IGNORECASE)                  # "ninety-eight" -> "ninety eight"
    out, run = [], []                                   # run: [(key, raw word)] of consecutive number words

    def flush():
        said = _run_to_digits([k for k, _ in run])
        has_scale = any(k in _SCALE for k, _ in run)
        if len(said) >= (PHONE_LENGTH if has_scale else min_digits) and not (len(run) == 1 and run[0][0].isdigit()):
            out.append(said)
        else:
            out.extend(raw for _, raw in run)
        run.clear()

    for raw in text.split():
        key = _key(raw)
        if key in NUMBER_WORDS or key in _REPEAT or key in _SCALE or key.isdigit():
            run.append((key, raw))
        else:
            flush()
            out.append(raw)
    flush()
    return " ".join(out)
