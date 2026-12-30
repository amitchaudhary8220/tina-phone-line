// The voice lock: Tina listens to the CALLER, not to whoever talks near the phone. Tested on the Nothing Phone
// (2a) Plus: a person on their own phone call next to it was as loud as the caller (0.25 vs 0.08-0.2), so no
// loudness rule or noise suppressor could tell them apart, and their "कौन से बैंक का कोड…" became the caller's
// answer to the menu. A voiceprint can: 3D-Speaker's CAM++ (28 MB, in sherpa-onnx) turns a voice into 192
// numbers, the same person giving close ones.
//
//   learn   the caller's first answer (the language menu: "हाँ" / "Yes"), refined by their next sentences
//   keep    each sentence, in 1.5 s pieces: only the pieces in the caller's voice go on to IndicConformer
//
// Before the caller's voice is known (the menu answer), everything is heard, as before.

import * as FileSystem from "expo-file-system/legacy";

import TinaHearing from "../../modules/tina-hearing";

const RATE = 16000;
export const MODEL = { name: "3dspeaker_campplus_zh_en_advanced.onnx", bytes: 28_281_164,
  url: "https://github.com/k2-fsa/sherpa-onnx/releases/download/speaker-recongition-models/3dspeaker_speech_campplus_sv_zh_en_16k-common_advanced.onnx" };
const DIR = `${FileSystem.documentDirectory}indicconformer-hi/`;
const PIECE = RATE * 1.5, HOP = RATE * 0.75;
// Cosine similarity of two voiceprints: the same person on this phone ~0.5-0.8, another person ~0-0.3
// (0.30: the caller's own sentences came as low as 0.28-0.33 in a real call; others 0.09-0.29)
export const SAME_VOICE = 0.3;
// While Tina talks her voice is mixed in and lowers the match: only clearly another person is ignored then
// (the caller's number said over her was ignored at 0.35)
export const SAME_VOICE_OVER_TINA = 0.2;

let loaded: Promise<boolean> | null = null;
let print: Float32Array | null = null;        // the caller's voice (this call)
let learnedFrom = 0;                          // how many sentences it's made of
let ignored = 0;                              // sentences ignored as another voice since one was the caller's

export async function voiceLockReady(): Promise<boolean> {
  if (!TinaHearing?.loadSpeaker) return false;
  const info = await FileSystem.getInfoAsync(`${DIR}${MODEL.name}`);
  return info.exists && (info.size ?? 0) >= MODEL.bytes * 0.99;
}

/** Downloads the model (28 MB) if it isn't on the phone yet; false if it couldn't */
export async function downloadVoiceLock(): Promise<boolean> {
  if (await voiceLockReady()) return true;
  if (!TinaHearing?.loadSpeaker) return false;
  await FileSystem.makeDirectoryAsync(DIR, { intermediates: true }).catch(() => {});
  const r = await FileSystem.downloadAsync(MODEL.url, `${DIR}${MODEL.name}`).catch(() => null);
  return r?.status === 200 && voiceLockReady();
}

/** A new call: nobody's voice known yet. True if the lock can work in this call. */
export function newCall(): Promise<boolean> {
  print = null;
  learnedFrom = 0;
  ignored = 0;
  loaded ??= voiceLockReady().then(async (ok) => {
    if (!ok) return false;
    await TinaHearing!.loadSpeaker(`${DIR}${MODEL.name}`.replace(/^file:\/\//, ""));
    console.log("[tina] voice lock ready");
    return true;
  }).catch((e) => { console.log(`[tina] voice lock unavailable: ${e?.message ?? e}`); loaded = null; return false; });
  return loaded;
}

export const knows = () => print !== null;

/** The lock may be on the wrong person (someone nearby answered the menu): sentences were ignored and none came
 *  through. Then it starts over: the next sentence is heard and its voice learned. */
export function startOverIfLost(): boolean {
  if (!print || ignored < 2) return false;
  console.log(`[tina] voice lock: ${ignored} sentences ignored and none heard: starting over (maybe locked on the wrong person)`);
  print = null;
  learnedFrom = 0;
  ignored = 0;
  return true;
}

async function voiceprint(samples: Float32Array): Promise<Float32Array | null> {
  const v = await TinaHearing!.voiceprint(new Uint8Array(samples.buffer, samples.byteOffset, samples.byteLength));
  if (!v.length) return null;
  const out = Float32Array.from(v);
  const n = Math.hypot(...out) || 1;
  return out.map((x) => x / n);
}

const similarity = (a: Float32Array, b: Float32Array) => a.reduce((s, x, i) => s + x * b[i], 0);

/** The caller said this (their menu answer, or a sentence the lock kept): their voice, learned or refined */
export async function learn(samples: Float32Array): Promise<void> {
  if (!(await loaded) || samples.length < RATE * 0.8 || learnedFrom >= 6) return;
  const v = await voiceprint(samples).catch(() => null);
  if (!v) return;
  if (print && similarity(print, v) < SAME_VOICE) return;          // not theirs after all: never mixed in
  print = print ? print.map((x, i) => (x * learnedFrom + v[i]) / (learnedFrom + 1)) : v;
  const n = Math.hypot(...print) || 1;
  print = print.map((x) => x / n);
  learnedFrom++;
  console.log(`[tina] voice lock: caller's voice learned from ${learnedFrom} sentence(s)`);
}

/** Only the caller's voice in this audio: the pieces in another voice cut out. `who`: each piece's similarity,
 *  for the log. Unknown caller yet (or no model): all of it. */
export async function callerOnly(samples: Float32Array, same = SAME_VOICE): Promise<{ audio: Float32Array; kept: number; who: string }> {
  if (!print || !(await loaded)) return { audio: samples, kept: 1, who: "" };
  // Short: one piece
  if (samples.length <= PIECE * 1.4) {
    const v = await voiceprint(samples).catch(() => null);
    const s = v ? similarity(print, v) : 1;
    if (s < same) { ignored++; return { audio: new Float32Array(0), kept: 0, who: s.toFixed(2) }; }
    ignored = 0;
    return { audio: samples, kept: 1, who: s.toFixed(2) };
  }
  // Longer: overlapping 1.5 s pieces; a sample is kept when a piece over it is the caller's
  const keep = new Uint8Array(samples.length);
  const sims: string[] = [];
  for (let at = 0; at < samples.length - HOP; at += HOP) {
    const end = Math.min(samples.length, at + PIECE);
    const v = await voiceprint(samples.subarray(at, end)).catch(() => null);
    const s = v ? similarity(print, v) : 1;
    sims.push(s.toFixed(2));
    if (s >= same) keep.fill(1, at, end);
  }
  let n = 0;
  for (let i = 0; i < keep.length; i++) n += keep[i];
  if (n) ignored = 0; else ignored++;
  if (n === samples.length) return { audio: samples, kept: 1, who: sims.join(" ") };
  const out = new Float32Array(n);
  for (let i = 0, j = 0; i < samples.length; i++) if (keep[i]) out[j++] = samples[i];
  return { audio: out, kept: n / samples.length, who: sims.join(" ") };
}
