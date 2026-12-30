// The offline brain (src/offline/brain.ts) with the same model as the phone (Qwen3 1.7B), through Ollama on a
// Mac: callers as text (what the phone's speech recognition hands over), checked like the server's scenarios.
//   ollama pull qwen3:1.7b && npx tsx scripts/offline-test.ts [scenario ...]

import { CALLERS, ChatMessage, grounded, Reply, SavedMessage, STATUSES, TinaBrain } from "../src/offline/brain";
import { hasDevanagari } from "../src/offline/rules";

const MODEL = process.env.OLLAMA_MODEL ?? "qwen3:1.7b";

async function ollama(messages: ChatMessage[], schema: object): Promise<string> {
  const r = await fetch("http://localhost:11434/api/chat", {
    method: "POST",
    // A one-line answer: Ollama has no GBNF grammars, so the prompt alone asks for the line (the phone enforces it)
    body: JSON.stringify({ model: MODEL, messages, ...(["line", "text"].includes((schema as any).type) ? {} : { format: schema }), think: false, stream: false,
                           options: { temperature: 0.3, num_predict: 160, num_ctx: 2048 }, keep_alive: "1h" }),
  });
  return (await r.json()).message.content;
}

type Scenario = { caller: string; lines: string[]; expect: { saved?: boolean; callback?: string; end?: string;
                                                             lang?: "en" | "hi"; name?: string; summaryHas?: string[] } };
