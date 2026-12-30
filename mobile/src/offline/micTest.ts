// Dev builds: which microphone setting hears the caller best (scripts/phone-test.sh mic). For each setting:
//   echo    Tina says a line, nobody else talks: how much of her own voice the mic still hears
//   double  Tina talks while the caller (the Mac's speaker) talks: is the caller understood over her?
//   caller  the caller alone: does the call processing cost accuracy?
// The Mac plays the caller when it sees "[mictest] PLAY" in Metro's log (scripts/mic-test.sh).

import TinaHearing from "../../modules/tina-hearing";
import { loadHindiEar, transcribe } from "./hindiEar";
import { say } from "./voice";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const TINA = "नमस्ते, मैं टीना हूँ। अमित अभी मीटिंग में हैं, मैं आपका संदेश उन तक पहुँचा दूँगी। आपका नाम क्या है?";
const SETTINGS = [
  { name: "raw mic", source: "mic", effects: false, callMode: false },
  { name: "call processing", source: "voice", effects: true, callMode: false },
  { name: "call processing + call mode", source: "voice", effects: true, callMode: true },
] as const;

async function measure(from: number) {
  const { pcm } = await TinaHearing!.micRead(from);
  const samples = new Float32Array(pcm.buffer.slice(pcm.byteOffset, pcm.byteOffset + pcm.byteLength));
  let sum = 0;
  for (let i = 0; i < samples.length; i++) sum += samples[i] * samples[i];
  await TinaHearing!.resetVad();
  let speech = 0, frames = 0;
  for (let at = 0; at + 1600 <= samples.length; at += 1600) {
    frames++;
    if ((await TinaHearing!.speech(new Uint8Array(samples.buffer, at * 4, 6400))) >= 0.5) speech++;
  }
  const { text } = await transcribe(samples);
  return `rms ${Math.sqrt(sum / Math.max(1, samples.length)).toFixed(4)}, speech in ${Math.round(100 * speech / Math.max(1, frames))}% of frames, heard: "${text}"`;
}

export async function micTest(): Promise<void> {
  if (!TinaHearing) { console.log("[mictest] no native module"); return; }
  await loadHindiEar();
  for (const s of SETTINGS) {
    const info = await TinaHearing.micStart(s.source, s.effects, s.callMode);
    console.log(`[mictest] === ${s.name}: effects on: ${info.effects.join(", ") || "none"}`);
    await sleep(500);
    let from = TinaHearing.micNow();
    await say(TINA, "hi");
    console.log(`[mictest] ${s.name} | echo   | ${await measure(from)}`);
    for (const line of [0, 4]) {
      await sleep(800);
      from = TinaHearing.micNow();
      console.log(`[mictest] PLAY ${line}`);
      await sleep(400);
      await say(TINA, "hi");
      await sleep(600);
      console.log(`[mictest] ${s.name} | double ${line} | ${await measure(from)}`);
    }
    for (const line of [0, 4]) {
      await sleep(800);
      from = TinaHearing.micNow();
      console.log(`[mictest] PLAY ${line}`);
      await sleep(5000);
      console.log(`[mictest] ${s.name} | caller ${line} | ${await measure(from)}`);
    }
    await TinaHearing.micStop();
  }
  console.log("[mictest] done");
}
