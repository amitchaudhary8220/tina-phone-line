// Echo filtering by text, for full duplex (voice.ts overhear): what the recognizer heard while Tina talked, minus
// her own sentence coming back through the loudspeaker. No React Native imports: tested in Node.
//
// Tested on the Nothing Phone (2a) Plus: the Hindi recognizer wrote Tina's ENGLISH greeting in Devanagari
// ("ही थीस आईएस ए अमित'स एआई अस्सीस्टेंट ..."), and her voice says text differently ("5:30 PM" -> "शाम के 5:30",
// "सकती" heard "सक्ति"). So words are compared by their consonant SKELETON, across scripts: "this" = "थीस" -> "ts".

import { numbersToDigits } from "./numbers";

// Letters, vowel signs (Hindi मात्रा: without them "हाँ" and "हैं" both became "ह") and digits
const norm = (w: string) => w.toLowerCase().replace(/[^\p{L}\p{M}\p{N}]/gu, "");

const DEVANAGARI: Record<string, string> = {
  "क": "k", "ख": "k", "ग": "g", "घ": "g", "ङ": "n", "च": "c", "छ": "c", "ज": "j", "झ": "j", "ञ": "n", "ट": "t", "ठ": "t",
  "ड": "d", "ढ": "d", "ण": "n", "त": "t", "थ": "t", "द": "d", "ध": "d", "न": "n", "प": "p", "फ": "f", "ब": "b", "भ": "b",
  "म": "m", "य": "y", "र": "r", "ल": "l", "व": "v", "श": "s", "ष": "s", "स": "s", "ह": "h", "ं": "n", "ँ": "n",
};

/** The sound skeleton of a word, the same for both scripts: consonants only, aspiration dropped. */
export function skeleton(word: string): string {
  const w = norm(word).normalize("NFD").replace(/़/g, "");   // nukta: ज़ -> ज, ड़ -> ड
  let out = "";
  if (/[ऀ-ॿ]/.test(w)) {
    for (const ch of w) out += DEVANAGARI[ch] ?? "";
  } else {
    out = w.replace(/ch/g, "c").replace(/sh/g, "s").replace(/th/g, "t").replace(/ph/g, "f").replace(/([kgjdb])h/g, "$1")
      .replace(/[cq]/g, "k").replace(/w/g, "v").replace(/x/g, "ks").replace(/z/g, "j").replace(/[^bcdfgjklmnprstvy0-9]/g, "")
      .replace(/k/g, "k");
    if (w.startsWith("ch")) out = "c" + out.slice(1);
  }
  return out.replace(/h/g, "").replace(/(.)\1+/g, "$1");
}

function oneEdit(a: string, b: string): boolean {               // same word, one letter misheard
  if (Math.abs(a.length - b.length) > 1) return false;
  let i = 0, j = 0, edits = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) { i++; j++; continue; }
    if (++edits > 1) return false;
    if (a.length > b.length) i++; else if (b.length > a.length) j++; else { i++; j++; }
  }
  return edits + (a.length - i) + (b.length - j) <= 1;
}

/** `run` appears in `digits` with at most 2 digits different / missing ("29183162" in "6299183162"). */
function nearIn(run: string, digits: string): boolean {
  if (digits.includes(run)) return true;
  if (run.length < 3 || !digits) return false;
  for (let start = 0; start < digits.length; start++)
    for (let len = Math.max(1, run.length - 2); len <= run.length + 2 && start + len <= digits.length; len++)
      if (distance(run, digits.slice(start, start + len)) <= 2) return true;
  return false;
}

function distance(a: string, b: string): number {
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++)
    for (let j = 1; j <= b.length; j++)
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
  return d[a.length][b.length];
}

function same(a: string, b: string): boolean {
  if (a === b) return true;
  const sa = skeleton(a), sb = skeleton(b);
  if (sa.length >= 1 && sa === sb) return true;
  return sa.length >= 3 && sb.length >= 3 && oneEdit(sa, sb);
}

/** The caller's words in what was heard while Tina talked, and their share of everything heard. Echo comes in HER
 *  order: a heard word is hers if it matches one of her next few words (the caller's words come out of that order
 *  and stay). Her "1 2 3 4" may come back as "1234": digits are compared as a run. */
export function callerPart(heard: string, tinaSaid: string): { text: string; share: number } {
  heard = numbersToDigits(heard);            // her "1 2 3 4" came back as "एक दो तीन चार"
  const tina = tinaSaid.split(/\s+/).map(norm).filter(Boolean);
  const tinaDigits = tinaSaid.replace(/\D/g, "");
  let at = 0;
  const words = heard.split(/\s+/).filter((w) => norm(w));
  const kept: string[] = [];
  for (const raw of words) {
    const w = norm(raw);
    if (/^\d+$/.test(w) && w.length >= 2 && nearIn(w, tinaDigits)) {               // her number, run together
      for (let need = w.length; at < tina.length && need > 0; at++) if (/^\d+$/.test(tina[at])) need -= tina[at].length;
      continue;
    }
    const k = tina.slice(at, at + 6).findIndex((t) => same(w, t));
    if (k >= 0) { at += k + 1; continue; }                                            // her next words: echo
    kept.push(raw);
  }
  return { text: kept.join(" "), share: words.length ? kept.length / words.length : 0 };
}

export function echoFree(heard: string, tinaSaid: string): string {
  return callerPart(heard, tinaSaid).text;
}

/** Really the caller (not leftovers of Tina's voice): 3+ words of theirs, a clear share of what was heard. */
export function isCaller(part: { text: string; share: number }, tinaSaid = ""): boolean {
  // While she reads digits out, only real WORDS of the caller count: her digits come back garbled
  const words = part.text.split(/\s+/).filter(Boolean)
    .filter((w) => !(/\d/.test(tinaSaid) && /^[\d०-९]+$|^(एक|दो|तीन|चार|पांच|पाँच|छह|छ|सात|आठ|नौ|शून्य)$/.test(w)));
  return words.length >= 3 && part.share >= 0.4 && !BACKCHANNEL.test(words.join(" "));
}

/** "हाँ", "ok", "hmm", "जी": the caller is listening, not taking the turn (no interruption). */
// Unicode-aware: with \W, every Hindi letter counted as a separator and any Hindi sentence looked like "हाँ"
export const BACKCHANNEL = /^[\s\p{P}]*((haan|han|ha|hmm+|ok(ay)?|ji|achha|acha|right|yes|yeah|हाँ|हां|हम्म|ओके|जी|अच्छा|ठीक|है|सही)[\s\p{P}]*)+$/iu;
