// Ears and mouth on the phone, both built into Android and offline:
//   hearing: Google's on-device speech recognition (Hindi + Indian English packs, downloaded once)
//   voice:   Android's text-to-speech (Google's Hindi and Indian English voices)
// One turn at a time: Tina doesn't listen while she talks (the phone would hear her own voice).

import * as Speech from "expo-speech";
import { ExpoSpeechRecognitionModule } from "expo-speech-recognition";

import { HINDI_NUMBER_WORDS, mergeDigits, numbersToDigits } from "./numbers";
import { sentenceDone, UNFINISHED } from "./turnEnd";
import type { Lang } from "./rules";

export const LOCALE: Record<Lang, string> = { en: "en-IN", hi: "hi-IN" };

/** A sentence that sounds unfinished: "my name is", "मेरा नाम है", "मेरा नंबर है", "and", "और". */
export { UNFINISHED } from "./turnEnd";

export type Heard = { text: string } | { silence: true } | { error: string };

/** A promise that gives up after `seconds` with `fallback`: on the Nothing Phone (2a) Plus (Android 16) Android
 *  answered the speech-pack check but the answer never reached the app, and the call waited at "Calling…". */
export function withTimeout<T>(promise: Promise<T>, seconds: number, fallback: T, what: string): Promise<T> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => { console.log(`[tina] ${what}: no answer in ${seconds} s, going on`); resolve(fallback); }, seconds * 1000);
    promise.then((v) => { clearTimeout(timer); resolve(v); }, (e) => {
      clearTimeout(timer);
      console.log(`[tina] ${what} failed: ${e?.message ?? e}`);
      resolve(fallback);
    });
  });
}

/** Microphone permission, and whether the offline packs for Hindi and Indian English are on the phone. */
export async function prepareEars(): Promise<{ ok: boolean; onDevice: boolean; missing: string[] }> {
  const permission = await withTimeout(ExpoSpeechRecognitionModule.requestPermissionsAsync(), 30,
                                       { granted: true } as any, "microphone permission");
  if (!permission.granted) return { ok: false, onDevice: false, missing: [] };
  const onDevice = ExpoSpeechRecognitionModule.supportsOnDeviceRecognition();
  console.log(`[tina] on-device recognition: ${onDevice}`);
  if (!onDevice) return { ok: true, onDevice: false, missing: [] };
  // No answer: assume the packs are there (they were, on the phone where the answer got lost)
  const { installedLocales } = await withTimeout(ExpoSpeechRecognitionModule.getSupportedLocales({}), 3,
                                                 { locales: [], installedLocales: Object.values(LOCALE) }, "speech pack check");
  const installed = installedLocales.map((l) => l.toLowerCase().replace("_", "-"));
  const missing = Object.values(LOCALE).filter((l) => !installed.includes(l.toLowerCase()));
  console.log(`[tina] installed speech packs: ${installed.join(", ")} · missing: ${missing.join(", ") || "none"}`);
  return { ok: true, onDevice: true, missing };
}

/** Ask Android to download an offline speech pack (it may show its own dialog). */
export async function downloadSpeechPack(locale: string) {
  return ExpoSpeechRecognitionModule.androidTriggerOfflineModelDownload({ locale });
}

/** Listen for ONE sentence: resolves with the words, silence (nobody spoke for `quietSeconds`), or an error.
 *  Continuous mode: on the Nothing Phone (2a) Plus the one-shot recognizer gave up after ~1.2 s without speech
 *  and had to be restarted again and again, with gaps where the caller's first words could be lost. Now the
 *  microphone stays open; the first finished sentence ends it. */
/** How the caller's turn ends. short: a yes/no ("हां"), answered at once. normal: a sentence, with a moment for more.
 *  number: Tina asked for a phone number: pauses between digit groups ("निन्यानवे ... अठारह ...") don't end it,
 *  and it waits while fewer than 10 digits came (a number in pairs was cut into pieces on the phone). */
/** Hindi number words as hints to Google while a number is expected. Off: tested on the phone (autoCaller.ts),
 *  Google got 3 of 10 numbers right with them, 5 of 10 without, and it stopped sending words mid-number. */