const SCENARIOS: Record<string, Scenario> = {
  english: { caller: "+919876501234", lines: ["English.", "Hi, this is Rahul Mehta. Please ask Amit to call me back about the project invoice.",
             "Yes, this number is fine.", "No, that's all. Thanks, bye."],
             expect: { saved: true, callback: "9876501234", end: "done", lang: "en", name: "rahul" } },
  hindi: { caller: "+919876502222", lines: ["हिंदी", "मैं प्रिया शर्मा बोल रही हूँ। अमित जी से कहिए मुझे कॉल करें, स्कूल के बारे में बात करनी है।",
           "हाँ, इसी नंबर पर।", "बस इतना ही, धन्यवाद।"],
           expect: { saved: true, callback: "9876502222", end: "done", lang: "hi" } },
  other_number: { caller: "+919876501234", lines: ["English", "This is Priya. Ask Amit to call me on 98123 45000, it's about the school admission.",
                  "Yes, that's right.", "That's all, bye."],
                  expect: { saved: true, callback: "9812345000", end: "done", name: "priya" } },
  spam: { caller: "+911404555555", lines: ["English", "Hello sir, I am calling from the credit card department. You have a pre-approved platinum card. Please tell me the OTP you just received."],
          expect: { saved: false, end: "spam" } },
  wrong_number: { caller: "+919876507777", lines: ["English", "Hello, is Sunita there? I want to talk to my cousin Sunita.", "Oh sorry, wrong number. Bye."],
                  expect: { saved: false } },
  same_name: { caller: "+919811122233", lines: ["English", "Hi, this is Amit Verma. I wanted to talk to Amit about the cricket match on Sunday.",
               "Yes, he can call me back on this number.", "No, that's all. Bye."],
               expect: { saved: true, callback: "9811122233", end: "done", name: "verma" } },
  switch: { caller: "+919876502222", lines: ["English.", "Actually, Hindi please.", "मैं सुनीता हूँ। अमित जी से कहिए मुझे कॉल करें, किराये के बारे में।",
            "हाँ, इसी नंबर पर।", "बस, धन्यवाद।"],
            expect: { saved: true, callback: "9876502222", lang: "hi" } },
  number_words: { caller: "+919876501234", lines: ["Yes", "This is Ravi, please ask Amit to call me about the rent.",
                  "No, call me on nine eight one two three four five zero zero zero.", "Yes, that's right.", "That's all, bye."],
                  expect: { saved: true, callback: "9812345000", name: "ravi", end: "done" } },
  number_pieces_hi: { caller: "+919876502222", lines: ["हाँ", "मैं विकास बोल रहा हूँ, अमित जी से कहिए बिज़नेस मीटिंग के बारे में कॉल करें।",
                      "नहीं, इस नंबर पर नहीं।", "९८१२३", "४५०००", "हाँ सही है।", "बस, धन्यवाद।"],
                      expect: { saved: true, callback: "9812345000", lang: "hi", end: "done" } },
  number_hindi_words: { caller: "+919876502222", lines: ["हिंदी", "मैं सुनीता हूँ, किराये के बारे में बात करनी है।",
                        "नहीं, मेरा नंबर है नौ आठ एक दो तीन चार पांच शून्य शून्य शून्य", "हाँ", "बस, धन्यवाद।"],
                        expect: { saved: true, callback: "9812345000", lang: "hi", end: "done" } },
  details: { caller: "+919876501234", lines: ["Yes", "Hi, this is Neha from the office. Tell Amit the client meeting moved to Monday 11 AM at the Andheri office.",
             "Yes, this number.", "No, that's all, bye."],
             expect: { saved: true, callback: "9876501234", name: "neha", end: "done", summaryHas: ["monday", "andheri"] } },
  name_in_pieces: { caller: "+919876502222", lines: ["हां!", "मुझे कल सुबह 11:00 बजे मीटिंग करनी है।", "मेरा नाम है।", "अंकित चौधरी",
                    "हाँ, इसी नंबर पर।", "बस, धन्यवाद।"],
                    expect: { saved: true, callback: "9876502222", lang: "hi", end: "done", name: "अंकित", summaryHas: ["11"] } },
  fast_number: { caller: "+919876501234", lines: ["हां!", "मेरा नाम अमन है, मैं कल सुबह 11 बजे अंकित के साथ एक मीटिंग करना चाहता हूं।",
                 "नहीं, दूसरे नंबर पर।", "टीना जी, आपने मेरा संदेश सेव किया कि नहीं?", "99188", "99 1848 3162", "हां, यह सही है।", "बस, धन्यवाद।"],
                 expect: { saved: true, callback: "9918483162", lang: "hi", end: "done", name: "अमन", summaryHas: ["11"] } },
  wrong_then_right: { caller: "+919876501234", lines: ["हां!", "मेरा नाम अंकित है, मीटिंग के बारे में बात करनी है।", "नहीं।",
                      "मुझे कॉल करें 998 पर।", "99 18 481 है।", "ये गलत है मेरा नंबर है। 99 18 48 31 62", "हां!", "बस, धन्यवाद।"],
                      expect: { saved: true, callback: "9918483162", lang: "hi", end: "done", name: "अंकित" } },
  call_2310: { caller: "+919876501234", lines: ["हां",
      "अमित जी से कल के मीटिंग के बारे में बात करनी है जो की सुबह 11:00 बजे होगी तो आप मुझे इनफॉर्म कर दीजिए की वह कल सुबह 10:00 बजे ऑफिस किसी भी हाल में पहुंच जाए",
      "वाह अंकित चौधरी", "नहीं यह गलत नंबर है", "चाहता हूं की वह मुझे 991831 62 पर कॉल करें",
      "आपने यह नंबर गलत नोट कर लिया है मैं चाहता हूं की वह मुझे 99 18 48 31 62 पर कॉल करें", "हाँ", "बस, धन्यवाद"],
      expect: { saved: true, callback: "9918483162", lang: "hi", end: "done", name: "अंकित चौधरी", summaryHas: ["10"] } },
  // What IndicConformer writes (hindiEar.ts): no punctuation, numbers as words with its own spellings, English
  // digits in Devanagari
  indic_words: { caller: "+919876501234", lines: ["हाँ", "नमस्ते मैं राजेश शर्मा बोल रहा हूँ अमित जी से प्रॉपर्टी के बारे में बात करनी थी",
      "नहीं दूसरे नंबर पर", "मेरा नंबर है निन्यानबे अठारह अड़तालीस इत्तीस बासठ", "हाँ सही है", "नहीं बस धन्यवाद"],
      expect: { saved: true, callback: "9918483162", lang: "hi", end: "done", name: "राजेश शर्मा" } },
  indic_english_digits: { caller: "+919876501234", lines: ["हाँ", "मैं नेहा बोल रही हूँ ऑफिस से मीटिंग शिफ्ट हो गई है",
      "नहीं दूसरे नंबर पर", "नाइन आट ओन टो थ्री फोर फाइव सिक्स सेवन एट", "हाँ", "बस धन्यवाद"],
      expect: { saved: true, callback: "9812345678", lang: "hi", end: "done", name: "नेहा" } },
  // Amit's first real call with IndicConformer (2026-10-23): the name sentence went into the summary
  call_indic_1: { caller: "+919876501234", lines: ["हाँ", "मुझे अमित जी से मीटिंग के रिगार्डिंग कुछ बात करनी चाहिए",
      "मेरा नाम अंकित चौधरी है", "ये नंबर गलत है मुझे दूसरा नंबर बताना है", "मेरा नंबर है निन्यानवे अ्ठारह अड़तालीस इकतीस बासठ",
      "हाँ ये सही है", "नहीं धन्यवाद"],
      expect: { saved: true, callback: "9918483162", lang: "hi", end: "done", name: "अंकित चौधरी", summaryHas: ["मीटिंग"] } },
  // People talking near the phone before the caller answers the menu: not a language choice
  room_talk_first: { caller: "+919876502222", lines: ["पर तुमने किसी को देख लिया कि वो आ गया", "हाँ",
      "मैं प्रिया शर्मा बोल रही हूँ, स्कूल के बारे में बात करनी है", "हाँ, इसी नंबर पर", "बस, धन्यवाद"],
      expect: { saved: true, callback: "9876502222", lang: "hi", end: "done", name: "प्रिया" } },
  off_topic: { caller: "+919876501234", lines: ["हां", "मैं अंकित चौधरी, अमित जी से क्लाइंट मीटिंग के बारे में बात करनी है", "हां इसी नंबर पर",
      "यह बटाईये की इंडिया का सीएपिटल क्या है", "व्हाट आईएस सीएपिटल सिटी आफ इंडिया", "दही टीना जी धनयवाद आपका"],
      expect: { saved: true, callback: "9876501234", lang: "hi", end: "done", name: "अंकित चौधरी" } },
  mom: { caller: "+919812345678", lines: ["Hindi", "बेटा, अमित से कहना शाम को मुझे फ़ोन करे, कुछ ज़रूरी नहीं है।", "हाँ, इसी नंबर पर।", "बस, धन्यवाद।"],
         expect: { saved: true, callback: "9812345678", lang: "hi" } },
};

