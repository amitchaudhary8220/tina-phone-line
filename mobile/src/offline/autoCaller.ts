// End-to-end tests ON the phone: a pretend caller speaks through the phone's speaker (Android's Hindi voice, a
// different one than Tina's), the phone's microphone and Google's recognizer hear it, Tina's brain answers. The
// whole real path (speaker -> mic -> on-device STT -> brain -> TTS), only the caller is a script. Dev builds
// only: started from the Mac (scripts/phone-test.sh), results in Metro's log as "[autotest]" lines.
//
// The caller isn't a fixed list of lines (Tina's questions come in different orders): it answers what she just
// asked, from a persona (name, reason, number, how fast it talks).

import { phoneDigits, type SavedMessage } from "./brain";
import { englishDigits, NUMBER_CASES, type Persona } from "./personas";
import { numbersToDigits } from "./numbers";
import { digitsOf, type Lang } from "./rules";
import { listenHindi } from "./hindiEar";
import * as testMic from "./testMic";
import { listen, numberHints, sayAs, setNumberHints } from "./voice";

/** Answers what Tina just said, as the persona. */
export class AutoCaller {
  private turn = 0;
  private more: string[];
  private last = "";
  private numberTries = 0;
  constructor(readonly persona: Persona) { this.more = [...(persona.more ?? [])]; }

  /** The caller's next words (and how fast), or null to stay silent. */
  reply(tina: string): { text: string; rate: number } | null {
    const p = this.persona, rate = p.rate ?? 1;
    const say = (text: string, r = rate) => { this.last = text; return { text, rate: r }; };
    if (this.turn++ === 0) return say(p.menu ?? "हाँ", 1);
    if (/लाइन पर|still there|दोबारा|again/i.test(tina) && this.last) return say(/लाइन पर|still there/i.test(tina) ? "हाँ, मैं लाइन पर हूँ" : this.last);
    if (/मदद कर सकती|help you/i.test(tina)) return say(p.opener);
    if (/लिखा है|I have/i.test(tina) && /सही|right/i.test(tina)) {
      const read = digitsOf(tina);
      return say(p.number && read.endsWith(p.number.digits) ? "हाँ, सही है" : "नहीं, ये गलत है", 1);
    }
    if (/इंग्लिश में|in English/i.test(tina) && p.number)
      return say(englishDigits(p.number.digits), 1);
    if (/सिर्फ़|only got|पूरा नंबर|full number|बाकी नंबर/i.test(tina) && p.number)
      return say(p.number.retry ?? p.number.say, ++this.numberTries > 1 ? 0.8 : rate);
    if (/किस नंबर|which number|लिख रही/i.test(tina)) return p.number ? say(p.number.say) : say("हाँ, इसी नंबर पर", 1);
    if (/और कुछ|anything else/i.test(tina)) return say(this.more.shift() ?? p.bye);
    if (/इसी नंबर पर कॉल|call you on this number|this number/i.test(tina))
      return say(p.number ? "नहीं, दूसरे नंबर पर" : "हाँ, इसी नंबर पर", 1);
    if (/नाम|your name/i.test(tina) && /\?/.test(tina)) return say(p.name);
    if (/किस बारे|किस सिलसिले|what.*about|क्या बताना|क्या काम/i.test(tina)) return say(p.reason);
    return say(this.last || p.opener);
  }

  /** The verdict after the call, logged as one line. */
  verdict(saved: SavedMessage | null, why: string): string {
    const e = this.persona.expect, bad: string[] = [];
    if (!saved && !e.noMessage) bad.push("no message saved");
    else if (saved && e.noMessage) bad.push("a message was saved");
    else if (saved) {
      if (e.name && !(saved.name ?? "").includes(e.name.split(" ")[0])) bad.push(`name "${saved.name}" (wanted ${e.name})`);
      if (e.callback && !digitsOf(saved.callback ?? "").endsWith(e.callback)) bad.push(`number ${saved.callback} (wanted ${e.callback})`);
      if (e.urgent && !saved.urgent) bad.push("not marked urgent");
    }
    if (e.end === "done" && !/Tina ended the call$/.test(why)) bad.push(`ended: ${why}`);
    if (e.end === "abuse" && !/abusive/.test(why)) bad.push(`ended: ${why}`);
    if (e.end === "no_name" && !/no name/.test(why)) bad.push(`ended: ${why}`);
    return bad.length ? `✗ ${bad.join(" · ")}` : "✓";
  }
}

/** Speaks each number through the speaker and listens like Tina does ("number" mode); logs what came out. */
export async function numberHearingTest(onDevice: boolean, only?: string, ear?: Lang | "indic", hints = true): Promise<string> {
  const before = numberHints;
  setNumberHints(hints);
  try { return await numberTest(onDevice, only, ear, hints); } finally { setNumberHints(before); }
}

async function numberTest(onDevice: boolean, only: string | undefined, ear: Lang | "indic" | undefined, hints: boolean): Promise<string> {
  let ok = 0, n = 0;
  for (const c of NUMBER_CASES) {
    if (only && !c.style.toLowerCase().includes(only.toLowerCase())) continue;
    n++;
    const listening = ear === "indic" ? listenHindi(() => {}, 8, "number") : listen(ear ?? c.lang, onDevice, () => {}, 8, "number");
    await new Promise((r) => setTimeout(r, 900));
    if (!(testMic.active && ear === "indic" && await testMic.playLine(c.say, c.rate))) await sayAs(c.say, c.lang, c.rate);
    const heard = await listening.done;
    const text = "text" in heard ? heard.text : "";
    const got = phoneDigits(numbersToDigits(text));
    const good = got.endsWith(c.digits);
    if (good) ok++;
    console.log(`[autotest] number ${good ? "✓" : "✗"} [${ear ?? c.lang}] ${c.style} (rate ${c.rate}): heard "${text}" -> ${got || "-"}${good ? "" : ` (wanted ${c.digits})`}`);
    await new Promise((r) => setTimeout(r, 800));
  }
  const line = `[autotest] numbers heard with ${ear ?? "hi"}${hints ? "" : " (no hints)"}: ${ok}/${n} right`;
  console.log(line);
  return line;
}

export { CALLER_ID, PERSONAS, type Persona } from "./personas";
