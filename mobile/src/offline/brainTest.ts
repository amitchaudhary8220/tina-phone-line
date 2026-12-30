// Dev builds: the brain's test set (brainCases.ts) run on the phone with the real model (Qwen3 1.7B). Each
// sentence is heard at its moment of a call; what Tina did is read from her reply (MARKS) and scored.
// Started from the Mac: scripts/phone-test.sh brain [group or moment]. Results: "[braintest]" lines.

import { type Reply, STATUSES, TinaBrain } from "./brain";
import { type Act, BRAIN_CASES } from "./brainCases";
import { complete, loadModel } from "./model";
import { CALLER_ID } from "./personas";

// What Tina did, by the words of her reply (brain.ts S()), Hindi and English
const MARKS: [Act, RegExp][] = [
  ["status", /अभी (मीटिंग में|व्यस्त|गाड़ी चला रहे|फ़ोन से दूर|उपलब्ध नहीं) हैं|\b(is|are) (in a meeting|busy|driving|away from the phone|not available)/i],
  ["cant_answer", /इसका जवाब मैं नहीं दे सकती|can't answer that/],
  ["off_topic", /इसमें मैं मदद नहीं कर सकती|can't help with that/],
  ["identity", /AI असिस्टेंट|an AI assistant|AI assistant/],
  ["privacy", /निजी जानकारी|personal details/],
  ["repeat", /^जी, मैंने कहा|^I said/],
  ["hold", /इंतज़ार कर रही|take your time/i],
  ["sorry", /असुविधा के लिए माफ़ी|sorry for the trouble/i],
  ["clarify", /दोबारा बता सकते|say that again/],
  ["ask_name", /नाम जान सकती|अपना नाम बताइए|have your name|tell me your name/],
  ["ask_reason", /किस बारे में बात करनी है|What is it about/],
  ["ask_number", /किस नंबर पर कॉल करें|नंबर नहीं दिख रहा|Which number|tell me your number/],
  ["read_back", /लिखा है। क्या यह सही है|Is that right\?/],
  ["more_digits", /बाकी नंबर|अंक मिले|सही नहीं लग रहा|पूरा 10 अंकों|rest of the number|only got|doesn't look right/],
  ["recap", /बता दूँगी कि|बता दूँगी:|संदेश .*पहुँचा दूँगी, और|I'll tell|I'll pass/],
  ["noted", /नोट कर लिया|Noted|noted your message/],
  ["go_on", /जी, बताइए|go ahead/i],
  ["urgent", /ज़रूरी लग रहा है|sounds urgent/],
  ["abuse_warn", /शालीन भाषा|keep it polite/],
  ["switch_lang", /continue in English|हिंदी में बात करते हैं/],
];
const ENDS: Record<string, Act> = { done: "goodbye", spam: "spam_end", wrong_number: "wrong_end", abuse: "abuse_end", no_name: "no_name_end" };

export function actsOf(reply: Reply): Act[] {
  const text = reply.say.map((l) => l.text).join(" ");
  const acts = MARKS.filter(([, re]) => re.test(text)).map(([a]) => a);
  if (reply.end && ENDS[reply.end]) acts.push(ENDS[reply.end]);
  return acts;
}

export async function brainTest(only?: string): Promise<string> {
  await loadModel();
  const groups = new Map<string, { ok: number; n: number }>();
  let ok = 0, n = 0, ms = 0;
  for (const tc of BRAIN_CASES) {
    if (only && !tc.group.includes(only) && tc.moment !== only) continue;
    const brain = new TinaBrain((m, s, speculative) => complete(m, s, { speculative }), CALLER_ID, STATUSES[1], "", () => {});
    brain.testMoment(tc.moment);
    const t0 = Date.now();
    let reply: Reply;
    try { reply = await brain.hear(tc.say); } catch (e: any) { reply = { say: [{ text: `ERROR ${e?.message ?? e}`, lang: "hi" }], notes: [] }; }
    const took = Date.now() - t0;
    ms += took;
    const acts = actsOf(reply);
    const pass = tc.expect.some((a) => acts.includes(a));
    n++;
    if (pass) ok++;
    const g = groups.get(tc.group) ?? { ok: 0, n: 0 };
    groups.set(tc.group, { ok: g.ok + (pass ? 1 : 0), n: g.n + 1 });
    console.log(`[braintest] ${pass ? "✓" : "✗"} ${tc.group} | ${tc.moment} | "${tc.say}" → ${acts.join("+") || "-"}` +
                `${pass ? "" : ` (wanted ${tc.expect.join("/")})`} · ${took} ms · Tina: ${reply.say.map((l) => l.text).join(" ")}`);
  }
  for (const [g, r] of groups) if (r.ok < r.n) console.log(`[braintest] group ${g}: ${r.ok}/${r.n}`);
  const line = `[braintest] SCORE ${ok}/${n} (${Math.round((100 * ok) / Math.max(1, n))}%), ${Math.round(ms / Math.max(1, n))} ms a sentence`;
  console.log(line);
  return line;
}
