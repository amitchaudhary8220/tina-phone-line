// The brain's model on the phone: Qwen3 1.7B (4-bit, Q4_0: the format llama.cpp runs fastest on ARM CPUs),
// downloaded once from Hugging Face into the app's storage (1.06 GB), then run by llama.rn (llama.cpp).
// The phone's Mali GPU isn't supported by llama.cpp here, so it runs on the CPU cores.

import * as FileSystem from "expo-file-system/legacy";
import { initLlama, LlamaContext } from "llama.rn";

import { brainMode, type ChatMessage } from "./brain";

export const MODEL_URL = "https://huggingface.co/unsloth/Qwen3-1.7B-GGUF/resolve/main/Qwen3-1.7B-Q4_0.gguf";
export const MODEL_BYTES = 1_060_000_000;
const MODEL_FILE = `${FileSystem.documentDirectory}qwen3-1.7b-q4_0.gguf`;
// Tina's fine-tuned adapter (LoRA, a few MB): Qwen3 1.7B trained on 4,500 caller sentences (name, reason and one of
// ~15 situations). Loaded on top of the model when it's on the phone; without it, the base model with examples.
export const ADAPTER_FILE = `${FileSystem.documentDirectory}tina-brain-lora.gguf`;
/** The fine-tuned adapter is in use (brain.ts then sends the short prompt it was trained with) */
export let adapterLoaded = false;

let context: LlamaContext | null = null;
let loading: Promise<LlamaContext> | null = null;

export async function modelReady(): Promise<boolean> {
  const info = await FileSystem.getInfoAsync(MODEL_FILE);
  return info.exists && (info.size ?? 0) > MODEL_BYTES * 0.95;
}

/** Download the model (resumes if interrupted). progress: 0..1 */
export async function downloadModel(progress: (fraction: number) => void): Promise<void> {
  const free = await FileSystem.getFreeDiskStorageAsync();
  if (free < MODEL_BYTES * 1.2) throw new Error(`Not enough free space: ${(free / 1e9).toFixed(1)} GB free, 1.3 GB needed`);
  const task = FileSystem.createDownloadResumable(MODEL_URL, MODEL_FILE, {}, (p) =>
    progress(p.totalBytesExpectedToWrite > 0 ? p.totalBytesWritten / p.totalBytesExpectedToWrite : 0));
  const result = await task.downloadAsync();
  if (!result || result.status !== 200) throw new Error(`Download failed (HTTP ${result?.status ?? "?"})`);
}

export async function deleteModel() {
  await releaseModel();
  await FileSystem.deleteAsync(MODEL_FILE, { idempotent: true });
}

