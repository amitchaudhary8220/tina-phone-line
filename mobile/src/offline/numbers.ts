// Number WORDS -> digits ("nine eight one two three" -> "98123", "नौ आठ एक दो तीन" -> "98123"), ported from the
// server (src/tina/numbers.py, tested there on English and Hindi calls). Android's recognizer writes phone
// numbers as digits, as Devanagari digits (९८१२३) or as words, and in pieces: Tina missed a caller's number on
// the Nothing Phone (2a) Plus. Hindi 0-99 with spelling variants, English tens, "double nine", "thousand"
// inside a phone-length number.

const PUNCT = /^[\s!-/:-@[-`{-~।॥“”‘’…–—]+|[\s!-/:-@[-`{-~।॥“”‘’…–—]+$/g;

const EN_UNITS = "zero one two three four five six seven eight nine".split(" ");
const EN_TEENS = "ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen".split(" ");
const EN_TENS: Record<string, string> = Object.fromEntries(
  "twenty thirty forty fifty sixty seventy eighty ninety".split(" ").map((w, i) => [w, String(i + 2)]));
const HI_0_99 = `
शून्य एक दो तीन चार पांच छह सात आठ नौ
दस ग्यारह बारह तेरह चौदह पंद्रह सोलह सत्रह अठारह उन्नीस
बीस इक्कीस बाईस तेईस चौबीस पच्चीस छब्बीस सत्ताईस अट्ठाईस उनतीस
तीस इकतीस बत्तीस तैंतीस चौंतीस पैंतीस छत्तीस सैंतीस अड़तीस उनतालीस
चालीस इकतालीस बयालीस तैंतालीस चवालीस पैंतालीस छियालीस सैंतालीस अड़तालीस उनचास
पचास इक्यावन बावन तिरपन चौवन पचपन छप्पन सत्तावन अट्ठावन उनसठ
साठ इकसठ बासठ तिरसठ चौंसठ पैंसठ छियासठ सड़सठ अड़सठ उनहत्तर
सत्तर इकहत्तर बहत्तर तिहत्तर चौहत्तर पचहत्तर छिहत्तर सतहत्तर अठहत्तर उन्यासी
अस्सी इक्यासी बयासी तिरासी चौरासी पचासी छियासी सत्तासी अट्ठासी नवासी
नब्बे इक्यानवे बानवे तिरानवे चौरानवे पचानवे छियानवे सत्तानवे अट्ठानवे निन्यानवे`.trim().split(/\s+/);
const HI_VARIANTS: Record<string, string> = {
  "जीरो": "0", "छः": "6", "छे": "6", "छै": "6", "आथ": "8", "आत": "8", "ग्यारा": "11", "बारा": "12", "चौदा": "14",
  "पंद्रा": "15", "सोला": "16", "अठारा": "18", "चौसठ": "64", "छाछठ": "66", "अठातर": "78", "अठत्तर": "78",
};
// English digits written in Devanagari: IndicConformer (the Hindi hearing model) writes what it hears in Hindi
// letters, "नाइन एट वन टू…", and "ओन", "टो", "आट" for an Indian "one", "two", "eight"
const EN_IN_DEVANAGARI: Record<string, string> = {
  "ज़ीरो": "0", "ओ": "0", "वन": "1", "ओन": "1", "वोन": "1", "टू": "2", "टो": "2", "थ्री": "3", "थ्रि": "3", "फोर": "4",
  "फ़ोर": "4", "फाइव": "5", "फ़ाइव": "5", "फाईव": "5", "सिक्स": "6", "सेवन": "7", "एट": "8", "आट": "8", "ऐट": "8",
  "आऐट": "8", "एइट": "8", "आइठ": "8", "नाइन": "9", "नाईन": "9", "नान": "9", "नीन": "9", "नो": "9",
};
const REPEAT: Record<string, number> = { double: 2, triple: 3, "डबल": 2, "ट्रिपल": 3 };
// Inside a phone-length run "thousand" is noise (98765 43210 -> "ninety eight thousand ..."); in a short run real
const SCALE = new Set(["hundred", "thousand", "lakh", "सौ", "हजार", "लाख"]);
const PHONE_LENGTH = 8;
const DEVANAGARI_DIGITS = "०१२३४५६७८९";

/** One spelling per number word: lowercase, no punctuation, Hindi variants folded (अट्ठानवे = अठानवे, पाँच = पांच). */
function key(word: string): string {
  let w = word.toLowerCase().replace(PUNCT, "").replace(/़/g, "").replace(/ँ/g, "ं");
  w = w.replace(/[०-९]/g, (d) => String(DEVANAGARI_DIGITS.indexOf(d)));
  w = w.replace(/(\S)्\1/g, "$1").replace(/ट्ठ/g, "ठ");
  return w.replace(/बे$/, "वे");
}

const NUMBER_WORDS: Record<string, string> = {
  ...Object.fromEntries(EN_UNITS.map((w, n) => [w, String(n)])), oh: "0",
  ...Object.fromEntries(EN_TEENS.map((w, n) => [w, String(n + 10)])),
  ...Object.fromEntries(Object.entries(EN_TENS).map(([w, d]) => [w, d + "0"])),
  ...Object.fromEntries(HI_0_99.map((w, n) => [key(w), String(n)])),
  ...Object.fromEntries(Object.entries(HI_VARIANTS).map(([w, d]) => [key(w), d])),
  ...Object.fromEntries(Object.entries(EN_IN_DEVANAGARI).map(([w, d]) => [key(w), d])),
};
// "ओ" (oh) alone is too common a sound to be a digit; only next to other number words (see numbersToDigits)
// "नो" is नौ (9) as IndicConformer writes it ("नो आठ सात…"), but also "no": only between number words too
const WEAK = new Set([key("ओ"), key("नो")]);

// Near-misses of Hindi number words, heard inside a number: "इत्तीस" (इकतीस, 31), "तैतालीस" (तैंतालीस, 43),
// "बेहतर" (बहत्तर, 72: also the word "better", so only between other number words)
const HINDI_KEYS = Object.keys(NUMBER_WORDS).filter((k) => /[ऀ-ॿ]/.test(k) && k.length >= 4);
function oneEditAway(a: string, b: string): boolean {
  if (Math.abs(a.length - b.length) > 1) return false;
  let i = 0, j = 0, edits = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) { i++; j++; continue; }
    if (++edits > 1) return false;
    if (a.length > b.length) i++; else if (b.length > a.length) j++; else { i++; j++; }
  }
  return edits + (a.length - i) + (b.length - j) <= 1;
}
function nearNumber(k: string): string | undefined {
  if (k.length < 4 || !/[ऀ-ॿ]/.test(k)) return undefined;
  let hits = HINDI_KEYS.filter((w) => oneEditAway(k, w));
  // A dropped sound beats a changed one: "इतीस" is इकतीस (31) said quickly, not बत्तीस (32)
  if (hits.length > 1) hits = hits.filter((w) => w.length !== k.length);
  return hits.length === 1 ? NUMBER_WORDS[hits[0]] : undefined;      // only when it can be just one number
}

