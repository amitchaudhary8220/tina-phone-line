// A call to Tina with everything on the phone: listen (Google on-device STT) -> think (TinaBrain with Qwen3
// 1.7B in llama.cpp) -> speak (Android TTS), one turn at a time. Same events as the server call (TinaCall), so
// the screen is the same. Saved messages go to the phone's own inbox (AsyncStorage).

import AsyncStorage from "@react-native-async-storage/async-storage";

import { EndReason, Reply, SavedMessage, Status, TinaBrain } from "./brain";
import { complete, loadModel, stopGuess, warm } from "./model";
import type { Lang } from "./rules";
import type { AutoCaller } from "./autoCaller";
import * as testMic from "./testMic";
import { BACKCHANNEL, callerPart, isCaller } from "./echo";
import TinaHearing from "../../modules/tina-hearing";
import * as callLog from "./callLog";
import * as callMic from "./callMic";
import * as voiceLock from "./voiceLock";
import { hindiEarReady, lastTurn, listenHindi, loadHindiEar, resumed, spotWord, watchCaller } from "./hindiEar";
import { lastHeardAt, type ListenMode, LOCALE, listen, overhear, sayLines, prepareEars, prepareMouth, say, sayAs, stopListening, stopTalking } from "./voice";

/** A line on the call screen: the caller's words, Tina's, or a note ("📝 Message saved") */
export type Bubble = { who: "caller" | "tina" | "note"; text: string; interrupted?: boolean; at: number };

/** Every word of `heard` was in what Tina just said: her own voice back through the mic, not the caller.
 *  "लिखा है क्या" (from her "मैंने … लिखा है। क्या यह सही है?") slipped past the order-aware echo filter after the
 *  digits and was added to the caller's "हाँ, सही है". */
// (nasal marks dropped on both sides: her "मीटिंग में हैं" came back as "मीटिंग में है")
const norm = (t: string) => t.toLowerCase().replace(/[़ँं]/g, "").replace(/[^\p{L}\p{M}\p{N}\s]/gu, " ")      // \p{M}: Hindi vowel signs (without them "हाँ" and "है" were both "ह")
  .split(/\s+/).filter(Boolean);
function onlyTinasWords(heard: string, tinaSaid: string): boolean {
  const hers = new Set(norm(tinaSaid));
  const words = norm(heard);
  return words.length > 0 && words.every((w) => hers.has(w) || /^\d+$/.test(w));
}

export interface CallEvents {
  onState(state: "calling" | "connected" | "ended", why?: string): void;
  onBubble(bubble: Bubble): void;
  onInterim(text: string | null): void;              // the caller's words while they're still talking
}

const INBOX = "tina-offline-inbox";
const MAX_SECONDS = 300;
// Android's recognizer gives up after ~1.5 s without speech (seen in the emulator): Tina keeps listening
// quietly until this much real silence before "are you still there?"
const QUIET_SECONDS = 8;
// After the language menu: the answer is one word, said at once; 4 s of nothing and the menu is said again
const MENU_QUIET_SECONDS = 4;

export async function readInbox(): Promise<SavedMessage[]> {
  try { return JSON.parse((await AsyncStorage.getItem(INBOX)) ?? "[]"); } catch { return []; }
}

async function keep(message: SavedMessage) {
  const all = (await readInbox()).filter((m) => m.id !== message.id);
  await AsyncStorage.setItem(INBOX, JSON.stringify([message, ...all].slice(0, 100)));
}

export async function clearInbox() {
  await AsyncStorage.removeItem(INBOX);
}

const ENDED: Record<EndReason, string> = {
  done: "Tina ended the call", spam: "Tina ended the call: spam", wrong_number: "Tina ended the call: wrong number",
  silence: "Tina hung up: nobody spoke", rejected: "Rejected: this number is blocked",
  abuse: "Tina ended the call: abusive caller",
  no_name: "Tina ended the call: no name given",
};

const FILLER: Record<Lang, string[]> = { en: ["One moment.", "Okay.", "Sure."], hi: ["एक पल।", "जी।", "ठीक है।"] };
// The "fast" switch: a short "जी" / "Okay" right away when the answer isn't ready at once (people do that)
const ACK: Record<Lang, string> = { en: "Okay.", hi: "जी।" };
const ACK_AFTER_MS = 150;