/** Load the model into memory (a few seconds). Kept loaded between calls. */
export function loadModel(): Promise<LlamaContext> {
  if (context) return Promise.resolve(context);
  loading ??= FileSystem.getInfoAsync(ADAPTER_FILE).then((adapter) => initLlama({
    model: MODEL_FILE,
    ...(adapter.exists ? { lora: ADAPTER_FILE.replace(/^file:\/\//, "") } : {}),
    n_ctx: 2048,          // the extraction prompt is short: ~400 tokens per turn
    n_batch: 512,
    n_threads: 4,         // the 2 big cores + 2 small ones: more threads made phones slower, not faster
    use_mlock: false,
  }).then((c) => {
    context = c;
    adapterLoaded = adapter.exists;
    brainMode.fineTuned = adapter.exists;
    console.log(`[tina] model loaded${adapter.exists ? " with Tina's fine-tuned adapter" : " (no adapter: examples in the prompt)"}`);
    return c;
  })).finally(() => { loading = null; });
  return loading;
}

export async function releaseModel() {
  const c = context;
  context = null;
  await c?.release();
}

export type Timing = { cached: number; prompt: number; promptMs: number; predicted: number; predictedMs: number };
export let lastTiming: Timing | null = null;
export let settings = { threads: 4, grammar: true };

/** Pre-read the prompt start every turn shares (instructions + examples). The first time it takes ~10 s on the
 *  phone and it competed with the greeting and the caller's first answer; so it's saved to a file and later calls
 *  load it back in a fraction of a second. The file is named after the prompt: changed instructions = a new file. */
let warmedFor = "";
let warmFile = "";                                       // the saved prompt cache, reloaded after a summary
export async function warm(messages: ChatMessage[]): Promise<void> {
  const prefix = JSON.stringify(messages.slice(0, -1));
  let hash = 5381;
  for (let i = 0; i < prefix.length; i++) hash = ((hash << 5) + hash + prefix.charCodeAt(i)) | 0;
  const id = (hash >>> 0).toString(36);
  if (warmedFor === id) return;                          // already in memory (an earlier call in this app session)
  const file = `${FileSystem.documentDirectory}tina-prompt-${id}.session`;
  const c = await loadModel();
  const t0 = Date.now();
  if ((await FileSystem.getInfoAsync(file)).exists) {
    try {
      const r = await c.loadSession(file);
      warmedFor = id;
      warmFile = file;
      console.log(`[tina] prompt cache loaded: ${r.tokens_loaded} tokens in ${Date.now() - t0} ms`);
      return;
    } catch (e: any) {
      console.log(`[tina] prompt cache file unusable (${e?.message ?? e}): pre-reading again`);
    }
  }
  try {
    await complete(messages, { type: "text" }, { speculative: true, maxTokens: 1 });
    if (lastTiming) await c.saveSession(file, { tokenSize: lastTiming.cached + lastTiming.prompt });
    warmedFor = id;
    warmFile = file;
    console.log(`[tina] prompt pre-read and saved in ${Date.now() - t0} ms`);
  } catch {}                                             // stopped by the caller's first words: fine, done next time
}

let queue: Promise<unknown> = Promise.resolve();
let guessing = false;

/** The caller went on talking: the early guess (on their words so far) is stopped, it would only slow the
 *  hearing down (both on the phone's CPU: transcribing took 2.5 s instead of 0.4 next to it) */
export function stopGuess() {
  if (guessing) context?.stopCompletion().catch(() => {});
}

/** One completion as JSON that matches `schema` (llama.cpp turns the schema into a grammar: always valid JSON).
 *  One at a time (one model in memory). `speculative`: thinking started early on partial words; a real request
 *  stops it rather than waiting for it (the caller's final words were different). */
export async function complete(messages: ChatMessage[], schema: object,
                               opts: { threads?: number; grammar?: boolean; speculative?: boolean; maxTokens?: number } = {}): Promise<string> {
  // A running early guess is stopped by any newer request (they piled up: 4 in a row, 13 s on the phone)
  if (guessing) await context?.stopCompletion().catch(() => {});
  const run = queue.then(() => run1(messages, schema, opts));
  queue = run.catch(() => {});
  return run;
}

async function run1(messages: ChatMessage[], schema: object,
                    opts: { threads?: number; grammar?: boolean; speculative?: boolean; maxTokens?: number }): Promise<string> {
  const c = await loadModel();
  guessing = Boolean(opts.speculative);
  const grammar = opts.grammar ?? settings.grammar;
  const result = await c.completion({
    messages,
    jinja: true,                  // the model's own chat template (without it "<|im_start|>assistant" leaked out)
    // A one-line answer gets its GBNF grammar, a JSON schema becomes a JSON grammar
    ...(!grammar || (schema as any).type === "text" ? {} : (schema as any).type === "line" ? { grammar: (schema as any).gbnf }
                       : { response_format: { type: "json_schema" as const, json_schema: { strict: true, schema } } }),
    enable_thinking: false,       // Qwen3's "thinking" would cost seconds of tokens nobody hears
    n_threads: opts.threads ?? settings.threads,
    n_predict: opts.maxTokens ?? ((schema as any).type === "text" ? 70 : 40),
    temperature: 0.2,
  }).finally(() => { guessing = false; });
  const t = result.timings;
  if (t) {
    lastTiming = { cached: t.cache_n ?? 0, prompt: t.prompt_n, promptMs: t.prompt_ms, predicted: t.predicted_n, predictedMs: t.predicted_ms };
    console.log(`[tina] llm: ${t.cache_n ?? 0} cached + ${t.prompt_n} new prompt tokens in ${Math.round(t.prompt_ms)} ms, ` +
                `${t.predicted_n} tokens written in ${Math.round(t.predicted_ms)} ms (threads ${opts.threads ?? settings.threads}, grammar ${grammar})`);
  }
  // A summary (its own prompt) replaced the cached form prompt: load that back from its file (fast), so the next
  // turn doesn't re-read it (~10 s)
  if ((schema as any).type === "text" && warmFile && opts.maxTokens !== 1) {
    const t0 = Date.now();
    await c.loadSession(warmFile).then(() => console.log(`[tina] prompt cache restored in ${Date.now() - t0} ms`)).catch(() => {});
  }
  if ((result as any).interrupted) throw new Error("stopped");     // an early guess cut short: no answer
  const text = result.content || result.text || "";
  if ((schema as any).type === "line" || (schema as any).type === "text") return text.replace(/<\|im_start\|>assistant\s*/g, "").trim();
  // Only the JSON object: tested in the Android emulator, the answer came with template text in front of it
  const start = text.indexOf("{"), end = text.lastIndexOf("}");
  return start >= 0 && end > start ? text.slice(start, end + 1) : text;
}

/** Which settings are fastest on THIS phone: Tina's real extraction prompt, a new caller sentence each run
 *  (as in a call: the instructions are reused, the sentence is new), threads x grammar. Picks the fastest. */
export async function benchmark(report: (line: string) => void): Promise<string> {
  const { extractPrompt, SCHEMA } = await import("./brain");
  const EXTRACT = extractPrompt();
  const sentences = [
    "Hi, this is Rahul Mehta. Please ask Amit to call me back about the project invoice.",
    "मैं प्रिया शर्मा बोल रही हूँ, अमित जी से कहिए मुझे कॉल करें, स्कूल के बारे में।",
    "This is Sunil, his neighbour. Tell him to call me about the parking.",
    "Hello, I am calling from the bank about his locker renewal.",
    "Hi, it's Neha from the office, tell Amit the meeting moved to Monday.",
    "मेरा नाम विकास है, अमित से बोलिए मुझे बिज़नेस मीटिंग के बारे में कॉल करें।",
  ];
  await complete([{ role: "system", content: EXTRACT }, { role: "user", content: "Hello" }], SCHEMA);   // warm-up: caches the instructions
  const results: Array<{ label: string; ms: number; threads: number; grammar: boolean }> = [];
  let i = 0;
  for (const threads of [2, 4, 6]) {
    for (const grammar of [true, false]) {
      const t0 = Date.now();
      const out = await complete([{ role: "system", content: `${EXTRACT}\nLANGUAGE for reason: English.` },
                                  { role: "user", content: `The caller now says: ${sentences[i++ % sentences.length]}` }],
                                 SCHEMA, { threads, grammar });
      const ms = Date.now() - t0;
      const { parseAnswer } = await import("./brain");
      const valid = Boolean(parseAnswer(out).intent);
      const t = lastTiming!;
      const label = `${threads} threads, grammar ${grammar ? "on" : "off"}`;
      report(`${label}: ${(ms / 1000).toFixed(1)} s (read ${t.prompt} tokens in ${(t.promptMs / 1000).toFixed(1)} s, ` +
             `wrote ${t.predicted} in ${(t.predictedMs / 1000).toFixed(1)} s)${valid ? "" : " ✗ invalid JSON"}`);
      if (valid) results.push({ label, ms, threads, grammar });
    }
  }
  const best = results.sort((a, b) => a.ms - b.ms)[0];
  if (best) settings = { threads: best.threads, grammar: best.grammar };
  return best ? `Fastest: ${best.label} (${(best.ms / 1000).toFixed(1)} s) · now used for calls` : "No valid result";
}