function runToDigits(keys: string[]): string {
  let said = "", repeat = 1;
  keys.forEach((k, i) => {
    if (/^\d+$/.test(k)) { said += k; return; }
    if (SCALE.has(k)) return;
    if (k in REPEAT) { repeat = REPEAT[k]; return; }
    let d = NUMBER_WORDS[k];
    if (k in EN_TENS && i + 1 < keys.length && EN_UNITS.slice(1).includes(keys[i + 1])) d = EN_TENS[k];   // ninety eight -> 98
    said += d.repeat(repeat);
    repeat = 1;
  });
  return said;
}

/** "my number is nine eight one two three" -> "my number is 98123". Only runs of 3+ digits: "दस बजे" stays. */
export function numbersToDigits(text: string, minDigits = 3): string {
  text = (text || "").replace(new RegExp(`\\b(${Object.keys(EN_TENS).join("|")})-(${EN_UNITS.slice(1).join("|")})\\b`, "gi"), "$1 $2");
  const out: string[] = [];
  let run: Array<[string, string]> = [];
  const flush = () => {
    const said = runToDigits(run.map(([k]) => k));
    const hasScale = run.some(([k]) => SCALE.has(k));
    if (said.length >= (hasScale ? PHONE_LENGTH : minDigits) && !(run.length === 1 && /^\d+$/.test(run[0][0]))) out.push(said);
    else out.push(...run.map(([, raw]) => raw));
    run = [];
  };
  const raws = text.split(/\s+/).filter(Boolean);
  const keys = raws.map(key);
  const isNumber = (k: string) => (k in NUMBER_WORDS && !WEAK.has(k)) || k in REPEAT || /^\d+$/.test(k);
  // A weak or near-miss word counts only between number words: "अड़तालीस इत्तीस बासठ", not "बेहतर होगा"
  const near = keys.map((k, i) => {
    if (isNumber(k)) return undefined;
    const n = WEAK.has(k) ? NUMBER_WORDS[k] : nearNumber(k);
    return n !== undefined && (isNumber(keys[i - 1] ?? "") || isNumber(keys[i + 1] ?? "")) ? n : undefined;
  });
  raws.forEach((raw, i) => {
    const k = keys[i];
    if (near[i] !== undefined) run.push([near[i]!, raw]);
    else if (isNumber(k) || SCALE.has(k)) run.push([k, raw]);
    else { flush(); out.push(raw); }
  });
  flush();
  return out.join(" ");
}

/** Hindi number words, given to Google's recognizer as hints while Tina waits for a phone number. */
export const HINDI_NUMBER_WORDS = HI_0_99;

/** The digits Google heard, put together from ALL its guesses, not just the last one. On the phone the Hindi
 *  recognizer heard "निन्यानवे अठारह अड़तालीस इकतीस बासठ" as "9918 48", revised it to "998", then "99831 62",
 *  and ended on "998": every digit was in some guess, no single guess had them all. Each guess is joined on
 *  where it overlaps what we have ("991848" + "99831" overlap on "8" -> "99184831", + "9983162" -> "9918483162").
 *  Guesses are full-turn digit strings, oldest first. Tina reads the number back, so a wrong join gets a "no". */
export function mergeDigits(guesses: string[]): string {
  let all = "";
  for (const guess of guesses) {
    if (!guess || all.includes(guess)) continue;            // an older, shorter guess
    if (guess.includes(all)) { all = guess; continue; }     // it grew
    for (let k = Math.min(all.length, guess.length); k >= 1; k--) {
      const at = guess.lastIndexOf(all.slice(-k));          // where the end of what we have reappears
      if (at >= 0) { all += guess.slice(at + k); break; }
    }
  }
  return all;
}
