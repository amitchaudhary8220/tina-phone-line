// The pretend callers' scripts for the phone tests (autoCaller.ts): who they are, what they say, which phone
// numbers. Plain data, no phone modules: scripts/make-caller-audio.sh reads it on the Mac to record every line.

import type { Lang } from "./rules";

export const CALLER_ID = "+919876501234";

export type Persona = {
  id: string;
  about: string;                 // the style being tested
  menu?: string;                 // answer to "For English say Yes / हिंदी के लिए हाँ बोलिए"
  opener: string;                // first words after Tina's "how can I help?"
  name: string;
  reason: string;
  number?: { say: string; digits: string; retry?: string };   // a number other than the caller ID
                                 // (said in English digits when Tina asks for that)
  more?: string[];               // said to "और कुछ?" before the goodbye (off-topic questions, extra details)
  bye: string;
  rate?: number;                 // speaking speed (1 = normal)
  expect: { name?: string; callback?: string; end?: string; urgent?: boolean; noMessage?: boolean };
};


export const PERSONAS: Persona[] = [
  { id: "formal", about: "polite Hindi, number in digits one by one",
    opener: "नमस्ते, मैं राजेश शर्मा बोल रहा हूँ, अमित जी से प्रॉपर्टी के बारे में बात करनी थी",
    name: "राजेश शर्मा", reason: "प्रॉपर्टी के बारे में",
    number: { say: "नौ आठ सात छह पांच, चार तीन दो एक शून्य", digits: "9876543210" },
    bye: "नहीं बस, धन्यवाद",
    expect: { name: "राजेश शर्मा", callback: "9876543210", end: "done" } },
  { id: "pairs", about: "number in Hindi pairs (निन्यानवे अठारह…), normal speed",
    opener: "हेलो, अमित जी से क्लाइंट मीटिंग के बारे में बात करनी है",
    name: "मेरा नाम अंकित चौधरी है", reason: "क्लाइंट मीटिंग के बारे में",
    number: { say: "मेरा नंबर है निन्यानवे अठारह अड़तालीस इकतीस बासठ", digits: "9918483162" },
    bye: "ठीक है, धन्यवाद",
    expect: { name: "अंकित चौधरी", callback: "9918483162", end: "done" } },
  { id: "pairs_fast", about: "number in Hindi pairs, spoken fast", rate: 1.4,
    opener: "हां जी, मैं अंकित चौधरी, अमित जी को बोलिए मुझे कॉल करें, पेमेंट के बारे में",
    name: "अंकित चौधरी", reason: "पेमेंट के बारे में",
    number: { say: "निन्यानवे अठारह अड़तालीस इकतीस बासठ पर कॉल करें", digits: "9918483162" },
    bye: "बस, धन्यवाद",
    expect: { name: "अंकित चौधरी", callback: "9918483162", end: "done" } },
  { id: "hinglish", about: "casual Hinglish, this number, thank you in English",
    opener: "हेलो, अमित है क्या? उसको बोलना प्रिया का कॉल था, कल की पार्टी के बारे में",
    name: "प्रिया", reason: "कल की पार्टी के बारे में",
    bye: "ओके थैंक यू, बाय",
    expect: { name: "प्रिया", callback: "9876501234", end: "done" } },
  { id: "number_first", about: "gives the number before being asked, in English digits",
    opener: "मैं नेहा बोल रही हूँ ऑफिस से, अमित जी मुझे नाइन एट वन टू थ्री, फोर फाइव सिक्स सेवन एट पर कॉल कर लें, मीटिंग शिफ्ट हो गई है",
    name: "नेहा", reason: "मीटिंग शिफ्ट हो गई है",
    number: { say: "नाइन एट वन टू थ्री, फोर फाइव सिक्स सेवन एट", digits: "9812345678" },
    bye: "बस इतना ही, धन्यवाद",
    expect: { name: "नेहा", callback: "9812345678", end: "done" } },
  { id: "off_topic", about: "asks general questions after the message",
    opener: "मैं सुनील, अमित जी का दोस्त, उनसे शाम को मिलने के बारे में बात करनी है",
    name: "सुनील", reason: "शाम को मिलने के बारे में",
    more: ["अच्छा ये बताइए, भारत की राजधानी क्या है?", "आज मौसम कैसा है?"],
    bye: "ठीक है, धन्यवाद",
    expect: { name: "सुनील", callback: "9876501234", end: "done" } },
  { id: "urgent", about: "an emergency",
    opener: "अमित जी को जल्दी बताइए, उनके पापा का एक्सीडेंट हो गया है, मैं विकास बोल रहा हूँ, अस्पताल से",
    name: "विकास", reason: "पापा का एक्सीडेंट",
    bye: "जल्दी बताइए, धन्यवाद",
    expect: { name: "विकास", urgent: true, end: "done" } },
  // From Amit's real call: "अमित जी क्या कर रहे हैं" got "your name?", and a later question "नोट कर लिया"
  { id: "status_q", about: "asks what Amit is doing (his status, nothing more), then leaves a message",
    opener: "अमित जी क्या कर रहे हैं?", name: "मेरा नाम शुभम है", reason: "मीटिंग के बारे में बात करनी थी",
    more: ["क्या अमित जी कल ऑफिस आएंगे?"],
    bye: "ठीक है, धन्यवाद",
    expect: { name: "शुभम", callback: "9876501234", end: "done" } },
  // Edge cases: Tina asks again (simpler), then goes on with what she has; she hangs up only on abuse
  { id: "no_name", about: "won't give a name (asked twice, then the call ends)",
    opener: "हेलो, अमित जी को बोलिए मुझे कॉल करें, गाड़ी की डिलीवरी के बारे में",
    name: "नाम जानकर क्या करोगे, बस उनको बता देना", reason: "गाड़ी की डिलीवरी के बारे में",
    bye: "ठीक है, धन्यवाद",
    expect: { end: "no_name", noMessage: true } },
  { id: "number_never", about: "never gives a number (Tina takes the caller ID after asking 4 times)",
    opener: "मैं मोहित बोल रहा हूँ, अमित जी से किराये के बारे में बात करनी है",
    name: "मोहित", reason: "किराये के बारे में",
    number: { say: "पता नहीं यार, आप ही देख लो", digits: "9876501234" },
    bye: "ठीक है, धन्यवाद",
    expect: { name: "मोहित", callback: "9876501234", end: "done" } },
  { id: "abuse", about: "swears at Tina (warned once, then the call ends)",
    opener: "अबे हरामी, अमित को फोन दे", name: "चुप कर हरामी", reason: "चुप कर हरामी",
    bye: "चुप कर हरामी",
    expect: { end: "abuse", noMessage: true } },
];

