// Replay testing (dev builds): the pretend caller's lines as recorded audio, fed into Tina's Hindi ear instead of
// the microphone. Everything after the mic is the real call (Silero, IndicConformer, the brain, Tina's voice);
// the same audio every run, so a before / after comparison is fair. The caller playing through the phone's own
// speaker wasn't: Silero gave a looped-back "हाँ" 0.33 (a person into the mic: 0.99), and Tina never heard it.
//
// The audio: scripts/make-caller-audio.sh records every line (macOS voice "Lekha", 16 kHz) into
// files/caller-audio/<id>.wav on the phone. id = lineId(text, rate).

import * as FileSystem from "expo-file-system/legacy";

import { lineId } from "./personas";

const DIR = `${FileSystem.documentDirectory}caller-audio/`;
const FRAME = 1600;                          // 100 ms at 16 kHz, like the real microphone (hindiEar.ts)

let queue: Float32Array[] = [];
export let active = false;

export function useTestMic(on: boolean) {
  active = on;
  queue = [];
}

/** Queues a line's recording; false if it wasn't recorded (then the caller speaks through the speaker) */
export async function playLine(text: string, rate: number): Promise<boolean> {
  const file = `${DIR}${lineId(text, rate)}.wav`;
  if (!(await FileSystem.getInfoAsync(file)).exists) return false;
  const bin = atob(await FileSystem.readAsStringAsync(file, { encoding: "base64" }));
  const pcm = new Int16Array((bin.length - 44) >> 1);
  for (let i = 0; i < pcm.length; i++) {
    const lo = bin.charCodeAt(44 + 2 * i), hi = bin.charCodeAt(45 + 2 * i);
    pcm[i] = (hi << 8) | lo;
  }
  for (let at = 0; at < pcm.length; at += FRAME) {
    const f = new Float32Array(FRAME);
    for (let i = 0; i < FRAME && at + i < pcm.length; i++) f[i] = pcm[at + i] / 32768;
    queue.push(f);
  }
  return true;
}

/** The next 100 ms: the caller's line, else a quiet room (a little noise, like a real microphone) */
export function nextFrame(): Float32Array {
  const f = queue.shift();
  if (f) return f;
  const quiet = new Float32Array(FRAME);
  for (let i = 0; i < FRAME; i++) quiet[i] = (Math.random() - 0.5) * 0.002;
  return quiet;
}
