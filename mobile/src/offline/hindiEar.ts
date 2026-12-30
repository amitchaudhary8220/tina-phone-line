// Tina's Hindi ear: AI4Bharat's IndicConformer (trained on Indian Hindi speech) instead of Google's on-device
// recognizer. Tested on the same Hindi phone numbers: Google got 3-5 of 10 right, IndicConformer 8-9 of 10
// (it writes "निन्यानवे अठारह अड़तालीस इत्तीस बासठ" as words; numbers.ts turns them into digits).
//
//   the mic (react-native-audio-api, 16 kHz) -> is someone talking? (Silero VAD, a small neural network)
//   -> the sentence's audio -> IndicConformer in sherpa-onnx (modules/tina-hearing, native) -> text
//
// Same contract as Google's listen() in voice.ts: one sentence per call, partial words while the caller talks,
// silence after `quietSeconds`, the same "short" / "normal" / "number" modes. English calls keep Google.

import * as FileSystem from "expo-file-system/legacy";
import { AudioManager, AudioRecorder } from "react-native-audio-api";

import TinaHearing from "../../modules/tina-hearing";
import { resample } from "../codec";
import * as callMic from "./callMic";
import { numbersToDigits } from "./numbers";
import * as testMic from "./testMic";
import { sentenceDone } from "./turnEnd";
import * as voiceLock from "./voiceLock";
import { END_SILENCE, type Heard, type ListenMode, UNFINISHED } from "./voice";

// The model: IndicConformer Hindi, int8 (MatMul layers only: as accurate as the full model), for sherpa-onnx
const REPO = "https://huggingface.co/ngiftsun/indicconformer-hi-int8-sherpa/resolve/main";
const DIR = `${FileSystem.documentDirectory}indicconformer-hi/`;
const FILES = [{ name: "model.int8-matmul.onnx", bytes: 197_677_836 }, { name: "tokens.txt", bytes: 67_605 },
               { name: "silero_vad.onnx", bytes: 643_854, url: "https://github.com/k2-fsa/sherpa-onnx/releases/download/asr-models/silero_vad.onnx" }];
export const HINDI_EAR_BYTES = FILES.reduce((n, f) => n + f.bytes, 0);
const path = (name: string) => `${DIR}${name}`.replace(/^file:\/\//, "");

/** Built into this APK (a build from before it has no native module) */
export const hindiEarBuiltIn = TinaHearing !== null;

export async function hindiEarReady(): Promise<boolean> {
  if (!TinaHearing) return false;
  for (const f of FILES) {
    const info = await FileSystem.getInfoAsync(`${DIR}${f.name}`);
    if (!info.exists || (info.size ?? 0) < f.bytes * 0.99) return false;
  }
  return true;
}

/** Downloads the model (198 MB) once. progress: 0..1 */
export async function downloadHindiEar(progress: (fraction: number) => void): Promise<void> {
  await FileSystem.makeDirectoryAsync(DIR, { intermediates: true }).catch(() => {});
  let done = 0;
  for (const f of FILES) {
    const task = FileSystem.createDownloadResumable(f.url ?? `${REPO}/${f.name}`, `${DIR}${f.name}`, {}, (p) =>
      progress((done + p.totalBytesWritten) / HINDI_EAR_BYTES));
    const r = await task.downloadAsync();
    if (!r || r.status !== 200) throw new Error(`Download of ${f.name} failed (HTTP ${r?.status ?? "?"})`);
    done += f.bytes;
  }
  progress(1);
}

let loaded: Promise<void> | null = null;
/** Loads the model into memory (well under a second); kept loaded. */
export function loadHindiEar(): Promise<void> {
  if (!TinaHearing) return Promise.reject(new Error("This app build has no Hindi hearing module"));
  loaded ??= Promise.all([TinaHearing.load(path(FILES[0].name), path(FILES[1].name), 2), TinaHearing.loadVad(path(FILES[2].name))])
    .then(([ms]) => { console.log(`[tina] IndicConformer loaded in ${ms} ms`); })
    .catch((e) => { loaded = null; throw e; });
  return loaded;
}

/** One sentence's audio -> text */
export async function transcribe(samples: Float32Array): Promise<{ text: string; ms: number }> {
  await loadHindiEar();
  return TinaHearing!.transcribe(new Uint8Array(samples.buffer, samples.byteOffset, samples.byteLength), RATE);
}

const RATE = 16000;
const FRAME_MS = 100;            // 1600 samples: 3 Silero windows
const START_FRAMES = 2;          // 200 ms of voice: someone is talking (a click or a cough isn't a sentence)
const PRE_ROLL = 5;              // the 500 ms before that are kept too (the start of the first word: with 300 ms
                                 // "क्लाइंट मीटिंग…" came out "लांट मीटिंग")
const PARTIAL_EVERY_MS = 1000;   // the words so far, while the caller talks (the screen, early thinking)
const MORE_MS = { unfinished: 2500, number: 3000 };   // "मेरा नाम है…" / part of a number: the rest is coming
// A sentence ends at this length even without a pause (a phone number takes ~5 s; never a whole room's chatter)
const MAX_SENTENCE_MS: Record<ListenMode, number> = { short: 6000, normal: 20000, number: 15000 };

function joined(parts: Float32Array[]): Float32Array {
  const out = new Float32Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) { out.set(p, at); at += p.length; }
  return out;
}