export let numberHints = false;
export const setNumberHints = (on: boolean) => { numberHints = on; };

export type ListenMode = "short" | "normal" | "number";
export const END_SILENCE: Record<ListenMode, number> = { short: 600, normal: 1000, number: 2000 };

/** When Google last sent words (about when the caller stopped): "caller stopped -> Tina spoke" (offlineCall.ts) */
export let lastHeardAt = 0;

export function listen(lang: Lang, onDevice: boolean, onPartial: (text: string) => void,
                       quietSeconds = 8, mode: ListenMode = "normal", smartEnd = true): { done: Promise<Heard>; stop: () => void } {
  const endSilenceMs = END_SILENCE[mode];
  let wrapping = false;
  let finish: (h: Heard) => void = () => {};
  const done = new Promise<Heard>((resolve) => { finish = resolve; });
  let finalText = "";
  let settled = false;
  let started = false;
  let failure: Heard | null = null;
  let restarts = 0, restarting = false, lastPartial = "";
  let quiet: ReturnType<typeof setTimeout> | null = null;
  let more: ReturnType<typeof setTimeout> | null = null;
  const timers: ReturnType<typeof setTimeout>[] = [];
  const settle = (h: Heard) => {
    if (settled) return;
    settled = true;
    subs.forEach((s) => s.remove());
    timers.forEach(clearTimeout);
    if (quiet) clearTimeout(quiet);
    if (more) clearTimeout(more);
    finish(h);
  };
  const guesses: string[] = [];                         // the digits of every guess Google made in this turn
  const digitsIn = (text: string) => numbersToDigits(text).replace(/\b\d{1,2}[:.]\d{2}\b/g, "").replace(/\D/g, "");
  const guessed = (text: string) => { const d = digitsIn(text); if (d.length >= 2) guesses.push(d); };
  // A number Google cut in its final words is put back together from its guesses (mergeDigits, numbers.ts)
  const withAllDigits = (text: string): string => {
    const final = digitsIn(text);
    // A phone number's length only: a wrong join made 12 digits once ("9918481" + "99184862" on the "1")
    const phoneLength = (d: string) => d.length === 10 || (d.length === 11 && d[0] === "0") || (d.length === 12 && d.startsWith("91"));
    if (phoneLength(final)) return text;
    // A guess that had the whole number, revised to less in the final words: that guess. Else the joined guesses.
    const whole = [...guesses].reverse().find(phoneLength);
    const merged = whole ?? mergeDigits([...guesses, final]);
    if (!phoneLength(merged)) return text;
    console.log(`[tina] number put together from Google's guesses: ${final || "-"} -> ${merged}`);
    const words = numbersToDigits(text);
    const first = words.search(/\d/);
    if (first < 0) return `${words} ${merged}`;
    const last = words.length - [...words].reverse().join("").search(/\d/);
    return `${words.slice(0, first)}${merged}${words.slice(last)}`;
  };
  const result = (): Heard => {
    const all = [finalText, lastPartial].filter(Boolean).join(" ");      // words heard, even if never "final"
    return all ? { text: withAllDigits(all) } : failure ?? { silence: true };
  };
  // Ending: stop the recognizer, then wait for its "end" (Android frees the session only then: starting again
  // before that was ignored, "the service's capacity is full", and the call hung in the emulator)
  // stop(), not abort(): Android finishes transcribing what it already heard (abort threw away the end of the
  // caller's words, like the last digits of a number)
  const wrapUp = () => {
    if (wrapping) return;
    wrapping = true;
    try { ExpoSpeechRecognitionModule.stop(); } catch {}
    timers.push(setTimeout(() => settle(result()), 2000));
  };
  // Google sometimes stops sending words in the middle of a number ("नो थाट'स" ... then nothing for 8 s while the
  // caller went on). In number mode: 2.5 s without a new word after a partial, listening starts again (the
  // words so far are kept).
  let stall: ReturnType<typeof setTimeout> | null = null;
  const watchStall = () => {
    if (stall) clearTimeout(stall);
    if (mode !== "number" || !lastPartial || wrapping || restarts >= 3) return;
    stall = setTimeout(() => {
      if (!lastPartial || wrapping || restarting) return;
      restarts++;
      console.log(`[tina] Google stalled after "${lastPartial}": kept it, listening for the rest`);
      finalText = finalText ? `${finalText} ${lastPartial}` : lastPartial;
      lastPartial = "";
      restarting = true;
      try { ExpoSpeechRecognitionModule.abort(); } catch {}
    }, 2500);
    timers.push(stall);
  };
  const resetQuiet = () => {
    if (quiet) clearTimeout(quiet);
    quiet = setTimeout(() => {
      if (finalText) return;
      if (lastPartial) console.log(`[tina] Google sent nothing more for ${quietSeconds} s after "${lastPartial}"`);
      wrapUp();
    }, quietSeconds * 1000);
  };
  const subs = [
    ExpoSpeechRecognitionModule.addListener("start", () => { started = true; console.log("[tina] listening started"); }),
    ExpoSpeechRecognitionModule.addListener("result", (e) => {
      const text = (e.results[0]?.transcript ?? "").trim();
      if (!text) return;
      lastHeardAt = Date.now();
      for (const alt of e.results) guessed(finalText ? `${finalText} ${alt.transcript}` : alt.transcript);
      resetQuiet();
      if (more) { clearTimeout(more); more = null; }
      if (e.isFinal) {
        lastPartial = "";
        finalText = finalText ? `${finalText} ${text}` : text;
        console.log(`[tina] heard: ${text}`);
        // The caller may go on: "मेरा नाम है" ... "अंकित चौधरी" came as two sentences, and the call answered the
        // first half. Wait a moment for more (longer when it sounds unfinished), then end the turn.
        // "हां" / "Yes" after a yes-no question (short pause expected): answered at once, no waiting for more
        // Part of a phone number so far (3-9 digits): the rest is surely coming
        const digits = numbersToDigits(finalText).replace(/\b\d{1,2}[:.]\d{2}\b/g, "").replace(/\D/g, "").length;
        const partNumber = digits >= 3 && digits < 10;
        if (wrapping) return;                             // the last words, after stop(): "end" comes next
        // A finished sentence ("…बात करनी है", "Yes, that's right") ends the turn now (turnEnd.ts), not 0.7 s later
        if ((mode === "short" && !partNumber && !UNFINISHED.test(finalText)) || (smartEnd && sentenceDone(withAllDigits(finalText), mode))) wrapUp();
        else more = setTimeout(wrapUp, partNumber || mode === "number" ? 3000 : UNFINISHED.test(finalText) ? 2500 : 700);
      } else {
        lastPartial = text;
        watchStall();
        if (mode === "number") console.log(`[tina] (partial) ${text}`);   // to see what Google heard of a number
        onPartial(finalText ? `${finalText} ${text}` : text);
      }
    }),
    ExpoSpeechRecognitionModule.addListener("error", (e) => {
      console.log(`[tina] recognition error: ${e.error} (${e.message})${wrapping ? " after our stop" : ""}`);
      if (restarting) return;                               // our own restart (a stall): its "end" starts again
      // A "client" error we didn't cause (we didn't stop it): the recognizer fell over, at the start or in the
      // middle of the caller's words. Counted as silence, Tina asked "क्या आप लाइन पर हैं?" while the caller was
      // giving the number (it died after "नो…", the words heard so far were thrown away), again and again.
      // Now the words heard so far are kept and listening starts again for the rest.
      if (e.error === "client" && !wrapping && restarts < 3) {
        restarts++;
        if (lastPartial) {
          finalText = finalText ? `${finalText} ${lastPartial}` : lastPartial;
          console.log(`[tina] recognizer fell over: kept "${lastPartial}", listening for the rest`);
          lastPartial = "";
        }
        restarting = true;                                  // its "end" comes next: start again there
        return;
      }
      // "aborted" is our own stop (the quiet timer): silence, not a failure. Counted as an error, three in a row
      // ended a call without a word on the phone.
      // "client" comes after our own stop() on the Nothing phone; counted as a failure, 3 in a row ended the call
      failure = ["no-speech", "speech-timeout", "aborted", "client"].includes(e.error) ? { silence: true } : { error: `${e.error}: ${e.message}` };
      timers.push(setTimeout(() => settle(result()), 1500));
    }),
    ExpoSpeechRecognitionModule.addListener("end", () => {
      if (!restarting) return settle(result());
      restarting = false;
      console.log("[tina] listening again after a recognizer hiccup");
      timers.push(setTimeout(begin, 300));
    }),
  ];
  // Watchdogs: listening that never starts, or never ends, is given up (a call must never hang on it)
  timers.push(setTimeout(() => { if (!started) { stopListening(); settle({ silence: true }); } }, 4000));
  timers.push(setTimeout(wrapUp, 45000));
  resetQuiet();
  console.log(`[tina] listen ${LOCALE[lang]} onDevice=${onDevice}`);
  begin();
  return { done, stop: wrapUp };

  function begin() {
    ExpoSpeechRecognitionModule.start({
      lang: LOCALE[lang],
      interimResults: true,
      continuous: true,
      requiresOnDeviceRecognition: onDevice,
      // No formatting by Google: it wrote a spoken phone number as a decimal ("99.862", "99.8") and lost digits.
      // The raw words ("निन्यानवे अठारह ...") are turned into digits by our own numbersToDigits (numbers.ts).
      addsPunctuation: false,
      // Waiting for a number: Google's other guesses too, and the Hindi number words as hints (Android 13+)
      ...(mode === "number" ? { maxAlternatives: 3, ...(lang === "hi" && numberHints ? { contextualStrings: HINDI_NUMBER_WORDS } : {}) } : {}),
      androidIntentOptions: {
        // The caller paused this long: their sentence is over (shorter when a short answer is expected; some
        // Android versions ignore it, the early thinking helps there too)
        EXTRA_SPEECH_INPUT_COMPLETE_SILENCE_LENGTH_MILLIS: endSilenceMs,
        EXTRA_SPEECH_INPUT_POSSIBLY_COMPLETE_SILENCE_LENGTH_MILLIS: Math.max(400, endSilenceMs - 200),
      },
    });
  }
}