export type OfflineEvents = CallEvents & { onSpeaking(tina: boolean): void; onThinking(on: boolean): void };

export class OfflineCall {
  muted = false;
  /** Full duplex: Tina listens while she talks (what the caller says isn't lost; real speech interrupts her). */
  fullDuplex = true;
  /** A test caller speaking through the speaker (autoCaller.ts, dev builds): answers what Tina just said. */
  autoCaller: AutoCaller | null = null;
  /** Who hears Hindi: AI4Bharat's IndicConformer (hindiEar.ts) or Google's on-device recognizer. English: Google. */
  hindiEar: "indic" | "google" = "indic";
  /** The speed features (smart end of turn, early thinking on IndicConformer's words, an instant "जी", more
   *  answers by code). Off: Tina as before, for comparing (scripts/phone-test.sh suite indic slow). */
  fast = true;
  private indic = false;
  private saved: SavedMessage | null = null;
  private queued = "";
  private lastReply: Reply | null = null;   // said again after an interruption that was only noise
  private phantoms = new Set<string>();      // "caller" words that turned out to be artifacts
  private lastOverheard = "";
  private lastLine = "";
  private repeats = 0;                       // what the caller said while Tina talked, answered next
  private barged = false;                    // ... and it interrupted her: the caller may still be talking
  private langNow: () => Lang = () => "hi";
  private fillers = 0;
  private stopped = false;
  private started = Date.now();
  private onDevice: Record<Lang, boolean> = { en: false, hi: false };
  /** The call mic (callMic.ts): where the caller's next turn starts (Tina stopped, or they started over her) */
  private micFrom: number | undefined;
  private spokeUntil = 0;                    // ... and where Tina's last line ended
  private ear: { stop: () => void } | null = null;   // listening now (stopped when the call ends)
  /** The caller went on after their turn ended (while Tina thought, or in her first 2.5 s): what they said
   *  before, Tina's memory before it (undo), and her answer to it (said after all if nothing more comes) */
  private mergeWith: { text: string; restore: () => void; reply?: Reply } | null = null;
  private turn: { text: string; restore: () => void } | null = null;   // the turn Tina is answering now
  private merges = 0;                        // in a row: a caller who never stops still gets an answer
  private brain: TinaBrain | null = null;

  constructor(private settings: { callerId: string; status: Status; until: string }, private events: OfflineEvents) {}

  private bubble(who: Bubble["who"], text: string) {
    this.events.onBubble({ who, text, at: (Date.now() - this.started) / 1000 });
  }