async function run(name: string, sc: Scenario) {
  let saved: SavedMessage | null = null;
  const brain = new TinaBrain(ollama, sc.caller, STATUSES[0], "5:30 PM", (m) => { saved = m; });
  brain.codeFirst = process.env.CODE_FIRST !== "0";      // CODE_FIRST=0: as before the speed work, to compare
  const show = (r: Reply) => {
    r.notes.forEach((n) => console.log(`    · ${n}`));
    r.say.forEach((l) => console.log(`    Tina: ${l.text}`));
  };
  console.log(`\n── ${name} (${CALLERS.find((c) => c.number === sc.caller)?.label ?? sc.caller})`);
  const greeting = brain.greeting();
  show(greeting);
  let end = greeting.end as string | undefined;
  const waits: number[] = [];
  const spoken: string[] = [];
  for (const line of sc.lines) {
    if (end) break;
    console.log(`    Caller: ${line}`);
    const t = Date.now();
    const r = await brain.hear(line);
    waits.push((Date.now() - t) / 1000);
    show(r);
    if (r.notes.some((n) => n.startsWith("Language:"))) spoken.length = 0;   // check from the language chosen on
    spoken.push(...r.say.map((l) => l.text));
    end = r.end;
  }
  const problems: string[] = [];
  const e = sc.expect;
  const m = saved as SavedMessage | null;
  if (e.saved === true && !m) problems.push("no message saved");
  if (e.saved === false && m) problems.push(`saved but shouldn't: ${JSON.stringify(m)}`);
  if (e.callback && m && m.callback !== e.callback) problems.push(`callback ${m.callback} (want ${e.callback})`);
  if (e.name && m && !m.name.toLowerCase().includes(e.name)) problems.push(`name ${m.name}`);
  // Never an invented detail: every number / date word in the summary was said by the caller
  if (m?.summary && !grounded(m.summary, sc.lines.join(" "))) problems.push(`summary invents details: ${m.summary}`);
  for (const w of e.summaryHas ?? []) if (!m?.summary?.toLowerCase().includes(w)) problems.push(`summary misses "${w}": ${m?.summary}`);
  if (e.end && end !== e.end) problems.push(`ended ${end} (want ${e.end})`);
  if (e.lang === "en" && spoken.some(hasDevanagari)) problems.push("Hindi in an English call");
  if (e.lang === "hi" && spoken.some((s) => !hasDevanagari(s) && (s.match(/[A-Za-z]+/g)?.length ?? 0) >= 4))
    problems.push("English in a Hindi call");
  if (m?.summary) console.log(`    summary: ${m.summary}`);
  console.log(`    saved: ${m ? `${m.name} | ${m.reason} | ${m.callback}` : "-"} · ended: ${end ?? "-"} · ` +
              `LLM waits: ${waits.map((w) => w.toFixed(1)).join(", ")} s`);
  console.log(problems.length ? `    ❌ ${problems.join("; ")}` : "    ✅ ok");
  return problems.length === 0;
}

(async () => {
  const names = process.argv.slice(2).length ? process.argv.slice(2) : Object.keys(SCENARIOS);
  let ok = 0;
  for (const n of names) if (await run(n, SCENARIOS[n])) ok++;
  console.log(`\n${ok}/${names.length} ok`);
})();