export function stopListening() {
  try { ExpoSpeechRecognitionModule.abort(); } catch {}
}

// --- the voice --------------------------------------------------------------------------------------------
let voices: Partial<Record<Lang, string>> = {};
let callerVoices: Partial<Record<Lang, string>> = {};     // the test caller's (autoCaller.ts): another voice

/** Pick an offline ("local") voice for Hindi and for Indian English, if the phone has one. */
export async function prepareMouth() {
  const all = await withTimeout(Speech.getAvailableVoicesAsync(), 5, [], "voice list");
  console.log(`[tina] voices: ${all.length}`);
  for (const lang of ["en", "hi"] as Lang[]) {
    const mine = all.filter((v) => v.language.toLowerCase().replace("_", "-") === LOCALE[lang].toLowerCase());
    voices[lang] = (mine.find((v) => /local/i.test(v.identifier)) ?? mine[0])?.identifier;
    callerVoices[lang] = (mine.find((v) => /local/i.test(v.identifier) && v.identifier !== voices[lang]) ?? mine[0])?.identifier;
  }
}

/** Speak one sentence; resolves when it's said. `limitSeconds`: never hang a call on it (a voice that Android
 *  is still downloading kept the greeting "speaking" for a minute in the emulator). */
export function say(text: string, lang: Lang, limitSeconds = 20 + text.length * 0.12): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => { Speech.stop(); resolve(); }, limitSeconds * 1000);
    const done = () => { clearTimeout(timer); resolve(); };
    Speech.speak(text, { language: LOCALE[lang], voice: voices[lang], rate: 1.0, onDone: done, onStopped: done, onError: done });
  });
}