  async start(): Promise<void> {
    callLog.begin();                               // this call's log, kept on the phone (callLog.ts)
    this.events.onState("calling");
    const ears = await prepareEars();
    if (!ears.ok) return this.end("Microphone permission was not granted");
    for (const lang of ["en", "hi"] as Lang[]) this.onDevice[lang] = ears.onDevice && !ears.missing.includes(LOCALE[lang]);
    if (ears.missing.length)
      this.bubble("note", `Offline speech pack missing (${ears.missing.join(", ")}): using Google's online recognition. ` +
                          `"Prepare voices & speech" in the settings downloads it`);
    await prepareMouth();
    // The call goes on when the app leaves the screen (a WhatsApp message, the home button): Android's mic and
    // CPU stay on for a foreground service ("Tina is on a call"); before, a call froze in the middle
    TinaHearing?.keepCallAlive?.(true).then((ok) => console.log(`[tina] call runs in the background too: ${ok}`)).catch(() => {});
    this.indic = this.hindiEar === "indic" && await hindiEarReady();
    if (this.indic) loadHindiEar().catch(() => { this.indic = false; });
    console.log(`[tina] Hindi hearing: ${this.indic ? "IndicConformer" : "Google"}`);
    // A new caller: nobody's voice known (the last call's voice once locked out a test caller's)
    voiceLock.newCall().catch(() => {});
    // One microphone for the whole call, with Android's call processing (callMic.ts). Not in replay tests.
    if (this.indic && !testMic.active) {
      try { console.log(`[tina] call mic open: ${(await callMic.start()).join(", ") || "no call processing on this phone"}`); }
      catch (e: any) { console.log(`[tina] call mic failed (${e?.message ?? e}): a recorder per turn`); }
    }
    const model = loadModel();                 // loads while Tina says the greeting
    model.catch(() => {});

    console.log(`[tina] speed features: ${this.fast ? "on" : "off"}`);
    // The summary for the inbox (schema "text") is written in the background while the caller talks: on 2 threads,
    // so Hindi hearing keeps its share of the phone (on 4, transcribing 3 s of speech took 2.4 s instead of 0.3)
    const brain = new TinaBrain((m, s, speculative) => complete(m, s, { speculative, ...((s as any).type === "text" ? { threads: 2 } : {}) }), this.settings.callerId, this.settings.status, this.settings.until, (m) => {
      this.saved = m;
      keep(m).catch(() => {});
    });
    this.langNow = () => brain.lang ?? "hi";
    this.brain = brain;
    brain.codeFirst = this.fast;
    this.started = Date.now();
    console.log("[tina] call connected");
    this.events.onState("connected");
    const greeting = brain.greeting();
    model.then(() => warm(brain.warmMessages())).catch(() => {});   // loads (or pre-reads) the shared prompt start
    if (await this.speak(greeting)) return;

    let silences = 0, errors = 0;
    let menuRepeated = false;
    let waitLonger = 0;                              // "एक मिनट रुकिए": the next silence may be long
    const quietFor = () => (brain.atMenu && !menuRepeated ? MENU_QUIET_SECONDS : Math.max(QUIET_SECONDS, waitLonger));
    let quietSince = Date.now();
    while (!this.stopped) {
      if ((Date.now() - this.started) / 1000 > MAX_SECONDS) {
        await this.speak({ ...brain.silenceBye(), end: "done" });
        return;
      }
      // Before the caller chose, listen in Hindi: Google's hi-IN recognizer writes Hindi in Devanagari and still
      // catches "English" (इंग्लिश). With en-IN a Hindi answer came out as English words: Tina answered in English.
      const lang = brain.lang ?? "hi";
      // English: Google's recognizer, which needs the microphone to itself
      if (lang !== "hi" && callMic.on) { await callMic.stop(); console.log("[tina] English: call mic closed, Google listens"); }
      if (!callMic.on) await new Promise((r) => setTimeout(r, 250));      // give Android a moment to free the last session
      // Thinking starts early: when the partial words stop changing for a moment, the model already reads them
      let pause: ReturnType<typeof setTimeout> | null = null;
      // IndicConformer's words at a pause (paused = true) are a pause already: thinking starts at once
      // With IndicConformer only at its pause check: its partials come every second, so "unchanged for 0.4 s" was
      // mid-sentence, and the model then took the phone's CPU from the hearing while the caller still talked
      const hindiEar = lang === "hi" && this.indic;
      const onPartial = (partial: string, paused?: boolean) => {
        this.events.onInterim(partial);
        if (pause) clearTimeout(pause);
        if (paused && this.fast) brain.think(partial);
        else if (!hindiEar) pause = setTimeout(() => brain.think(partial), 400);
      };
      resumed.handler = stopGuess;
      // What the caller said while Tina talked: a short answer ("हाँ" to the menu) is answered without listening
      // again; after an interruption, the rest of what they're saying is added
      const queued = this.queued, barged = this.barged;
      this.queued = "";
      this.barged = false;
      let heard: Awaited<ReturnType<typeof listen>["done"]>;
      let listened = false;
      const meaningful = queued && (!BACKCHANNEL.test(queued) || brain.expectShort);
      if (meaningful && !barged) heard = { text: queued };
      else {
        const ear = this.listen(lang, onPartial, quietFor(), brain.listenMode);
        listened = true;
        const line = this.autoCaller?.reply(this.lastLine);
        if (line) setTimeout(async () => {
          // Replay tests: the recording goes into the Hindi ear (testMic.ts); else through the speaker
          const replayed = testMic.active && lang === "hi" && this.indic && await testMic.playLine(line.text, line.rate);
          console.log(`[autotest] caller says (speed ${line.rate}${replayed ? ", replayed" : ""}): ${line.text}`);
          if (!replayed) sayAs(line.text, lang, line.rate);
        }, 900);
        heard = await ear.done;
        if (meaningful && barged) {
          if ("text" in heard) heard = { text: `${queued} ${heard.text}` };
          else if (this.lastReply) {
            // Interrupted, then nothing: it was noise (the phantom "मान्य नॉट कनऊ" at the start of her read-back).
            // Dropped, and she says her line again, this time without listening (no loop).
            console.log(`[tina] interruption with nothing after it: "${queued}" dropped, Tina goes on`);
            this.phantoms.add(queued.trim());
            const again = this.lastReply;
            this.lastReply = null;
            if (await this.speak({ ...again, notes: [] }, false)) return;
            quietSince = Date.now();
            continue;
          }
        }
      }
      if (pause) clearTimeout(pause);
      this.events.onInterim(null);
      if (this.stopped) return;
      if (this.mergeWith && !("text" in heard)) {
        const m = this.mergeWith;
        this.mergeWith = null;
        if (m.reply) {                               // it was a noise after all: her answer, as it was
          console.log("[tina] nothing more came: Tina's answer after all");
          if (await this.speak(m.reply)) return;
          quietSince = Date.now();
          continue;
        }
      }
      if ("error" in heard) {
        if (/language-not-supported|not-allowed|service/.test(heard.error) && this.onDevice[lang]) {
          this.onDevice[lang] = false;      // no offline pack after all: Google's online recognition
          this.bubble("note", `Offline ${LOCALE[lang]} recognition unavailable: switching to online`);
        } else if (++errors >= 3) {            // never end in silence: say goodbye first
          await this.speak({ ...brain.silenceBye(), end: undefined });
          return this.end(`Speech recognition failed: ${heard.error}`);
        }
        continue;
      }
      if ("silence" in heard) voiceLock.startOverIfLost();
      if ("silence" in heard || this.muted) {
        if (this.muted || Date.now() - quietSince < quietFor() * 1000) continue;     // listen again, quietly
        // Nobody answered the menu: they may have said "Yes" over it (Tina doesn't listen during the greeting).
        // The menu again, once, after a short wait, rather than "are you still there?"
        if (brain.atMenu && !menuRepeated) {
          menuRepeated = true;
          console.log("[tina] no answer to the menu: saying it again");
          if (await this.speak(brain.menuAgain())) return;
          quietSince = Date.now();
          continue;
        }
        silences++;
        if (silences < 2) {
          if (await this.speak(brain.stillThere())) return;
          quietSince = Date.now();
          continue;
        }
        // "I can't hear anything, goodbye", but listening a few seconds more: a caller saying "hello hello" over
        // it keeps the call (Tina doesn't hear while she talks, so the call used to end anyway)
        if (await this.speak({ ...brain.silenceBye(), end: undefined })) return;
        const lastChance = await this.listen(brain.lang ?? "hi", (p) => this.events.onInterim(p), 5).done;
        this.events.onInterim(null);
        if (this.stopped) return;
        if (!("text" in lastChance)) return this.end("Tina hung up: nobody spoke");
        silences = 0;
        console.log(`[tina] caller (after the goodbye): ${lastChance.text}`);
        this.bubble("caller", lastChance.text);
        const onlyHello = /^[\s\p{P}]*((hello|hallo|helo|hi|haan|हैलो|हेलो|हलो|हाँ|हां|जी)[\s\p{P}]*)+$/iu.test(lastChance.text);
        if (await this.speak(onlyHello ? brain.backOnLine() : await brain.hear(lastChance.text))) return;
        quietSince = Date.now();
        continue;
      }
      silences = errors = 0;
      if (this.mergeWith) {
        // "मेरा नाम अंकित" … (Tina thinks) … "चौधरी, पेमेंट के बारे में": one sentence, heard as one, with Tina's
        // memory from before the first part (it was answered on half the sentence)
        const m = this.mergeWith;
        this.mergeWith = null;
        m.restore();
        heard = { text: `${m.text} ${heard.text}` };
        console.log("[tina] the caller went on: both parts heard as one sentence");
      }
      console.log(`[tina] caller: ${heard.text}`);
      // The voice lock learns the caller's voice from their answer to the menu (a person talking nearby doesn't
      // say "हाँ" / "Yes" to it), else from their first sentence after it; then each sentence refines it
      if (listened && lang === "hi" && this.indic && callMic.on &&
          (voiceLock.knows() || !brain.atMenu || /(हाँ|हां|हा|यस|येस|yes|हिंदी|hindi|इंग्लिश|english)/i.test(heard.text)))
        voiceLock.learn(lastTurn.audio).catch(() => {});
      this.bubble("caller", heard.text);
      this.events.onThinking(true);
      let reply: Reply;
      // When the caller stopped talking (the ear's last sound), to time how fast Tina answers
      const stoppedAt = !listened ? 0 : lang === "hi" && this.indic ? lastTurn.stoppedAt : lastHeardAt;
      let firstSound = 0, firstWhat = "";
      // No dead air: if the answer isn't ready at once, a short "जी" (fast), or "One moment" after a second
      let filler: Promise<void> | null = null;
      const fillerTimer = setTimeout(() => {
        const lang = brain.lang ?? "en";
        this.events.onSpeaking(true);
        firstSound ||= Date.now();
        firstWhat ||= "acknowledgement";
        const line = this.fast ? ACK[lang] : FILLER[lang][this.fillers++ % FILLER[lang].length];
        filler = say(line, lang).then(() => this.events.onSpeaking(false));
      }, this.fast ? ACK_AFTER_MS : 1000);
      // While Tina thinks, the call mic still listens: the caller going on (their voice, real words, not the
      // echo of her "जी") means the turn wasn't over. Her answer is then not said (see mergeWith).
      const restore = brain.snapshot();
      const wentOn = { at: -1, text: "" };
      const ackWords = `${ACK[lang]} ${FILLER[lang].join(" ")}`;
      // (from where the caller's turn ended, never before Tina's last line ended: her own voice isn't the caller)
      const goingOn = callMic.on && lang === "hi" && this.indic && this.fullDuplex && this.merges < 3
        ? watchCaller(Math.max(lastTurn.endPos, this.spokeUntil) || callMic.now(), (text) => {
            const part = callerPart(text, ackWords).text.trim();
            return part.replace(/[^\p{L}]/gu, "").length >= 2 && !onlyTinasWords(part, ackWords) ? "barge" : "no";
          }, (text, at) => {
            wentOn.at = at;
            wentOn.text = text;
            stopTalking();                             // her "जी", if it's playing
          })
        : null;
      try {
        await model;
        reply = await brain.hear(heard.text);
      } catch (e: any) {
        goingOn?.stop();
        clearTimeout(fillerTimer);
        this.events.onThinking(false);
        await this.speak({ ...brain.silenceBye(), end: undefined });
        return this.end(`The model failed: ${e?.message ?? e}`);
      }
      goingOn?.stop();
      clearTimeout(fillerTimer);
      const answerAt = Date.now();
      if (filler) await filler;
      if (wentOn.at >= 0) {
        this.merges++;
        console.log(`[tina] the caller went on while Tina thought ("${wentOn.text}"): listening to the rest`);
        this.events.onThinking(false);
        this.mergeWith = { text: heard.text, restore, reply };
        this.micFrom = wentOn.at;
        quietSince = Date.now();
        continue;
      }
      this.events.onThinking(false);
      firstSound ||= Date.now();
      firstWhat ||= "answer";
      if (stoppedAt) {
        console.log(`[tina] ⏱ you stopped -> Tina's first sound ${firstSound - stoppedAt} ms (${firstWhat}), ` +
                    `answer ready ${answerAt - stoppedAt} ms (turn ended ${(lang === "hi" && this.indic ? lastTurn.doneAt : stoppedAt) - stoppedAt} ms after your last sound)`);
      }
      this.merges = 0;
      waitLonger = reply.waitSeconds ?? 0;
      this.turn = { text: heard.text, restore };
      const over = await this.speak(reply);
      this.turn = null;
      if (over) return;
      quietSince = Date.now();                     // the caller's turn starts when Tina stops talking
    }
  }