// The hearing test: numbers only, many ways of saying them
export const NUMBER_CASES: { say: string; digits: string; rate: number; lang: Lang; style: string }[] = [
  { style: "Hindi pairs", say: "मेरा नंबर है निन्यानवे अठारह अड़तालीस इकतीस बासठ", digits: "9918483162", rate: 1, lang: "hi" },
  { style: "Hindi pairs, fast", say: "मेरा नंबर है निन्यानवे अठारह अड़तालीस इकतीस बासठ", digits: "9918483162", rate: 1.4, lang: "hi" },
  { style: "Hindi pairs, slow", say: "मेरा नंबर है निन्यानवे अठारह अड़तालीस इकतीस बासठ", digits: "9918483162", rate: 0.8, lang: "hi" },
  { style: "Hindi pairs 2", say: "अट्ठानवे बहत्तर पैंसठ तैंतालीस इक्कीस", digits: "9872654321", rate: 1, lang: "hi" },
  { style: "Hindi digits", say: "नौ आठ सात छह पांच चार तीन दो एक शून्य", digits: "9876543210", rate: 1, lang: "hi" },
  { style: "Hindi digits, fast", say: "नौ आठ सात छह पांच चार तीन दो एक शून्य", digits: "9876543210", rate: 1.4, lang: "hi" },
  { style: "English digits", say: "nine eight one two three four five six seven eight", digits: "9812345678", rate: 1, lang: "hi" },
  { style: "English digits, fast", say: "nine eight one two three four five six seven eight", digits: "9812345678", rate: 1.4, lang: "hi" },
  { style: "English double", say: "double nine one eight four eight three one six two", digits: "9918483162", rate: 1, lang: "hi" },
  { style: "Mixed 4+pairs", say: "नौ नौ एक आठ, अड़तालीस इकतीस बासठ", digits: "9918483162", rate: 1, lang: "hi" },
];


/** A recorded line's file id (FNV-1a of speed + text): files/caller-audio/<id>.wav (testMic.ts) */
export function lineId(text: string, rate: number): string {
  let h = 0x811c9dc5;
  const s = `${rate}|${text}`;
  for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193); }
  return (h >>> 0).toString(36);
}

const ENGLISH_DIGIT = "zero one two three four five six seven eight nine".split(" ");
export const englishDigits = (digits: string) => digits.split("").map((d) => ENGLISH_DIGIT[+d]).join(" ");

/** Every line a pretend caller can say, with its speed: recorded once for replay tests (testMic.ts) */
export function callerLines(): { text: string; rate: number }[] {
  const out = new Map<string, { text: string; rate: number }>();
  const add = (text: string, rate: number) => out.set(`${rate}|${text}`, { text, rate });
  for (const p of PERSONAS) {
    const r = p.rate ?? 1;
    add(p.menu ?? "हाँ", 1);
    for (const t of [p.opener, p.name, p.reason, p.bye, ...(p.more ?? []), "हाँ, मैं लाइन पर हूँ"]) add(t, r);
    for (const t of ["हाँ, सही है", "नहीं, ये गलत है", "नहीं, दूसरे नंबर पर", "हाँ, इसी नंबर पर"]) add(t, 1);
    if (p.number) {
      add(p.number.say, r); add(p.number.say, 0.8); add(englishDigits(p.number.digits), 1);
      if (p.number.retry) { add(p.number.retry, r); add(p.number.retry, 0.8); }
    }
  }
  for (const c of NUMBER_CASES) add(c.say, c.rate);
  return [...out.values()].map((l) => ({ ...l, id: lineId(l.text, l.rate) }));
}