/** Listens for one word while Tina talks: the last 2.5 s are transcribed every half second, and onFound fires
 *  when `word` is in them. Used during the Hindi menu line for "Yes" (English): that line has no "yes" in it, so
 *  Tina's own voice coming back through the mic can't trigger it (a general listener could, and once answered
 *  the menu with "Hindi" from her own greeting). */
export function spotWord(word: RegExp, onFound: (text: string) => void): { stop: () => void } {
  if (!TinaHearing || testMic.active) return { stop: () => {} };
  const recorder = new AudioRecorder();
  const frames: Float32Array[] = [];
  let stopped = false, busy = false;
  const timer = setInterval(async () => {
    if (stopped || busy || frames.length < 4) return;
    busy = true;
    try {
      const { text } = await transcribe(joined(frames.slice(-25)));
      if (!stopped && word.test(text)) {
        console.log(`[tina] heard over the menu: "${text}"`);
        stop();
        onFound(text);
      }
    } catch {} finally { busy = false; }
  }, 500);
  const stop = () => {
    if (stopped) return;
    stopped = true;
    clearInterval(timer);
    recorder.clearOnAudioReady();
    Promise.resolve(recorder.stop()).catch(() => {});
  };
  (async () => {
    try {
      await loadHindiEar();
      if (stopped) return;
      recorder.onAudioReady({ sampleRate: RATE, bufferLength: RATE * FRAME_MS / 1000, channelCount: 1 }, ({ buffer }) => {
        const d = buffer.getChannelData(0);
        frames.push(buffer.sampleRate === RATE ? d.slice() : resample(d, buffer.sampleRate, RATE));
      });
      await recorder.start();
    } catch {}
  })();
  return { stop };
}

/** While Tina talks (the call mic, echo cancelled): the caller's voice over hers. Each stretch of voice (Silero
 *  and loud enough, 300 ms+) is transcribed, every half second while it lasts, and judge(text) decides: "barge"
 *  (the caller talks: onBarge, from where their voice started), "keep" (a short answer like "हाँ": kept, stop()
 *  returns it), "no" (her own voice back, noise). `from`: a position before she started, so words said while
 *  she was still thinking count too. */