/** Several lines in a row, given to Android's speech queue together: the next one starts the moment the last ends
 *  (one at a time, the Hindi menu line came a noticeable moment after "For English, say Yes", while its voice
 *  started). onLine(i): line i started. Ends when the last line is done, or stopTalking(). */
export function sayLines(lines: { text: string; lang: Lang }[], onLine?: (i: number) => void): Promise<void> {
  if (!lines.length) return Promise.resolve();
  return new Promise((resolve) => {
    let finished = false;
    const finish = () => { if (!finished) { finished = true; clearTimeout(timer); resolve(); } };
    // never hang a call on it (a voice that Android is still downloading)
    const limit = lines.reduce((n, l) => n + 20 + l.text.length * 0.12, 0);
    const timer = setTimeout(() => { Speech.stop(); finish(); }, limit * 1000);
    lines.forEach((l, i) => {
      const last = i === lines.length - 1;
      Speech.speak(l.text, {
        language: LOCALE[l.lang], voice: voices[l.lang], rate: 1.0, onStart: () => onLine?.(i),
        onDone: last ? finish : undefined, onError: last ? finish : undefined, onStopped: finish,
      });
    });
  });
}

/** The test caller speaks (autoCaller.ts): another voice, its own speed. */
export function sayAs(text: string, lang: Lang, rate = 1): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => { Speech.stop(); resolve(); }, (20 + text.length * 0.15) * 1000);
    const done = () => { clearTimeout(timer); resolve(); };
    Speech.speak(text, { language: LOCALE[lang], voice: callerVoices[lang] ?? voices[lang], rate, onDone: done, onStopped: done, onError: done });
  });
}

