// "Phone check" on the home screen: everything a call needs, tested one by one before calling.
//   speaker  a short tone through react-native-audio-api
//   mic      3 s recorded, its level measured, then played back to you
//   hearing  Android's speech recognition: say something, see what it understood (English or Hindi)
//   voice    Android's text-to-speech in English and Hindi
//   brain    Qwen3 1.7B in llama.cpp: one real answer, timed
// Each returns { ok, detail } for a ✓ / ✗ line on the screen.

import { AudioContext, AudioManager, AudioRecorder } from "react-native-audio-api";

import { benchmark, complete, loadModel, modelReady } from "./model";
import type { Lang } from "./rules";
import { listenHindi } from "./hindiEar";
import { listen, prepareEars, prepareMouth, say, LOCALE } from "./voice";

export type Check = { ok: boolean; detail: string };
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export async function checkSpeaker(): Promise<Check> {
  try {
    await AudioManager.setAudioSessionActivity(true);
    const ctx = new AudioContext();
    const tone = ctx.createOscillator();
    const volume = ctx.createGain();
    tone.frequency.value = 660;
    volume.gain.value = 0.25;
    tone.connect(volume);
    volume.connect(ctx.destination);
    tone.start();
    tone.stop(ctx.currentTime + 0.8);
    await sleep(1100);
    await ctx.close();
    return { ok: true, detail: "Played a tone: did you hear it?" };
  } catch (e: any) {
    return { ok: false, detail: `Speaker: ${e?.message ?? e}` };
  }
}

/** Records `seconds`, reports the loudness while recording (0..1), then plays the recording back. */
export async function checkMic(onLevel: (level: number) => void, seconds = 3): Promise<Check> {
  try {
    if ((await AudioManager.requestRecordingPermissions()) !== "Granted") return { ok: false, detail: "Microphone permission denied" };
    await AudioManager.setAudioSessionActivity(true);
    const recorder = new AudioRecorder();
    const pieces: Float32Array[] = [];
    let rate = 16000, peak = 0;
    recorder.onAudioReady({ sampleRate: 16000, bufferLength: 1600, channelCount: 1 }, ({ buffer }) => {
      rate = buffer.sampleRate;
      const data = buffer.getChannelData(0).slice();
      let sum = 0;
      for (let i = 0; i < data.length; i++) { sum += data[i] * data[i]; peak = Math.max(peak, Math.abs(data[i])); }
      onLevel(Math.sqrt(sum / data.length));
      pieces.push(data);
    });
    const started = await recorder.start();
    if (started.status === "error") return { ok: false, detail: `Microphone: ${started.message}` };
    await sleep(seconds * 1000);
    recorder.clearOnAudioReady();
    await recorder.stop();
    onLevel(0);
    const total = pieces.reduce((n, p) => n + p.length, 0);
    if (!total) return { ok: false, detail: "The microphone sent no sound at all" };
    // Play it back
    const ctx = new AudioContext();
    const all = new Float32Array(total);
    let at = 0;
    for (const p of pieces) { all.set(p, at); at += p.length; }
    const buffer = ctx.createBuffer(1, all.length, rate);
    buffer.copyToChannel(all, 0);
    const source = ctx.createBufferSource();
    source.buffer = buffer;
    source.connect(ctx.destination);
    source.start();
    await sleep((all.length / rate) * 1000 + 300);
    await ctx.close();
    const loud = peak > 0.05;
    return { ok: loud, detail: loud ? `Heard you (peak ${(peak * 100).toFixed(0)}%) and played it back`
                                    : `Very quiet (peak ${(peak * 100).toFixed(1)}%): is the mic blocked or muted?` };
  } catch (e: any) {
    return { ok: false, detail: `Microphone: ${e?.message ?? e}` };
  }
}

/** Android's speech recognition: listens for one sentence and shows what it understood. */
export async function checkHearing(lang: Lang, onPartial: (text: string) => void, indic = false): Promise<Check> {
  const ears = await prepareEars();
  if (!ears.ok) return { ok: false, detail: "Microphone permission denied" };
  const onDevice = ears.onDevice && !ears.missing.includes(LOCALE[lang]);
  const useIndic = lang === "hi" && indic;
  const heard = await (useIndic ? listenHindi(onPartial, 8) : listen(lang, onDevice, onPartial, 8)).done;
  onPartial("");
  const how = useIndic ? "IndicConformer, offline" : onDevice ? "Google, offline" : "Google, online";
  if ("text" in heard) return { ok: true, detail: `Understood (${how}, ${LOCALE[lang]}): "${heard.text}"` };
  if ("silence" in heard) return { ok: false, detail: `Heard nothing in 8 s (${how}, ${LOCALE[lang]}): speak after tapping` };
  return { ok: false, detail: `Speech recognition error: ${heard.error}` };
}

export async function checkVoice(): Promise<Check> {
  await prepareMouth();
  const t0 = Date.now();
  await say("Hello, I'm Tina. This is my English voice.", "en", 120);
  await say("नमस्ते, मैं टीना हूँ। यह मेरी हिंदी आवाज़ है।", "hi", 120);
  return { ok: true, detail: `Spoke English and Hindi (${((Date.now() - t0) / 1000).toFixed(1)} s): did both sound right?` };
}

export async function checkBrain(): Promise<Check> {
  if (!(await modelReady())) return { ok: false, detail: "The model isn't downloaded yet" };
  try {
    const t0 = Date.now();
    await loadModel();
    const t1 = Date.now();
    const out = await complete([
      { role: "system", content: "Fill a JSON form from what the caller said: name, reason (2-5 words)." },
      { role: "user", content: "Hi, this is Rahul Mehta. Please ask Amit to call me back about the project invoice." },
    ], { type: "object", properties: { name: { type: "string" }, reason: { type: "string" } }, required: ["name", "reason"] });
    const t2 = Date.now();
    const f = JSON.parse(out);
    const ok = /rahul/i.test(f.name ?? "");
    return { ok, detail: `Loaded ${((t1 - t0) / 1000).toFixed(1)} s · answered ${((t2 - t1) / 1000).toFixed(1)} s · ` +
                         `name "${f.name}", reason "${f.reason}"` };
  } catch (e: any) {
    return { ok: false, detail: `Brain: ${e?.message ?? e}` };
  }
}

/** Speed test: which thread count / JSON-grammar setting is fastest on this phone; calls then use it. */
export async function checkSpeed(onLine: (line: string) => void): Promise<Check> {
  if (!(await modelReady())) return { ok: false, detail: "The model isn't downloaded yet" };
  try {
    const best = await benchmark(onLine);
    return { ok: !best.startsWith("No"), detail: best };
  } catch (e: any) {
    return { ok: false, detail: `Speed test: ${e?.message ?? e}` };
  }
}