export function watchCaller(from: number, judge: (text: string) => "barge" | "keep" | "no",
                            onBarge: (text: string, at: number) => void): { stop: () => string } {
  if (!TinaHearing || !callMic.on) return { stop: () => "" };
  let stopped = false, kept = "", busy = false, quiet = 0, runAt = 0;
  let run: Float32Array[] = [];
  const recent: { frame: Float32Array; at: number }[] = [];
  const check = async (audio: Float32Array, at: number) => {
    if (busy || stopped) return;
    busy = true;
    try {
      const { text } = await transcribe(audio);
      if (stopped || !text) return;
      let verdict = judge(text);
      if (verdict !== "no" && voiceLock.knows() && (await voiceLock.callerOnly(audio, voiceLock.SAME_VOICE_OVER_TINA)).kept < 0.5) {
        console.log(`[tina] heard over Tina: "${text}" (another person's voice: ignored)`);
        return;
      }
      if (stopped) return;
      console.log(`[tina] heard over Tina: "${text}" (${verdict})`);
      if (verdict === "keep") kept = text;
      if (verdict === "barge") { stopped = true; follower.stop(); onBarge(text, at); }
    } catch {} finally { busy = false; }
  };
  let queue: Promise<void> = Promise.resolve();
  const follower = callMic.follow(from, (frame, at) => { queue = queue.then(async () => {
    if (stopped) return;
    let sum = 0;
    for (let i = 0; i < frame.length; i++) sum += frame[i] * frame[i];
    const p = await TinaHearing!.speech(new Uint8Array(frame.buffer, frame.byteOffset, frame.byteLength));
    const voice = p >= 0.5 && Math.sqrt(sum / frame.length) >= 0.01;
    if (!run.length) {
      if (!voice) { recent.push({ frame, at }); if (recent.length > 3) recent.shift(); return; }
      runAt = recent[0]?.at ?? at;
      run = recent.splice(0).map((r) => r.frame);
    }
    run.push(frame);
    quiet = voice ? 0 : quiet + 1;
    const voiced = run.length - quiet;
    if (quiet >= 4 || run.length >= 60) {                      // the stretch ended (or 6 s): its last check
      if (voiced >= 3 + 3) check(joined(run), runAt);
      run = [];
      quiet = 0;
    } else if (voice && voiced >= 3 + 3 && (voiced - 6) % 5 === 0) check(joined(run), runAt);
  }).catch(() => {}); });
  TinaHearing.resetVad().catch(() => {});
  return { stop: () => { stopped = true; follower.stop(); return kept; } };
}

const PAUSE_CHECK_MS = 300;       // a pause this long: transcribe now (early thinking; a finished sentence ends here)

/** Called when the caller goes on after a pause (offlineCall.ts stops the early thinking on their words so far) */
export const resumed: { handler: (() => void) | null } = { handler: null };

/** When the caller last made a sound and when the turn was over: "caller stopped -> Tina spoke" (offlineCall.ts);
 *  endPos: the call mic's position then (what the caller says after it is the next turn's) */
export let lastTurn: { stoppedAt: number; doneAt: number; endPos: number; audio: Float32Array } = { stoppedAt: 0, doneAt: 0, endPos: 0, audio: new Float32Array(0) };

/** Listens for ONE sentence with IndicConformer: the same result as Google's listen() (voice.ts).
 *  smartEnd (the "fast" switch): at the first short pause the words so far are transcribed, given to the brain
 *  (onPartial with paused = true: it starts thinking), and a finished sentence (turnEnd.ts) ends the turn there,
 *  instead of after a whole second of silence. */