/** First-time setup, before the first call: Android downloads the Hindi and Indian English voices the first time
 *  they speak, and the offline speech packs on request. Each step reports a line for the screen. */
export async function prepareSpeech(report: (line: string) => void): Promise<void> {
  report("Hearing: checking the offline speech packs…");
  const ears = await prepareEars();
  if (!ears.ok) { report("Hearing: microphone permission not granted"); return; }
  if (!ears.onDevice) report("Hearing: this phone has no on-device recognition: Google's online one will be used");
  else if (!ears.missing.length) report("Hearing: offline Hindi + English ✓");
  else {
    for (const locale of ears.missing) {
      report(`Hearing: downloading the ${locale} pack (~115 MB: tap Download in Android's dialog)…`);
      try {
        const r = await downloadSpeechPack(locale);
        report(`Hearing: ${locale} ${r.status === "download_success" ? "✓" : "download started (Android finishes it in the background)"}`);
      } catch (e: any) {
        report(`Hearing: ${locale} couldn't start the download (${e?.message ?? e})`);
      }
    }
  }
  await prepareMouth();
  report("Voice: English… (the first time Android downloads it: up to a minute)");
  await say("Hello, I'm Tina.", "en", 120);
  report("Voice: Hindi…");
  await say("नमस्ते, मैं टीना हूँ।", "hi", 120);
  report("Done: hearing and voice are ready ✓");
}

export function stopTalking() {
  Speech.stop();
}

// --- full duplex: listening while Tina talks ---------------------------------------------------------------
// Enterprise voice agents never stop listening: what the caller says over the agent is heard, short "haan / ok"
// don't interrupt, real speech stops the agent (barge-in). The phone has no echo canceller we can reach, so Tina's
// own voice through the loudspeaker is removed by TEXT: words matching what she is saying right now (echoFree).

/** Google's recognizer running while Tina speaks. onText: everything heard so far (her voice included). */
export function overhear(lang: Lang, onDevice: boolean, onText: (heard: string) => void): { stop: () => Promise<string> } {
  let all = "", partial = "";
  let ended: () => void = () => {};
  const endedP = new Promise<void>((r) => { ended = r; });
  const now = () => `${all} ${partial}`.trim();
  const subs = [
    ExpoSpeechRecognitionModule.addListener("result", (e) => {
      const text = (e.results[0]?.transcript ?? "").trim();
      if (!text) return;
      if (e.isFinal) { all = `${all} ${text}`.trim(); partial = ""; } else partial = text;
      onText(now());
    }),
    ExpoSpeechRecognitionModule.addListener("end", () => ended()),
  ];
  try {
    ExpoSpeechRecognitionModule.start({ lang: LOCALE[lang], interimResults: true, continuous: true,
                                        requiresOnDeviceRecognition: onDevice, addsPunctuation: false });
  } catch {}
  return {
    stop: async () => {
      try { ExpoSpeechRecognitionModule.stop(); } catch {}
      await Promise.race([endedP, new Promise((r) => setTimeout(r, 1500))]);
      subs.forEach((s) => s.remove());
      return now();
    },
  };
}

