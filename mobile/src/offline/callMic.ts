// The call's microphone (Hindi calls with IndicConformer): opened when the call starts, closed when it ends, the
// last 30 s kept on the phone (TinaHearingModule.kt). Before, a recorder started for each turn, ~0.5-2 s after
// Tina stopped talking: a caller who answered at once, like people do, lost the start of the sentence and had to
// say it again. Now each turn reads from the moment Tina stopped (or from where the caller started over her).
//
// Android's call processing is on (VOICE_COMMUNICATION: echo canceller + noise suppressor, what phone calls
// use). Tested on the Nothing Phone (2a) Plus: Tina's own voice from the loudspeaker came back as nothing
// ("करर", "") instead of her words, and people talking across the room were gone; the raw mic transcribed a
// whole conversation from the room. Neural denoisers (GTCRN, DPDFNet, VoxLock) made IndicConformer worse in a
// test with fan noise and background talk: not used.

import TinaHearing from "../../modules/tina-hearing";

export const FRAME = 1600;                    // 100 ms at 16 kHz
export let on = false;
let session = 0;                              // a new call: readers of the last one stop (one kept reading into
                                              // the next call, two listeners shared the voice detector)

export async function start(): Promise<string[]> {
  if (!TinaHearing) return [];
  const info = await TinaHearing.micStart("voice", true, false);
  on = true;
  session++;
  return info.effects;
}

export async function stop() {
  if (!on) return;
  on = false;
  await TinaHearing?.micStop().catch(() => {});
}

/** The position now (samples since the call started) */
export const now = (): number => (on && TinaHearing ? TinaHearing.micNow() : 0);

/** 100 ms frames from position `from` on, as they come (the ones already recorded at once); stop() ends it. */
export function follow(from: number, onFrame: (frame: Float32Array, at: number) => void): { stop: () => void } {
  let stopped = false, pos = Math.min(Math.max(0, from), now());     // never ahead of the mic (an old call's position)
  const mine = session;
  (async () => {
    while (!stopped && on && session === mine) {
      try {
        const { at, pcm } = await TinaHearing!.micRead(pos);
        const all = new Float32Array(pcm.buffer.slice(pcm.byteOffset, pcm.byteOffset + pcm.byteLength));
        const whole = Math.floor(all.length / FRAME);
        for (let i = 0; i < whole && !stopped; i++) onFrame(all.subarray(i * FRAME, (i + 1) * FRAME), at + i * FRAME);
        pos = at + whole * FRAME;
      } catch {}
      await new Promise((r) => setTimeout(r, 100));
    }
  })();
  return { stop: () => { stopped = true; } };
}
