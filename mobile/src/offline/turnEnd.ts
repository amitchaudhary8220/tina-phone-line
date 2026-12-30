// "Is the caller done?" from the words, not only from a long pause. The phone app's small version of the
// Smart Turn idea (the Mac server runs Pipecat's Smart Turn v3, an audio model; on the phone its onnxruntime
// would clash with sherpa-onnx's). A finished sentence ends the turn at the first short pause (0.3 s), an
// unfinished one ("मेरा नाम है…", "मेरा नंबर है 99 18…") waits for more. Used by both ears (hindiEar.ts, voice.ts).

import { numbersToDigits } from "./numbers";

/** Words a sentence can't end on: the rest is coming ("मेरा नाम है" ... "अंकित चौधरी" came as two pieces) */
export const UNFINISHED = /(\b(my name is|name is|this is|i am|i'm|number is|it's|is|and|or|the|to|on|about|of|for)|मेरा नाम है|नाम है|मेरा नंबर|नंबर है|मैं|और|या|के|की|का|को|पर|से)[\s.,।!?]*$/i;

// How a finished Hindi / English sentence usually ends: a verb ending, a thanks, a yes / no, "please". Ending a
// turn too early is worse than 0.5 s more waiting (Tina would answer half a sentence), so these are strict:
// not "जी" ("मुझे अमित जी" ... "से बात करनी है"), not "चाहता" ("मैं चाहता" ... "हूँ कि"), English as whole words.
const FINAL_HI = /(है|हैं|हूँ|हूं|था|थी|थे|थीं|करें|करिए|करिये|कीजिए|कीजिये|दीजिए|दीजिये|बताइए|बताइये|बोलिए|चाहिए|धन्यवाद|धनयवाद|शुक्रिया|नहीं|हाँ|हां|बस|सही|गलत|ठीक)[\s.,।!?]*$/;
const FINAL_EN = /\b(please|thanks|thank you|bye|okay|ok|right|correct|yes|no|fine|that'?s it|that'?s all|that'?s right)[\s.,!?]*$/i;
const FINAL = { test: (t: string) => FINAL_HI.test(t) || FINAL_EN.test(t) || /^[\s\p{P}]*(हाँ|हां|जी)\s+जी[\s\p{P}]*$/u.test(t) };

const digits = (text: string) =>
  numbersToDigits(text).replace(/\b\d{1,2}[:.]\d{2}\b/g, "").replace(/\D/g, "");
const phoneLength = (d: string) => d.length === 10 || (d.length === 11 && d[0] === "0") || (d.length === 12 && d.startsWith("91"));

/** Done talking, judging by the words so far. mode: what Tina asked (voice.ts ListenMode). */
export function sentenceDone(text: string, mode: "short" | "normal" | "number"): boolean {
  const t = text.trim();
  // "हाँ, इसी नंबर पर" / "नहीं, दूसरे नंबर पर" answer "should he call you on this number?": complete, though "पर"
  if (/(इसी|इस|यही|उसी|दूसरे|दूसरा|अलग)\s+(नंबर|फ़ोन|फोन)?\s*पर[\s\p{P}]*$/u.test(t) && !digits(t)) return true;
  if (!t || UNFINISHED.test(t)) return false;
  const d = digits(t);
  if (mode === "number") return phoneLength(d) || (d.length === 0 && FINAL.test(t));   // a whole number, or "नहीं, इसी पर"
  if (d.length >= 3 && d.length < 10) return false;                                    // part of a number
  if (mode === "short") return t.split(/\s+/).length <= 4 || FINAL.test(t);
  return t.split(/\s+/).length >= 2 && FINAL.test(t);
}