  /** One sentence from the caller: IndicConformer for Hindi (when downloaded), else Google. */
  private listen(lang: Lang, onPartial: (text: string, paused?: boolean) => void, quietSeconds: number, mode: ListenMode = "normal") {
    const from = this.micFrom;
    this.micFrom = undefined;
    const ear = lang === "hi" && this.indic ? listenHindi(onPartial, quietSeconds, mode, this.fast, from)
                                            : listen(lang, this.onDevice[lang], onPartial, quietSeconds, mode, this.fast);
    this.ear = ear;
    return ear;
  }

  /** Says the reply; true if the call is over. */
  private async speak(reply: Reply, overhearing = true): Promise<boolean> {
    // The same line 3 times in a row: something keeps interrupting her; listening while talking goes off
    const line = reply.say.map((l) => l.text).join(" ");
    this.repeats = line && line === this.lastLine ? this.repeats + 1 : 0;
    this.lastLine = line;
    if (this.repeats >= 2 && this.fullDuplex) {
      this.fullDuplex = false;
      console.log("[tina] the same line 3 times: listening while talking is off for this call");
    }
    if (reply.say.length && !reply.end) this.lastReply = reply;
    if (line && this.brain && !/^जी, मैंने कहा|^I said/.test(line)) this.brain.lastLine = line;
    reply.notes.forEach((n) => this.bubble("note", n));
    if (reply.say.length) {
      this.bubble("tina", reply.say.map((l) => l.text).join(" "));
      console.log(`[tina] says: ${reply.say.map((l) => l.text).join(" ")}`);
    }
    const tinaSaid = reply.say.map((l) => l.text).join(" ");
    const lang = this.langNow();
    let barged = false;
    // Listening while talking. Not during a goodbye (the call is ending), and not during the greeting: over a
    // loudspeaker the phone heard its own greeting, written in Hindi letters ("ही थीस आईएस टीना…हिंदी के लिए"), the
    // echo filter didn't know it, and it answered the menu with "Hindi". That needs echo cancellation first.
    // (not in replay tests: the caller's audio goes straight into the ear, and Google overhearing the room glued
    // its talk, "अल्ट्रा एचडी", to the test caller's words)
    const listening = overhearing && this.fullDuplex && reply.say.length && !reply.end && reply.interruptible !== false && !testMic.active;
    const startedAt = Date.now();
    // The call mic (Hindi): the caller's voice over Tina, found in the echo-cancelled audio (watchCaller), from
    // the end of their last turn on (words said while she thought count too)
    let lineNow = 0;
    const watching = callMic.on && this.fullDuplex && reply.say.length > 0 && !reply.end;
    const hers = `${tinaSaid} ${ACK[lang]} ${FILLER[lang].join(" ")}`;     // her words, with the "जी" said while thinking
    const heardOver = !watching ? null : watchCaller(Math.max(lastTurn.endPos, this.spokeUntil), (text) => {
      // The language menu (said in full): only "Yes" over the Hindi line counts (the English line has "Yes" in it)
      if (reply.interruptible === false)
        return reply.menuAt !== undefined && lineNow >= reply.menuAt && /(^|\s)(यस|येस|यश|yes|yeah)(\s|$)/i.test(text) ? "barge" : "no";
      // (no "first 1.5 s" rule here: that was Google's start-up noise; words said while she thought come first)
      const part = callerPart(text, hers);
      if (!part.text.trim() || this.phantoms.has(part.text.trim()) || onlyTinasWords(part.text, hers)) return "no";
      if (/^[\s\p{P}]*(हाँ|हां|जी हाँ|yes|yeah|no|नहीं|सही है|गलत)[\s\p{P}]*$/iu.test(part.text)) return "keep";
      return isCaller(part, tinaSaid) ? "barge" : "no";
    }, (text, at) => {
      barged = true;
      this.micFrom = at;
      console.log(`[tina] interrupted by the caller: "${text}" (listening from where they started)`);
      // In her first 2.5 s: her answer was to half a sentence; what they say now is heard with it, as one
      if (this.turn && Date.now() - startedAt < 2500 && !reply.end) {
        this.mergeWith = { text: this.turn.text, restore: this.turn.restore };
        console.log("[tina] (right as she began: her answer was to half a sentence, both parts heard as one)");
      }
      stopTalking();
    });
    const ear = listening && !watching ? overhear(lang, this.onDevice[lang], (heard) => {
      const part = callerPart(heard, tinaSaid);
      // Not in her first 1.5 s (start-up noise: "मान्य नॉट कनऊ" appeared as each read-back began), unless the caller
      // clearly talks (5+ words); never a phrase already caught as a phantom in this call
      const early = Date.now() - startedAt < 1500 && part.text.split(/\s+/).filter(Boolean).length < 5;
      if (!barged && !early && !this.phantoms.has(part.text.trim()) && isCaller(part, tinaSaid) && !onlyTinasWords(part.text, tinaSaid)) {
        barged = true;                                   // real speech over Tina: she stops (barge-in)
        console.log(`[tina] interrupted by the caller: ${part.text} (${Math.round(part.share * 100)}% not her)`);
        stopTalking();
      }
    }) : null;
    // The language menu: "Yes" said over the Hindi line ("हिंदी के लिए…") means English, at once
    let spotter: { stop: () => void } | null = null;
    let menuYes = "";
    if (!this.stopped) {
      this.events.onSpeaking(true);
      const t0 = Date.now();
      await sayLines(reply.say, (i) => {
        lineNow = i;
        if (reply.interruptible === false && i > 0) console.log(`[tina] line ${i + 1} started ${Date.now() - t0} ms after the first`);
        if (i === reply.menuAt && this.indic && this.fullDuplex && !watching) {
          spotter = spotWord(/(^|\s)(यस|येस|यश|yes|yeah)(\s|$)/i, () => { menuYes = "Yes"; stopTalking(); });
        }
      });
      (spotter as { stop: () => void } | null)?.stop();
      if (menuYes) {
        console.log("[tina] the caller said Yes over the Hindi menu: English, at once");
        this.queued = menuYes;
        this.barged = false;
      }
    }
    this.events.onSpeaking(false);
    if (heardOver) {
      const kept = heardOver.stop();
      this.spokeUntil = callMic.now();
      if (barged) this.bubble("note", "You spoke: Tina stopped to listen");
      else {
        this.micFrom = this.spokeUntil = callMic.now();   // the caller's turn starts where Tina stopped
        this.queued = kept;                            // "हाँ" said over her end: the answer
        this.barged = false;
        if (kept) console.log(`[tina] kept from while Tina talked: "${kept}"`);
      }
    }
    if (ear) {
      const heard = await ear.stop();
      const part = callerPart(heard, tinaSaid);
      // Kept for the next turn: real speech, or a clear yes / no said over her ("हाँ" to "is that right?")
      const answer = /^[\s\p{P}]*(हाँ|हां|जी हाँ|yes|yeah|no|नहीं|सही है|गलत)[\s\p{P}]*$/iu.test(part.text);
      const phantom = this.phantoms.has(part.text.trim()) || (part.text.trim() && part.text.trim() === this.lastOverheard);
      if (part.text.trim()) this.lastOverheard = part.text.trim();
      if (phantom && part.text.trim()) this.phantoms.add(part.text.trim());       // the same "caller" words twice: an artifact
      // A clear yes / no is always the caller's; anything made only of Tina's own words is her echo
      this.queued = !phantom && (answer || (isCaller(part, tinaSaid) && !onlyTinasWords(part.text, tinaSaid))) ? part.text.trim() : "";
      this.barged = barged;
      if (heard) console.log(`[tina] heard while talking: "${heard}" → the caller's: "${part.text}" (${Math.round(part.share * 100)}%) → kept: "${this.queued}"`);
      if (barged) this.bubble("note", "You spoke: Tina stopped to listen");
    }
    if (reply.end) {
      this.end(ENDED[reply.end]);
      return true;
    }
    return this.stopped;
  }

  hangUp() {
    this.end("You ended the call");
  }

  private end(why: string) {
    if (this.stopped) return;
    this.stopped = true;
    stopListening();
    stopTalking();
    this.brain?.finish();                          // the summary for the inbox, now that nobody needs the CPU
    this.ear?.stop();                              // a Hindi listener kept running into the next call
    callMic.stop();
    TinaHearing?.keepCallAlive?.(false).catch(() => {});
    this.events.onSpeaking(false);
    this.events.onThinking(false);
    this.events.onState("ended", why);
    setTimeout(() => callLog.end(why), 500);       // (after the autotest verdict below is logged)
    if (this.autoCaller) {
      const p = this.autoCaller.persona;
      console.log(`[autotest] call ${p.id} (${p.about}): ${this.autoCaller.verdict(this.saved, why)} · saved: ` +
                  (this.saved ? `${this.saved.name} | ${this.saved.reason} | ${this.saved.callback}${this.saved.urgent ? " | urgent" : ""}` : "-"));
    }
  }
}