export function listenHindi(onPartial: (text: string, paused?: boolean) => void, quietSeconds = 8,
                            mode: ListenMode = "normal", smartEnd = true, from?: number): { done: Promise<Heard>; stop: () => void } {
  let finish: (h: Heard) => void = () => {};
  const done = new Promise<Heard>((resolve) => { finish = resolve; });
  const recorder = new AudioRecorder();
  let replay: ReturnType<typeof setInterval> | null = null;    // replay testing: frames from testMic.ts
  let follower: { stop: () => void } | null = null;             // the call mic (callMic.ts)
  const recent: Float32Array[] = [];            // the last frames before speech (pre-roll)
  let speech: Float32Array[] = [];              // this sentence so far
  let words = "";                               // the sentences already finished in this turn (one turn can be several)
  // A phone number: the audio of the whole turn, transcribed as ONE piece. Sentence by sentence, a soft second
  // half ("…इकसठ बासठ", 5 s) came out "ह" alone, and the pieces glued together made a wrong 10-digit number.
  const turnAudio: Float32Array[] = [];
  const GAP = new Float32Array(RATE / 5);       // 0.2 s of silence between the pieces
  // ... up to 15 s: on 28 s IndicConformer dropped the number at its start (then sentence by sentence again)
  const WHOLE_MAX = RATE * 15;
  const turnLength = () => turnAudio.reduce((n, a) => n + a.length, 0);
  const withTurn = (audio: Float32Array) =>
    (mode === "number" && turnAudio.length && turnLength() + audio.length <= WHOLE_MAX ? joined([...turnAudio, audio]) : audio);
  const kept: Float32Array[] = [];              // the caller's audio in this turn (the voice lock learns from it)
  const heardSoFar = (text: string) => (mode === "number" ? text : words ? `${words} ${text}` : text);
  let talking = false, loud = 0, quietMs = 0;
  let floor = 0.004;                            // the room's noise level, learned while nobody talks
  let settled = false, busy = false, lastPartialAt = 0;
  let waitingForMore: ReturnType<typeof setTimeout> | null = null;
  // The turn was over (its wait ran out) while someone was talking: if that turns out to be another person's
  // voice, the turn ends right after it (each word of a person nearby used to start the wait again: 54 s)
  let overWhenOthersDone = false;
  let turnStartedAt = 0;
  const MAX_TURN_MS = 30000;                    // a turn never goes on longer (then it's answered as it is)
  const startedAt = Date.now();
  const endSilence = END_SILENCE[mode];
  // Dev builds: what the mic got, to see why nothing was heard (loudness; the audio itself in a WAV file)
  let maxRms = 0, maxProb = 0, frames = 0, rateSeen = 0, sentencePeak = 0;
  let lastVoiceAt = 0;
  // The pause check: its text stays valid while no new voice came (then the final needs no second transcription)
  let pauseChecked = false;
  let pauseText: string | null = null;
  let softSince = false;                        // ... unless softer voice came after it (the quiet end of a number)
  const tape: Float32Array[] = [];

  const settle = async (h: Heard) => {
    if (settled) return;
    settled = true;
    lastTurn = { stoppedAt: lastVoiceAt || Date.now(), doneAt: Date.now(), endPos: callMic.now(), audio: joined(kept) };
    console.log(`[tina] mic: ${frames} frames at ${rateSeen} Hz, loudest ${maxRms.toFixed(4)}, room ${floor.toFixed(4)}, ` +
                `highest speech probability ${maxProb.toFixed(2)}`);
    if (__DEV__ && tape.length) saveTape(joined(tape)).catch(() => {});
    if (waitingForMore) clearTimeout(waitingForMore);
    clearTimeout(quiet);
    if (replay) clearInterval(replay);
    else if (follower) follower.stop();
    else {
      recorder.clearOnAudioReady();
      await Promise.resolve(recorder.stop()).catch(() => {});
    }
    finish(h);
  };
  // Nobody answered: silence. Someone talking then: silence too, if it turns out to be another person's voice
  // (and while a sentence is still being transcribed: the timer once ended a turn as silence right then)
  let silentUnlessCaller = false, transcribing = 0;
  const quiet = setTimeout(() => {
    if (words) return;
    if (!talking && !transcribing) settle({ silence: true });
    else silentUnlessCaller = true;
  }, quietSeconds * 1000);

  // The sentence ended (a pause): its text, then either the turn is over, or more is coming
  const endSentence = async (known?: string) => {
    transcribing++;
    try { await sentenceOver(known); } finally { transcribing--; }
  };
  const sentenceOver = async (known?: string) => {
    const said = joined(speech);
    speech = [];
    talking = false;
    // The voice lock: only the caller's voice (another person's sentence, or their part of it, cut out)
    const mine = await voiceLock.callerOnly(said);
    const audio = mine.audio;
    if (mine.kept < 1) {
      console.log(`[tina] voice lock: ${mine.kept === 0 ? "another person's voice, ignored" : `${Math.round(mine.kept * 100)}% the caller's`} (${mine.who})`);
      known = undefined;
      pauseChecked = false;
    }
    if (settled) return;
    if (audio.length) kept.push(audio);
    // The pause check already transcribed exactly this (no voice since): no second transcription
    // (not when softer voice came after it: the last "बासठ" was quieter than the rest, and the reused text from
    // before it lost it)
    const reuse = known ?? (pauseChecked && !softSince ? pauseText : null);
    pauseChecked = false;
    pauseText = null;
    const whole = mode === "number" && audio.length > 0 && turnLength() + audio.length <= WHOLE_MAX;
    if (whole) turnAudio.push(audio, GAP);
    const all = whole ? joined(turnAudio.slice(0, -1)) : audio;
    const digitsBefore = numbersToDigits(words).replace(/\D/g, "").length;
    const { text, ms } = reuse !== null && reuse !== undefined ? { text: reuse, ms: 0 } : !all.length ? { text: "", ms: 0 } : await transcribe(all).catch((e) => {
      console.log(`[tina] IndicConformer failed: ${e?.message ?? e}`);
      return { text: "", ms: 0 };
    });
    console.log(`[tina] heard: ${text} (IndicConformer, ${(all.length / RATE).toFixed(1)} s of speech` +
                `${whole && turnAudio.length > 2 ? ", the whole number at once" : ""}, ` +
                `${reuse != null ? "text from the pause check" : `${ms} ms`})`);
    if (settled) return;
    if (whole) words = text || words;
    else if (text) words = words ? `${words} ${text}` : text;
    if (!words) {                               // a noise, not words: keep listening (the quiet timer still runs)
      if (silentUnlessCaller) settle({ silence: true });   // ... over already: only another person talked
      return;
    }
    // Another person's voice after the caller was done: the turn is over now
    if (mine.kept === 0 && overWhenOthersDone) return settle({ text: words });
    // Too long: answered as it is
    if (Date.now() - turnStartedAt > MAX_TURN_MS) { console.log("[tina] the turn went on 30 s: answered as it is"); return settle({ text: words }); }
    // The number was given, and the caller went on about something else (no new digits): the number is over
    if (mode === "number" && digitsBefore >= 3 && mine.kept > 0 &&
        numbersToDigits(words).replace(/\D/g, "").length <= digitsBefore) return settle({ text: words });
    const digits = numbersToDigits(words).replace(/\b\d{1,2}[:.]\d{2}\b/g, "").replace(/\D/g, "").length;
    const partNumber = digits >= 3 && digits < 10;
    if (smartEnd && sentenceDone(words, mode)) return settle({ text: words });
    if (mode === "short" && !partNumber && !UNFINISHED.test(words)) return settle({ text: words });
    // "मेरा नाम है" ... "अंकित चौधरी": the caller goes on after a pause; wait a moment for the rest
    const wait = partNumber || mode === "number" ? MORE_MS.number : UNFINISHED.test(words) ? MORE_MS.unfinished : 400;
    overWhenOthersDone = false;
    waitingForMore = setTimeout(() => {
      waitingForMore = null;
      if (!talking) settle({ text: words });
      else overWhenOthersDone = true;           // someone talks: the caller (goes on), or another person (over)
    }, wait);
  };

  // The first short pause: what was said so far, for early thinking and "finished?" (turnEnd.ts)
  const pauseCheck = async () => {
    const at = speech.length;
    softSince = false;
    // The voice lock: another person's voice is not the caller pausing (part of it: endSentence cuts it out)
    const mine = await voiceLock.callerOnly(joined(speech));
    if (mine.kept === 0) return;
    const { text } = await transcribe(withTurn(mine.audio)).catch(() => ({ text: "" }));
    if (settled || !talking || !pauseChecked || !text) return;             // the caller went on (new voice)
    pauseText = text;
    const all = heardSoFar(text);
    onPartial(all, true);
    // Not on one word: "हाँ, सही है" was cut at the comma ("हाँ" ended the turn, "सही है" went into the next one).
    // A lone word gets the normal short silence (END_SILENCE) to show it's all.
    if (all.trim().split(/\s+/).length >= 2 && sentenceDone(all, mode)) {
      console.log(`[tina] finished sentence at a ${(speech.length - at) * FRAME_MS + PAUSE_CHECK_MS} ms pause: "${all}"`);
      endSentence(text);
    }
  };

  const partial = async () => {
    if (busy || settled) return;
    busy = true;
    lastPartialAt = Date.now();
    try {
      const { text } = await transcribe(withTurn(joined(speech)));
      if (!settled && talking && text) {
        const all = heardSoFar(text);
        if (mode === "number") console.log(`[tina] (partial) ${all}`);
        onPartial(all);
      }
    } catch {} finally { busy = false; }
  };

  // Frames one after another (the voice detector answers asynchronously; order matters)
  let queue: Promise<void> = Promise.resolve();
  const onAudio = (frame: Float32Array) => { queue = queue.then(() => onFrame(frame)).catch(() => {}); };

  const onFrame = async (frame: Float32Array) => {
    if (settled) return;
    let sum = 0;
    for (let i = 0; i < frame.length; i++) sum += frame[i] * frame[i];
    const rms = Math.sqrt(sum / frame.length);
    frames++;
    maxRms = Math.max(maxRms, rms);
    if (__DEV__ && tape.length < 300) tape.push(frame);
    // Silero's speech probability, with a hysteresis: 0.5 starts speech, under 0.35 is a pause. And only the voice
    // NEAR the phone: people talking across the room are speech too (Silero said 0.99 for "यार … नहीं है न भाई"
    // behind the test, and the sentence never ended). The caller into the phone is louder than the room by far:
    // the sentence goes on only at 30% of its own loudest. (A start needing 1.8x the room's level also dropped the
    // test caller from the phone's own loudspeaker, as quiet as the room: a start needs only Silero + 0.012.)
    const p = await TinaHearing!.speech(new Uint8Array(frame.buffer, frame.byteOffset, frame.byteLength));
    maxProb = Math.max(maxProb, p);
    if (settled) return;
    // With the call mic, Android's noise suppressor already took the room out (its level fell to 0.0002-0.005):
    // a little softer voice counts (25%: at 12% a person on their own call next to the phone kept a sentence going
    // for 39 s). The soft end of a number ("…इकतीस बासठ") is still in the sentence's audio: softSince makes it
    // transcribed again. Without the call mic, the strict levels.
    const near = callMic.on ? (talking ? rms >= Math.max(0.005, sentencePeak * 0.25) : rms >= 0.008)
                            : (talking ? rms >= Math.max(0.008, sentencePeak * 0.3) : rms >= 0.012);
    const voice = near && (talking ? p >= 0.35 : p >= 0.5);
    if (talking) sentencePeak = Math.max(sentencePeak, rms);
    if (!talking) {
      recent.push(frame);
      if (recent.length > PRE_ROLL + START_FRAMES) recent.shift();
      loud = voice ? loud + 1 : 0;
      if (!voice) floor = floor * 0.9 + rms * 0.1;                      // the room's loudness (for the log)
      if (loud >= START_FRAMES) {
        talking = true;
        quietMs = 0;
        lastVoiceAt = Date.now();
        // (the wait for more keeps running: someone talking isn't yet the caller going on)
        turnStartedAt ||= Date.now();
        speech = recent.splice(0);
        sentencePeak = rms;
        lastPartialAt = Date.now();
      }
      return;
    }
    speech.push(frame);
    quietMs = voice ? 0 : quietMs + FRAME_MS;
    if (voice) {
      if (pauseChecked) resumed.handler?.();       // they went on: early thinking on the words so far is stale
      lastVoiceAt = Date.now(); pauseChecked = false; pauseText = null;
    }
    else if (pauseChecked && p >= 0.25) softSince = true;          // soft voice after the pause check
    else if (smartEnd && quietMs >= PAUSE_CHECK_MS && !pauseChecked) { pauseChecked = true; pauseCheck(); }
    if (quietMs >= endSilence || speech.length * FRAME_MS > MAX_SENTENCE_MS[mode]) { endSentence(); return; }
    if (Date.now() - lastPartialAt > PARTIAL_EVERY_MS) partial();
  };

  (async () => {
    try {
      if (!callMic.on && (await AudioManager.requestRecordingPermissions()) !== "Granted") return settle({ error: "not-allowed: microphone" });
      await loadHindiEar();
      await TinaHearing!.resetVad();
      if (testMic.active) {                       // replay testing: the recorded caller instead of the mic
        rateSeen = RATE;
        replay = setInterval(() => onAudio(testMic.nextFrame()), FRAME_MS);
        console.log(`[tina] listening (IndicConformer, ${mode}, replayed audio) after ${Date.now() - startedAt} ms`);
        return;
      }
      if (callMic.on) {
        // From the moment Tina stopped (a little before: her TTS reports the end late), or from where the caller
        // started talking over her: nothing they said is lost
        const at = Math.max(0, (from ?? callMic.now()) - 3 * callMic.FRAME);
        rateSeen = RATE;
        follower = callMic.follow(at, (frame) => onAudio(frame.slice()));
        console.log(`[tina] listening (IndicConformer, ${mode}, call mic from ${((callMic.now() - at) / RATE).toFixed(1)} s ago) after ${Date.now() - startedAt} ms`);
        return;
      }
      recorder.onAudioReady({ sampleRate: RATE, bufferLength: RATE * FRAME_MS / 1000, channelCount: 1 }, ({ buffer }) => {
        const data = buffer.getChannelData(0);
        rateSeen = buffer.sampleRate;
        onAudio(buffer.sampleRate === RATE ? data.slice() : resample(data, buffer.sampleRate, RATE));
      });
      const started = await recorder.start();
      if (started.status === "error") return settle({ error: `microphone: ${started.message}` });
      console.log(`[tina] listening (IndicConformer, ${mode}) after ${Date.now() - startedAt} ms`);
    } catch (e: any) {
      settle({ error: `IndicConformer: ${e?.message ?? e}` });
    }
  })();

  // Stop now: what was said so far counts
  const stop = () => {
    if (settled) return;
    if (talking && speech.length) endSentence().then(() => settle(words ? { text: words } : { silence: true }));
    else settle(words ? { text: words } : { silence: true });
  };
  return { done, stop };
}

/** Dev builds: the last recording as files/last-hearing.wav (adb pull it to listen) */
async function saveTape(samples: Float32Array) {
  const bytes = new Uint8Array(44 + samples.length * 2);
  const v = new DataView(bytes.buffer);
  const text = (at: number, t: string) => { for (let i = 0; i < t.length; i++) bytes[at + i] = t.charCodeAt(i); };
  text(0, "RIFF"); v.setUint32(4, 36 + samples.length * 2, true); text(8, "WAVE"); text(12, "fmt ");
  v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, 1, true); v.setUint32(24, RATE, true);
  v.setUint32(28, RATE * 2, true); v.setUint16(32, 2, true); v.setUint16(34, 16, true); text(36, "data");
  v.setUint32(40, samples.length * 2, true);
  for (let i = 0; i < samples.length; i++) v.setInt16(44 + i * 2, Math.max(-1, Math.min(1, samples[i])) * 32767, true);
  let bin = "";
  for (let i = 0; i < bytes.length; i += 8192) bin += String.fromCharCode(...bytes.subarray(i, i + 8192));
  await FileSystem.writeAsStringAsync(`${FileSystem.documentDirectory}last-hearing.wav`, btoa(bin), { encoding: "base64" });
}
