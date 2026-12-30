// Mic in and audio out at a chosen sample rate (8 kHz for the phone, 16 kHz for the dashboard), in an
// AudioWorklet: code that runs on the browser's audio thread, 128 samples at a time, so nothing stutters.
//
//   const audio = await startAudio({ rate: 8000, chunk: 160, onChunk: (samples, level) => ... });
//   audio.play(float32)      queue audio to play (at `rate`)        audio.clear()   drop everything queued
//   audio.mark(name, cb)     cb() once everything queued before it has been played
//   audio.stop()
//
// The mic runs at 44.1/48 kHz. Going down to 8 kHz needs a low-pass filter first (else high sounds fold
// back down as noise: "aliasing"), then picking every 6th sample (48 kHz / 8 kHz). That's what a phone does.

const WORKLET = `
class IO extends AudioWorkletProcessor {
  constructor(options) {
    super();
    const { rate, chunk } = options.processorOptions;
    this.step = rate / sampleRate;            // output samples per input sample (e.g. 8000/48000)
    this.chunk = chunk;
    const fc = Math.min(0.45 * rate, 0.5 * sampleRate) / sampleRate, n = 63;
    this.taps = Float32Array.from({ length: n }, (_, i) => {   // windowed-sinc low-pass filter
      const x = i - (n - 1) / 2;
      const sinc = x === 0 ? 2 * fc : Math.sin(2 * Math.PI * fc * x) / (Math.PI * x);
      return sinc * (0.54 - 0.46 * Math.cos((2 * Math.PI * i) / (n - 1)));
    });
    this.hist = new Float32Array(n); this.h = 0;
    this.phase = 0; this.prev = 0; this.out = []; this.sum = 0;
    this.queue = []; this.pos = 0;             // playback: [{data} | {mark}], position in queue[0].data
    this.port.onmessage = (e) => {
      const m = e.data;
      if (m.type === "play") this.queue.push({ data: m.data });
      else if (m.type === "mark") this.queue.push({ mark: m.name });
      else if (m.type === "clear") { this.queue = []; this.pos = 0; }
    };
  }
  process(inputs, outputs) {
    const input = inputs[0] && inputs[0][0];
    if (input) for (let i = 0; i < input.length; i++) {
      this.hist[this.h] = input[i]; this.h = (this.h + 1) % this.hist.length;
      let y = 0;
      for (let k = 0; k < this.taps.length; k++) y += this.taps[k] * this.hist[(this.h + k) % this.hist.length];
      this.phase += this.step;
      if (this.phase >= 1) {                   // an output sample falls between prev and y
        this.phase -= 1;
        const t = 1 - this.phase / this.step;
        const s = this.prev + (y - this.prev) * Math.min(1, Math.max(0, t));
        this.out.push(s); this.sum += s * s;
        if (this.out.length === this.chunk) {
          this.port.postMessage({ type: "chunk", data: Float32Array.from(this.out),
                                  level: Math.sqrt(this.sum / this.chunk) });
          this.out = []; this.sum = 0;
        }
      }
      this.prev = y;
    }
    const output = outputs[0][0];
    for (let i = 0; i < output.length; i++) {
      while (this.queue.length && this.queue[0].mark !== undefined) {
        this.port.postMessage({ type: "played", name: this.queue.shift().mark });
      }
      if (!this.queue.length) { output[i] = 0; continue; }
      const d = this.queue[0].data, j = Math.floor(this.pos), f = this.pos - j;
      output[i] = d[j] + ((j + 1 < d.length ? d[j + 1] : d[j]) - d[j]) * f;
      this.pos += this.step;
      if (this.pos >= d.length) { this.pos -= d.length; this.queue.shift(); }
    }
    return true;
  }
}
registerProcessor("io", IO);
`;

async function startAudio({ rate, chunk, onChunk }) {
  // echoCancellation: the browser removes its own speaker sound from the mic, like a phone handset does.
  const stream = await navigator.mediaDevices.getUserMedia({
    audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true, channelCount: 1 },
  });
  const ctx = new AudioContext();
  await ctx.audioWorklet.addModule(URL.createObjectURL(new Blob([WORKLET], { type: "text/javascript" })));
  const node = new AudioWorkletNode(ctx, "io", { processorOptions: { rate, chunk }, outputChannelCount: [1] });
  const marks = new Map();
  node.port.onmessage = (e) => {
    if (e.data.type === "chunk") onChunk(e.data.data, e.data.level);
    else if (e.data.type === "played" && marks.has(e.data.name)) {
      marks.get(e.data.name)(); marks.delete(e.data.name);
    }
  };
  ctx.createMediaStreamSource(stream).connect(node);
  node.connect(ctx.destination);
  return {
    play: (data) => node.port.postMessage({ type: "play", data }),
    clear: () => node.port.postMessage({ type: "clear" }),
    mark: (name, cb) => { marks.set(name, cb); node.port.postMessage({ type: "mark", name }); },
    stop: () => { stream.getTracks().forEach((t) => t.stop()); ctx.close(); },
  };
}

// μ-law (G.711): how phone networks put each sample in one byte. Used by the phone page (Plivo's format).
function muLawEncode(samples) {
  const out = new Uint8Array(samples.length);
  for (let i = 0; i < samples.length; i++) {
    let x = Math.max(-32768, Math.min(32767, Math.round(samples[i] * 32768)));
    const sign = x < 0 ? 0x80 : 0;
    x = Math.min(Math.abs(x), 32635) + 0x84;
    let seg = 7;
    for (let m = 0x4000; (x & m) === 0 && seg > 0; m >>= 1) seg--;
    out[i] = ~(sign | (seg << 4) | ((x >> (seg + 3)) & 0x0f)) & 0xff;
  }
  return out;
}

function muLawDecode(bytes) {
  const out = new Float32Array(bytes.length);
  for (let i = 0; i < bytes.length; i++) {
    const b = ~bytes[i] & 0xff;
    const x = ((((b & 0x0f) << 3) + 0x84) << ((b & 0x70) >> 4)) - 0x84;
    out[i] = (b & 0x80 ? -x : x) / 32768;
  }
  return out;
}

const toBase64 = (bytes) => btoa(String.fromCharCode(...bytes));
const fromBase64 = (text) => Uint8Array.from(atob(text), (c) => c.charCodeAt(0));

// 16-bit PCM (the dashboard's format): float32 <-> Int16 bytes
function toPCM16(samples) {
  const out = new Int16Array(samples.length);
  for (let i = 0; i < samples.length; i++) out[i] = Math.max(-32768, Math.min(32767, Math.round(samples[i] * 32767)));
  return out.buffer;
}
const fromPCM16 = (buffer) => Float32Array.from(new Int16Array(buffer), (v) => v / 32768);
