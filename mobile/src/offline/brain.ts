// Tina's brain for the offline mode, built for a SMALL model on the phone (Qwen3 1.7B).
//
// On the server Mercury holds the conversation and code checks it. Tested here, the 1.7B model couldn't: it
// asked a telemarketer for the OTP, saved "अमित" as Mom's name, garbled Hindi. So the roles are swapped:
//   the model EXTRACTS (name, reason, number, what the caller wants) as a short JSON, and
//   code DECIDES and SPEAKS, from sentences written in both languages (no mixing, ever).
// Like an enterprise voice bot: slots (name, reason, callback number) filled one question at a time.
// The LLM is passed in (`llm`), so the same code runs on the phone (llama.rn) and on a Mac (Ollama) for tests.

import { HINDI_NUMBER_WORDS, numbersToDigits } from "./numbers";

/** The model has Tina's fine-tuned adapter (set by model.ts when it loads): the short prompt it was trained with */
export const brainMode = { fineTuned: false };
import {
  askedForOwner, askedToSwitch, asksPrivate, BAS_BYE, chooseLanguage, FILLER, GIVES_MESSAGE, HOLD_ON, HOW_ARE_YOU, LEAVING, SAY_AGAIN, UPSET, WHO_ARE_YOU, ON_THE_LINE, ownerNowQuestion, QUESTION, CLOSING, digitsOf, EMERGENCY, FAREWELL, hasDevanagari, Lang, LANGUAGE_NAME,
  generalQuestion, last10, SPAM_SIGNS, spokenDigits, THIS_NUMBER,
} from "./rules";
import { en, hi, owner, ownerVersion } from "./owner";

export type ChatMessage = { role: "system" | "user" | "assistant"; content: string };
export type LlmFn = (messages: ChatMessage[], schema: object, speculative?: boolean) => Promise<string>;
export type Line = { text: string; lang: Lang };
export type EndReason = "done" | "spam" | "wrong_number" | "silence" | "rejected" | "abuse" | "no_name";
/** interruptible: false = said in full, nobody listens (the greeting: over a loudspeaker the phone heard its own
 *  English greeting written in Hindi letters, "…हिंदी के लिए…", and took it for the caller choosing Hindi) */
export type Reply = { say: Line[]; end?: EndReason; notes: string[]; interruptible?: boolean;
                      /** the line that is the Hindi menu ("हिंदी के लिए, हाँ बोलिए"): a "Yes" over it means English */
                      menuAt?: number;
                      /** "एक मिनट रुकिए": listen this long before "are you still there?" */
                      waitSeconds?: number };
export type SavedMessage = {
  id: string; at: string; callerId: string; name: string; reason: string; callback: string; urgent: boolean;
  summary?: string;        // what the caller wants Amit to know, in one sentence (the model writes it, code checks it)
  said?: string[];         // the caller's own words about the message, exactly as heard
};

export type Status = { key: string; en: string; hi: string };
export const STATUSES: Status[] = [
  { key: "meeting", en: "in a meeting", hi: "मीटिंग में" },
  { key: "busy", en: "busy", hi: "व्यस्त" },
  { key: "driving", en: "driving", hi: "गाड़ी चला रहे" },
  { key: "away", en: "away from the phone", hi: "फ़ोन से दूर" },
  { key: "sleeping", en: "not available", hi: "उपलब्ध नहीं" },
];

export type Caller = { label: string; number: string; name?: string; blocked?: boolean };
export const CALLERS: Caller[] = [
  { label: "New caller", number: "+919876501234" },
  { label: "Mom (family)", number: "+919812345678", name: "Mom" },
  { label: "Rajesh (boss)", number: "+919900011122", name: "Rajesh" },
  { label: "Telemarketer", number: "+911404555555" },
  { label: "Blocked number", number: "+919000066666", blocked: true },
];

type Two = Record<Lang, string>;
/** Tina's lines, for the owner set in the app (owner.ts: a name, or none: "an AI assistant", "they" / "वे").
 *  Rebuilt when the name changes (S()). */
function makeSay() {
  const E = en(), H = hi();
  const assistant = E.named ? `${E.poss} AI assistant` : "an AI assistant";
  return {
  disclosure: (name?: string) =>
    `${name ? `Hi ${name}! This is` : "Hi, this is"} Tina, ${assistant}, and this call is recorded.`,
  menuEn: "For English, say Yes.",
  menuHi: "हिंदी के लिए, हाँ बोलिए।",
  status: (s: Status, until: string): Two => ({
    en: `${E.is} ${s.en}${until ? ` until ${until}` : ""}.`,
    hi: `${H.who} अभी ${s.hi} हैं${until ? `, ${until} तक` : ""}।`,
  }),
  help: { en: "How can I help you?", hi: "मैं आपकी क्या मदद कर सकती हूँ?" },
  // "What is he doing / where is he?": his status, and nothing more (private), never "I don't know"
  ownerNow: (s: Status, until: string): Two => ({
    en: `${E.is} ${s.en}${until ? ` until ${until}` : ""}. I can't share more than that, but I'll pass your message to ${E.obj}.`,
    hi: `${H.who} अभी ${s.hi} हैं${until ? `, ${until} तक` : ""}। इससे ज़्यादा जानकारी मैं नहीं दे सकती, पर आपका संदेश ${H.tak} पहुँचा दूँगी।`,
  }),
  // A question only the owner can answer: it goes to him with the message
  cantAnswer: { en: `I can't answer that myself, but I'll pass your question on to ${E.obj}.`,
                hi: `इसका जवाब मैं नहीं दे सकती, पर आपका सवाल ${H.tak} पहुँचा दूँगी।` },
  goOn: { en: "Yes, go ahead.", hi: "जी, बताइए।" },
  goOnHelp: { en: "Yes, go ahead, how can I help you?", hi: "जी, बताइए, मैं आपकी क्या मदद कर सकती हूँ?" },
  identity: { en: `I'm Tina, ${E.named ? `${E.poss} AI assistant` : "an AI assistant"}. I can take a message for ${E.obj}.`,
              hi: `मैं टीना हूँ, ${H.named ? `${H.ki} AI असिस्टेंट` : "एक AI असिस्टेंट"}। मैं ${H.keLiye} आपका संदेश ले सकती हूँ।` },
  fine: { en: "I'm fine, thank you!", hi: "मैं ठीक हूँ, धन्यवाद!" },
  privacy: { en: `Sorry, I can't share ${E.poss} personal details. But I'll pass your message to ${E.obj}.`,
             hi: `माफ़ कीजिए, मैं ${H.ki} निजी जानकारी नहीं दे सकती। पर आपका संदेश ${H.tak} पहुँचा दूँगी।` },
  repeat: (line: string): Two => ({ en: `I said: ${line}`, hi: `जी, मैंने कहा: ${line}` }),
  hold: { en: "Sure, take your time. I'm waiting.", hi: "जी, ज़रूर। मैं इंतज़ार कर रही हूँ।" },
  upset: { en: `Sorry for the trouble. I'm ${E.named ? `${E.poss} AI assistant` : "an AI assistant"}, and I'll make sure your message reaches ${E.obj}.`,
           hi: `असुविधा के लिए माफ़ी चाहती हूँ। मैं ${H.named ? `${H.ki} AI असिस्टेंट` : "एक AI असिस्टेंट"} हूँ, आपकी बात ${H.tak} ज़रूर पहुँचाऊँगी।` },
  leaving: { en: `No problem. I'll let ${E.obj} know you called. Goodbye!`, hi: `कोई बात नहीं, मैं ${H.ko} बता दूँगी कि आपने कॉल किया था। नमस्ते!` },
  aQuestion: { en: "a question", hi: "एक सवाल" },
  switched: { en: "Sure, let's continue in English.", hi: "ठीक है, अब हिंदी में बात करते हैं।" },
  askName: { en: "May I have your name, please?", hi: "क्या मैं आपका नाम जान सकती हूँ?" },
  // Asked a 2nd time, saying why, with an example. No name after that: the call ends (Amit's rule: a message from
  // "Unknown" is no use, and spam callers don't give one). An urgent call is still taken.
  askNameAgain: { en: "Sorry, I need your name to take the message. Please tell me your name, for example: Rahul Sharma.",
                  hi: "माफ़ कीजिए, संदेश के लिए आपका नाम ज़रूरी है। कृपया अपना नाम बताइए, जैसे: राहुल शर्मा।" },
  // No usable number after asking 4 times: the number they're calling from, or the message without a number
  numberFromCallerId: { en: "No problem, I'll note the number you're calling from.",
                        hi: "कोई बात नहीं, मैं वह नंबर नोट कर लेती हूँ जिससे आप कॉल कर रहे हैं।" },
  numberSkipped: { en: "No problem, I'll note your message without a number.",
                   hi: "कोई बात नहीं, मैं आपका संदेश बिना नंबर के नोट कर लेती हूँ।" },
  numberLooksWrong: { en: "Sorry, that number doesn't look right. Could you say it again, please?",
                      hi: "माफ़ कीजिए, यह नंबर सही नहीं लग रहा। कृपया दोबारा बताइए।" },
  polite: { en: "Please, let's keep it polite. How can I help you?",
            hi: "कृपया शालीन भाषा में बात कीजिए। मैं आपकी क्या मदद कर सकती हूँ?" },
  askReason: (name: string): Two => ({ en: `Thanks${name ? `, ${name}` : ""}. What is it about?`,
                                       hi: `धन्यवाद${name ? ` ${name} जी` : ""}। किस बारे में बात करनी है?` }),
  // Always asked straight out (Amit: no "the number ending in 1 2 3 4?"). "इसी नंबर पर" / "this number" still
  // means the caller ID. "I'm writing it down": callers slow down for that, like for a human receptionist.
  askCallback: { en: `Which number should ${E.who} call you back on? Go ahead, I'm writing it down.`,
                 hi: `${H.who} आपको किस नंबर पर कॉल करें? बोलिए, मैं लिख रही हूँ।` },
  // Natural, the way people say numbers (Amit's call: no "five digits at a time"). Pieces still work: code
  // collects digits across sentences and asks for the rest.
  askOtherNumber: { en: `Which number should ${E.he} call? Go ahead, I'm writing it down.`,
                    hi: "वे किस नंबर पर कॉल करें? बोलिए, मैं लिख रही हूँ।" },
  noCallerId: { en: "I can't see the number you're calling from. Could you tell me your number, please?",
                hi: "मुझे आपका नंबर नहीं दिख रहा। कृपया अपना नंबर बताइए।" },
  saved: { en: "Yes, I've noted your message.", hi: "जी, मैंने आपका संदेश नोट कर लिया है।" },
  askFullNumber: { en: "Could you say the full 10-digit number, please?",
                   hi: "क्या आप पूरा 10 अंकों का नंबर बता सकते हैं?" },
  morePlease: { en: "Okay. And the rest of the number?", hi: "जी। और बाकी नंबर?" },
  cameShort: (got: string, tries: number): Two => ({
    en: `I only got ${spokenDigits(got)}, that's ${got.length} digits. Could you say the full number again, a little slower?`,
    // The 2nd time: in English digits. Tested on the phone, Google's Hindi recognizer got English digits right
    // every time ("nine eight one…", even fast), Hindi digit words (नौ आठ सात…) never.
    hi: tries > 1 ? `माफ़ कीजिए, मुझे सिर्फ़ ${got.length} अंक मिले। क्या आप नंबर इंग्लिश में बता सकते हैं, जैसे नाइन, एट, वन?`
                  : `मुझे सिर्फ़ ${spokenDigits(got)} मिला, यानी ${got.length} अंक। कृपया पूरा नंबर एक बार फिर, थोड़ा धीरे बताइए।`,
  }),
  readBack: (n: string): Two => ({ en: `I have ${spokenDigits(n)}. Is that right?`,
                                   hi: `मैंने ${spokenDigits(n)} लिखा है। क्या यह सही है?` }),
  // No name (the caller didn't give one): "that you called…" / "कि आपने…" (it said "कि  ने…")
  recap: (name: string, reason: string, n: string, mine: boolean): Two => ({
    en: `I'll tell ${E.obj} that ${name || "you"} called about ${reason}, and ${E.he}'ll call you back on ${mine ? "this number" : spokenDigits(n)}. Is there anything else?`,
    hi: `मैं ${H.ko} बता दूँगी कि ${name ? `${name} ने` : "आपने"} ${reason} के बारे में कॉल किया, और वे आपको ${mine ? "इसी नंबर" : spokenDigits(n)} पर कॉल करेंगे। और कुछ?`,
  }),
  recapSummary: (summary: string, n: string, mine: boolean): Two => ({
    en: `I'll tell ${E.obj}: ${summary.replace(/[.!]*$/, ".")} ${E.He}'ll call you back on ${mine ? "this number" : spokenDigits(n)}. Is there anything else?`,
    hi: `मैं ${H.ko} बता दूँगी: ${summary.replace(/[।.!]*$/, "।")} वे आपको ${mine ? "इसी नंबर" : spokenDigits(n)} पर कॉल करेंगे। और कुछ?`,
  }),
  recapNoNumber: (name: string, reason: string): Two => ({
    en: `I'll tell ${E.obj} that ${name || "you"}${reason ? ` called about ${reason}` : " called"}. Is there anything else?`,
    hi: `मैं ${H.ko} बता दूँगी कि ${reason ? `${name ? `${name} ने` : "आपने"} ${reason} के बारे में कॉल किया` : `${name || "आप"} का कॉल आया था`}। और कुछ?` }),
  recapNoReason: (name: string, n: string, mine: boolean): Two => ({
    en: `I'll pass ${name ? `${name}'s` : "your"} message to ${E.obj}, and ${E.he}'ll call you back on ${mine ? "this number" : spokenDigits(n)}. Is there anything else?`,
    hi: `मैं ${name ? `${name} का` : "आपका"} संदेश ${H.tak} पहुँचा दूँगी, और वे आपको ${mine ? "इसी नंबर" : spokenDigits(n)} पर कॉल करेंगे। और कुछ?`,
  }),
  noted: { en: "Noted. Is there anything else?", hi: "नोट कर लिया। और कुछ?" },
  offTopic: { en: `Sorry, I can't help with that: I'm Tina, ${E.named ? `${E.poss} assistant` : "an AI assistant"}, and I only take messages for ${E.him}.`,
              hi: `माफ़ कीजिए, इसमें मैं मदद नहीं कर सकती: मैं टीना हूँ, ${H.named ? `${H.ki} असिस्टेंट` : "एक AI असिस्टेंट"}, और सिर्फ़ उनके लिए संदेश लेती हूँ।` },
  moreForOwner: { en: `Is there anything else for ${E.obj}?`, hi: `${H.keLiye} और कुछ?` },
  urgent: { en: `This sounds urgent: I'm marking it urgent for ${E.obj} right now.`,
            hi: `यह ज़रूरी लग रहा है: मैं इसे ${H.keLiye} अभी ज़रूरी मार्क कर रही हूँ।` },
  again: { en: "Sorry, could you say that again?", hi: "माफ़ कीजिए, क्या आप दोबारा बता सकते हैं?" },
  bye_done: { en: "Thanks for calling, have a good day. Goodbye!", hi: "कॉल करने के लिए धन्यवाद, आपका दिन शुभ हो। नमस्ते!" },
  bye_spam: { en: `${E.isnt} interested, thank you. Goodbye.`, hi: `${H.ko} इसमें रुचि नहीं है, धन्यवाद। नमस्ते।` },
  bye_wrong_number: { en: "No problem, I think you have the wrong number. Goodbye!",
                      hi: "कोई बात नहीं, शायद आपने गलत नंबर लगाया है। नमस्ते!" },
  bye_no_name: { en: "Sorry, I can't take a message without a name. Please call again with your name. Goodbye.",
                 hi: "माफ़ कीजिए, नाम के बिना मैं संदेश नहीं ले सकती। कृपया अपने नाम के साथ दोबारा कॉल करें। नमस्ते।" },
  bye_abuse: { en: "I'm ending this call now. Goodbye.", hi: "मैं यह कॉल अब समाप्त कर रही हूँ। नमस्ते।" },
  bye_silence: { en: "I can't hear anything, so I'll hang up now. Please call again. Goodbye!",
                 hi: "मुझे कुछ सुनाई नहीं दे रहा, मैं कॉल रख रही हूँ। कृपया दोबारा कॉल करें। नमस्ते!" },
  still_there: { en: "Hello? Are you still there?", hi: "हैलो? क्या आप लाइन पर हैं?" },
  back: { en: "Oh, I can hear you now. Go ahead.", hi: "जी, अब आपकी आवाज़ आ रही है। बताइए?" },
  };
}
let sayFor = -1;
let sayCache = makeSay();
/** Tina's lines for the current owner name */
const S = () => {
  if (sayFor !== ownerVersion()) { sayCache = makeSay(); sayFor = ownerVersion(); }
  return sayCache;
};

// Asking for secrets is spam whatever else is said (the 1.7B model once asked the caller for the OTP back)
const SECRETS = /\b(otp|pin|cvv|password|card number|account number|bank details|kyc|aadhaa?r)\b|ओटीपी|पिन|पासवर्ड|केवाईसी/i;
const YES = /\b(yes|yeah|yep|correct|right|sure|ok|okay|haan|han|ji|sahi|theek)\b|हाँ|हां|जी|सही|ठीक/i;
const NO = /\b(no|nope|wrong|nahi|nahin|galat)\b|नहीं|गलत/i;
/** Digits of a phone number in what was said: times ("5:30") don't count. */
// Digits that are not a phone number: times (11:00), dates ("23 अक्टूबर", "23/10"), years (2026), amounts
// (₹500, "300 का रिचार्ज"). The caller added "कल मीटिंग 11:00 बजे ... 23 अक्टूबर 2026" and Tina asked for "the rest
// of the number".
const NOT_PHONE = new RegExp([
  "\\b\\d{1,2}[:.]\\d{2}\\b",                                                     // 11:00, 5.30
  "\\b\\d{1,2}\\s*(जनवरी|फरवरी|मार्च|अप्रैल|मई|जून|जुलाई|अगस्त|सितंबर|अक्टूबर|नवंबर|नवम्बर|दिसंबर|january|february|march|april|may|june|july|august|september|october|november|december|jan|feb|mar|apr|jun|jul|aug|sep|oct|nov|dec)\\w*",
  "\\b\\d{1,2}[/-]\\d{1,2}([/-]\\d{2,4})?\\b",                                    // 23/10, 23-10-2026
  "(₹|rs\\.?|inr)\\s*\\d[\\d,]*|\\d[\\d,]*\\s*(रुपये|रुपए|rupees?|का रिचार्ज|बजे|baje|am|pm|तारीख)",  // ₹500, 3 बजे
].join("|"), "gi");
const MONTH = /जनवरी|फरवरी|मार्च|अप्रैल|मई|जून|जुलाई|अगस्त|सितंबर|अक्टूबर|नवंबर|नवम्बर|दिसंबर|january|february|march|april|june|july|august|september|october|november|december|साल|year/i;
// A year (2026) only with a month or "साल" in the sentence: "9820 1999 ..." can be part of a phone number
export const phoneDigits = (text: string) =>
  digitsOf(text.replace(NOT_PHONE, " ").replace(MONTH.test(text) ? /\b(19|20)\d{2}\b/g : /$^/g, " "));
// "Wrong number", or asking for someone by a name that isn't Amit ("is Sunita there?"): the 1.7B model called
// that a message for Amit and saved it.
const WRONG = /wrong number|galat number|गलत नंबर|रॉन्ग नंबर|रॉंग नंबर/i;
// Swear words aimed at Tina (strong ones only: "साला ट्रैफिक" about a jam is no abuse)
const ABUSE = /\b(fuck(ing|er)?|bitch|bastard|asshole|motherfucker|chutiya|madarchod|behenchod|bhosdi\w*|harami|kamina|kamine|gandu|randi)\b|चूतिया|चुतिया|मादरचोद|बहनचोद|भोसड़ी|भोसडी|हरामी|कमीना|कमीने|कमीनी|गांडू|रंडी|कुत्ती|(अबे|चुप कर|साले)\s+कमी\s*ने/i;   // ("कमीने" heard "कमी ने"; not "कोई कमी नहीं")
// "नाम नहीं बताऊँगा", "नाम जानकर क्या करोगे", "I'd rather not say"
const NAME_REFUSED = /(नाम|name)\s*(नहीं|नही|nahi|nahin)\s*(बता|बोल|दे|दूँगा|दूंगा)|नाम\s+(जान\s*कर|जान के|से)\s+क्या|नाम (बताना )?(ज़रूरी|जरूरी) (नहीं|है क्या)|won'?t (tell|give|say)|rather not|not (telling|giving)|prefer not|no name|doesn'?t matter who/i;
// Not a phone number: all one digit, or counting (0000000000, 1234567890)
const FAKE_NUMBER = /^(\d)\1{9}$|^(0123456789|1234567890)$/;
const MAX_NUMBER_ASKS = 4;
// Words that are never (part of) a name
const NOT_NAME_WORD = /^(कैसी|कैसे|कैसा|क्या|कौन|कब|कहाँ|कहां|क्यों|हो|है|हैं|था|थी|दोबारा|फिर|बताइए|बताओ|बोलिए|बोलो|करें|करो|कीजिए|दीजिए|उनको|उन्हें|उनका|मुझे|मेरा|मैं|मै|आप|आपका|तुम|वो|वे|यह|ये|जी|सर|मैडम|हेलो|हैलो|नमस्ते|रुकिए|सुनिए|अच्छा|ओके|हाँ|हां|नहीं|बस|और|से|को|का|की|के|ने|पर|में|एक|मिनट|नंबर|कॉल|कैल|फोन|बात|काम|सवाल|रोबोट|इंसान|मशीन|you|are|who|what|how|this|the|is|hello|sorry|please|okay|ok)$/i;
// Number words, also misheard ones ("अठार", "अड़ता", "बास"): the first 3 letters of a Hindi number word
const NUMBER_STARTS = new Set(HINDI_NUMBER_WORDS.filter((w) => w.length >= 3).map((w) => w.slice(0, 3)));
const numberish = (w: string) => w.length >= 3 && NUMBER_STARTS.has(w.slice(0, 3));
// "Is Sunita there?", "can I talk to Sunita": not "this IS Rahul Mehta" (a caller introducing themselves was
// taken for asking for someone else, and Tina hung up: "I think you have the wrong number")
// A clear sales offer, without the model ("आपके लिए एक लोन ऑफर है", "क्रेडिट कार्ड का ऑफर है सर")
const SALES_OFFER = /(लोन|क्रेडिट कार्ड|इंश्योरेंस|बीमा|पॉलिसी|स्कीम|loan|credit card|insurance)\S*\s+(का|की|के)?\s*(ऑफर|offer|स्कीम|scheme)|(ऑफर|offer) (है|हैं|दे रहे|लेना)|pre-?approved|प्री.?अप्रूव्ड/i;
// Someone else's number: "क्या ये सुरेश का नंबर है", "मुझे पिंटू से बात करनी है" (a name, not the owner's)
const OTHER_PERSON = /(?:ये|यह)\s+([\u0900-\u097F]+)\s+(?:जी\s+)?(?:का|की)\s+(?:नंबर|फोन|फ़ोन)|(?:मुझे|मैं)\s+([\u0900-\u097F]+)\s+(?:जी\s+)?से\s+बात\s+(?:करनी|करना|कराओ|करवा)/u;
const ASKS_FOR = /\b(?:[Ii]s\s+(?:my\s+(?:cousin|brother|sister|friend|uncle|aunt|mother|father)\s+)?([A-Z][a-z]+)\s+(?:there|available|home|around|in)\b|(?:talk to|speak to|speak with|talk with|looking for)\s+(?:my\s+(?:cousin|brother|sister|friend|uncle|aunt|mother|father)\s+)?([A-Z][a-z]+)\b)/;
const NOT_A_PERSON = new Set(["Tina", "This", "That", "It", "He", "She", "There", "Anyone", "Someone"]);
// A real "when is he free?" question (the model labelled ordinary messages "when_free")
const WHEN_FREE = /\b(when|free|available|back)\b|कब|फ्री|फ़्री|खाली|उपलब्ध|\bkab\b/i;
const ALREADY_TOLD = /(पहले|already|before).*(बता|told|said|gave)|(बता|told|said) (चुका|चुकी|दिया)|बता तो दिया/i;
const SAVED_Q = /\b(saved?|noted?|got it|did you (save|note|get))\b.*\?|(सेव|नोट|संदेश|मैसेज).*(किया|कर लिया|लिया|हुआ|बताया)|(किया|लिया).*(कि नहीं|या नहीं|की नहीं)/i;
const NO_NAME = new Set(["", "unknown", "caller", "the caller", "n/a", "none", "null", "unknown caller"]);

// The model writes as little as possible: on the phone each written token costs ~0.11 s (measured on the
// Nothing Phone (2a) Plus). A JSON form took 37-40 tokens (4-5 s), a smaller one 27-30 (3 s), most of it
// punctuation. One line "Rahul Mehta|project invoice|msg" is ~9 tokens. A grammar (llama.cpp GBNF) forces the
// shape on the phone. Numbers and "this number" are read by code anyway.
export const SCHEMA = {
  type: "line",
  gbnf: `root ::= field "|" field "|" intent
field ::= [^|\\n]{0,48}
intent ::= "msg" | "status" | "ask_owner" | "identity" | "privacy" | "repeat" | "hold" | "upset" | "chat" | "general" | "later" | "wrong" | "sell" | "bye" | "other"`,
};
/** The model's instructions, for the owner set in the app (owner.ts) */
export function extractPrompt(): string {
  const o = owner.en, who = o || "the person they called";
  return `Read what a caller said to ${o ? `${o}'s` : "a"} phone assistant. Only what the CALLER said.
name: the caller's OWN name ("this is Rahul", "मैं प्रिया बोल रही हूँ"), else -.${o ? ` Never ${o} alone.` : ""}
reason: what the call is about, 2-4 words, no "about" (like "project invoice", "स्कूल एडमिशन"), in the LANGUAGE below, else -.
intent, what the caller is doing:
msg: gives a message, their name, a reason, or wants a call back
status: asks what ${who} is doing, where, when free, if they can talk to ${who}
ask_owner: a question only ${who} can answer
identity: asks who the assistant is, if it is a robot
privacy: asks for ${who}'s number, address, family or meeting details
repeat: didn't hear, asks to say it again
hold: asks to wait a moment
upset: complains, wants a human
chat: small talk (how are you)
general: general knowledge, jokes, unrelated
later: will call back later, never mind
wrong: wants someone who is not ${who}
sell: selling, offers, loans, asks for OTP/PIN
bye: ends the call | other
Answer with ONE line, nothing else: name|reason|intent`;
}

/** The first 20 words: name and reason come early, and a long Hindi sentence was 492 tokens (24 s on the phone).
 *  The whole sentence still goes into the summary. */
const short = (text: string) => text.split(/\s+/).slice(0, 20).join(" ");

/** The owner's own name (English or Hindi spelling): never a caller's name or a reason */
const isOwnerName = (w: string) => Boolean(owner.en) &&
  [owner.en.toLowerCase(), owner.hi, `${owner.hi}्`].includes(w.trim().toLowerCase());

/** The caller's name when they introduced themselves, by code ("this is Amit Verma": the model wrote "-",
 *  avoiding the owner's name). Amit alone isn't a caller's name. */
export function saidName(text: string): string {
  const m = text.match(/\b(?:this is|my name is|i am|i'm|it's|it is)\s+([A-Z][a-z]+(?:\s+[A-Z][a-z]+)?)/) ??
            // lowercase too ("this is priya": IndicConformer and Google don't capitalise), when it's all they said
            text.match(/^[\s\p{P}]*(?:hi|hello)?[\s\p{P}]*(?:this is|my name is|i am|i'm)\s+([a-z]+(?:\s+[a-z]+)?)[\s\p{P}]*$/iu) ??
            text.match(/मेरा नाम है\s+([\u0900-\u097F]+(?:\s+[\u0900-\u097F]+)?)[\s\p{P}]*$/u) ??
            // "मैं राहुल शर्मा", "जी मैं विकास": nothing else said
            text.match(/^[\s\p{P}]*(?:जी|हाँ|हां|हेलो|नमस्ते)?[\s\p{P}]*(?:मैं|मै)\s+([\u0900-\u097F]+(?:\s+[\u0900-\u097F]+)?)[\s\p{P}]*$/u) ??
            text.match(/(?:मैं|मै|मेरा नाम)\s+([\u0900-\u097F]+(?:\s+[\u0900-\u097F]+)?)\s+(?:बोल|है|हूँ|हूं)/);
  // "उसको बोलना प्रिया का कॉल था", "प्रिया बोल रही हूँ", "प्रिया शर्मा का फ़ोन है": a name before "का कॉल" / "बोल रही"
  // (the two words before it, minus the ones that aren't a name: "बोलना प्रिया" -> "प्रिया")
  const by = m ? null : text.match(/((?:[\u0900-\u097F]+\s+)?[\u0900-\u097F]+)\s+(?:(?:का|की)\s+(?:कॉल|कैल|फ़ोन|फोन)\s+(?:था|थी|है|आया)|बोल\s+(?:रहा|रही))/);
  // ("बैंक से बोल रहा हूँ": calling FROM somewhere, not a name)
  const named = by && !/(^|\s)से$/.test(by[1]) ? by[1].split(/\s+/).filter((w) => !NOT_A_NAME.test(w) && !isOwnerName(w)).join(" ") : "";
  const name = m?.[1] ?? named;
  return isOwnerName(name) || /^(calling|here|from)$/i.test(name) ? "" : name;
}
const NOT_A_NAME = /^(उसको|उनको|उन्हें|उसे|इसको|बोलना|बोलिए|बोलो|कहना|कहिए|बताना|बताइए|बता|देना|मेरा|मेरी|आपका|आपकी|किसका|किसकी|जी|हाँ|हां|अच्छा|वो|वह|यह|ये|तो|और|मैं|अभी|कल|आज|से|को|है|था)$/;

// Words of someone talking TO Tina at the language menu (not people talking near the phone)
const TO_TINA = /\b(hello|hi|hey|yes|yeah|yep|no|ok|okay|this is|i am|i'm|my name|calling|please|tina)\b|हेलो|हैलो|हलो|नमस्ते|नमस्कार|हाँ|हां|जी|मैं|मेरा नाम|बोल रहा|बोल रही|टीना|कॉल|बात करनी|यस|येस|इंग्लिश|हिंदी|हिन्दी/i;

// Not the start of a reason: who it's for and filler ("अमित जी से एक प्रॉपर्टी के बारे में" -> "प्रॉपर्टी")
const REASON_STOP = new Set(["जी", "से", "को", "मुझे", "उनसे", "आपसे", "उन्हें", "एक", "कुछ", "मैं", "हम",
  "बात", "करनी", "करना", "है", "था", "तो", "वो", "वह", "ये", "यह"]);

// Worked examples (a small model copied the bare format "name|reason|intent" without them). They come right
// after the instructions, the same in every call, so the phone's llama.cpp keeps them cached: no cost per turn.
const EXAMPLES: ChatMessage[] = [
  { role: "user", content: "Tina just said: मैं आपकी क्या मदद कर सकती हूँ?\nThe caller now says: वो साहब अभी किधर हैं मिलेंगे कब" },
  { role: "assistant", content: "-|-|status" },
  { role: "user", content: "Tina just said: क्या मैं आपका नाम जान सकती हूँ?\nThe caller now says: पहले ये बताओ तुम कोई मशीन हो" },
  { role: "assistant", content: "-|-|identity" },
  { role: "user", content: "Tina just said: मैं आपकी क्या मदद कर सकती हूँ?\nThe caller now says: उनका व्हाट्सएप नंबर भेज दो" },
  { role: "assistant", content: "-|-|privacy" },
  { role: "user", content: "Tina just said: किस बारे में बात करनी है?\nThe caller now says: आवाज कट रही है फिर से" },
  { role: "assistant", content: "-|-|repeat" },
  { role: "user", content: "Tina just said: नोट कर लिया। और कुछ?\nThe caller now says: मेरा चेक क्लियर हुआ या नहीं उन्होंने देखा" },
  { role: "assistant", content: "-|चेक|ask_owner" },
  { role: "user", content: "The caller now says: Hello, I'm Kavita from the dental clinic, please ask him to confirm tomorrow's appointment." },
  { role: "assistant", content: "Kavita|dental appointment|msg" },
  { role: "user", content: "The caller now says: मैं दिनेश बोल रहा हूँ, उनसे कहना गाड़ी की सर्विस के बारे में बात करनी है।" },
  { role: "assistant", content: "दिनेश|गाड़ी की सर्विस|msg" },
  { role: "user", content: "The caller now says: Hello? Is Sunita there?" },
  { role: "assistant", content: "-|-|wrong" },
];

// The summary for Amit: one sentence from everything the caller told Tina, with their details (dates, times,
// places, amounts). Plain text, no grammar. Written in the background while Tina asks for the number.
export const TEXT = { type: "text" };
function summaryMessages(name: string, details: string[], lang: Lang): ChatMessage[] {
  // Its own prompt (sharing the form's prompt made the model write the form: "Amit|call back...|msg"). It wipes
  // llama.cpp's cached form prompt, so the phone loads that back from its saved file afterwards (model.ts).
  const hi = lang === "hi";
  return [
    { role: "system", content: `Write ONE short sentence for ${en().obj}: what the caller wants ${en().him} to know or do. Use ONLY facts from ` +
      `the caller's lines: never add a date, time, amount or detail they did not say. Write about the caller in the third ` +
      `person (never "I" or "मैं"). No phone numbers. Language: ${hi ? "Hindi in Devanagari (English words may stay in English)" : "English"}. ` +
      `Answer with the sentence only.` },
    // A worked example: the model copied the caller's own words, or invented dates, without one
    { role: "user", content: hi ? "Caller: राजेश\nWhat the caller said:\n- मैं राजेश बोल रहा हूँ, उनसे कहिए कि गाड़ी की सर्विस कल सुबह होगी।"
                                : "Caller: Kavita\nWhat the caller said:\n- Hi, I'm Kavita from the dental clinic, please ask him to confirm tomorrow's appointment." },
    { role: "assistant", content: hi ? "राजेश ने बताया कि गाड़ी की सर्विस कल सुबह होगी।"
                                     : "Kavita from the dental clinic wants him to confirm tomorrow's appointment." },
    { role: "user", content: `Caller: ${name || (hi ? "कॉलर (नाम नहीं बताया)" : "the caller (no name given)")}\n` +
                             `What the caller said:\n${details.map((d) => `- ${d}`).join("\n")}` },
  ];
}

const MONTHS_DAYS = /\b(january|february|march|april|may|june|july|august|september|october|november|december|monday|tuesday|wednesday|thursday|friday|saturday|sunday|today|tomorrow|tonight|morning|evening|afternoon)\b|जनवरी|फरवरी|मार्च|अप्रैल|मई|जून|जुलाई|अगस्त|सितंबर|अक्टूबर|नवंबर|नवम्बर|दिसंबर|सोमवार|मंगलवार|बुधवार|गुरुवार|शुक्रवार|शनिवार|रविवार|कल|आज|सुबह|शाम|रात/gi;
const FIRST_PERSON = /\b(I|I'm|me|my)\b|मैं|मुझे|मेरा|मेरी|मेरे|हूँ|हूं/;

// Words from the worked examples: a summary with one the caller never said borrowed it ("राजेश ने बताया...")
const EXAMPLE_WORDS = ["राजेश", "दिनेश", "गाड़ी", "सर्विस", "kavita", "dental", "clinic", "appointment", "sunita"];

/** "चाहता हूं" -> "चाहते हैं": the model sometimes keeps the caller's first person; repaired, not thrown away. */
export function thirdPerson(summary: string): string {
  return summary
    // A greeting is not part of the message: "ने बताया कि हेलो अमित जी से…" (a code-read first sentence)
    .replace(/(बताया\s+(कि|की)\s+|said that\s+|^)(हेलो|हैलो|हलो|नमस्ते|hello|hi)[,\s]+(टीना जी[,\s]+)?/giu, "$1")
    // Words to Tina, not part of the message: "तो आप मुझे इनफॉर्म कर दीजिए कि ...", "please inform me that ..."
    .replace(/[,\s]*(तो|और)?\s*आप\s+(मुझे|हमें)\s+(इनफॉर्म|इन्फॉर्म|इनफार्म|बता|सूचित)\s*(कर)?\s*(दीजिए|दिजिए|दें|देना|दीजिये)\s*(कि|की)?\s*/g, ", ")
    .replace(/\b(please\s+)?(inform|tell|let)\s+me\s+(know\s+)?(that\s+)?/gi, "")
    // The caller's own words in the third person
    .replace(/(चाहता|चाहती|रहा|रही|करता|करती) (हूं|हूँ)/g, (_, verb) => `${verb.replace(/(ता|ती)$/, "ते").replace(/(हा|ही)$/, "हे")} हैं`)
    .replace(/मुझे/g, "उन्हें").replace(/मेरा/g, "उनका").replace(/मेरी/g, "उनकी").replace(/मेरे/g, "उनके")
    .replace(/(^|\s)मैं(\s)/g, "$1वे$2").replace(/(^|\s)(हूं|हूँ)([\s।.!?]|$)/g, "$1हैं$3")
    .replace(/,\s*,/g, ",").replace(/\s+,/g, ",").replace(/\s{2,}/g, " ").trim();
}

/** Fact-check by code: the 1.7B model invented "November 5th, 3:00 PM, $12,500" for a caller who said none of it.
 *  Every number and date word in the summary must be in what the caller said; no first person. */
export function grounded(summary: string, said: string): boolean {
  if (!summary || FIRST_PERSON.test(summary) || /[<>{}|]/.test(summary)) return false;   // "|": the form, not a sentence
  const lowerSaid = said.toLowerCase();
  if (EXAMPLE_WORDS.some((w) => summary.toLowerCase().includes(w) && !lowerSaid.includes(w))) return false;
  const digitsSaid = said.replace(/[०-९]/g, (d) => String("०१२३४५६७८९".indexOf(d)));
  for (const n of summary.replace(/[०-९]/g, (d) => String("०१२३४५६७८९".indexOf(d))).match(/\d+/g) ?? [])
    if (!digitsSaid.includes(n)) return false;
  for (const w of summary.match(MONTHS_DAYS) ?? []) if (!lowerSaid.includes(w.toLowerCase())) return false;
  return !/[$₹€£]/.test(summary) || /[$₹€£]|rupee|रुपये|dollar/i.test(said);
}

/** "Rahul Mehta|project invoice|msg" -> { name, reason, intent } ("-" = unknown). JSON still understood. */
export function parseAnswer(out: string): any {
  const text = out.trim();
  if (text.startsWith("{")) { try { return JSON.parse(text); } catch { return {}; } }
  const line = text.split("\n").find((l) => l.includes("|")) ?? "";
  if (!line) return {};                                 // no answer (cut short): nothing, not "other"
  const [name = "", reason = "", intent = "other"] = line.split("|").map((x) => x.trim());
  const clean = (x: string) => (/^(-|—|none|unknown|n\/a)?$/i.test(x) ? "" : x);
  return { name: clean(name), reason: clean(reason), intent: intent.toLowerCase() };
}

export class TinaBrain {
  lang: Lang | null = null;
  message: SavedMessage | null = null;
  private turns: string[] = [];             // what the caller said
  private name: string;
  private reason = "";
  private callback = "";
  private pending = "";                     // a number read back, waiting for the caller's yes
  private offeredThisNumber = false;
  private collecting = false;
  private details: string[] = [];           // what the caller said about their message (for the summary)
  private summary: Promise<string> | null = null;
  private summaryText = "";               // Tina asked for a number: digits are collected across sentences
  private numberSoFar = "";
  private lastNumber = "";
  private shortTries = 0;                   // whole numbers that came short (asked again, slower the 2nd time)                  // the last full number heard (read back again on "I already told you")        // "should he call you back on this number?" was asked
  private asked: "none" | "name" | "reason" = "none";   // the question Tina just asked (code can take the answer)
  private guess: { key: string; answer: Promise<any> } | null = null;   // thinking started on partial words
  /** The "fast" switch (offlineCall.ts): clearly built messages are read by code, without the model (byCode) */
  codeFirst = true;
  private urgent = false;
  private statusSaid = false;
  private menuRetried = false;
  private reasonAsked = false;
  // Asked again and again: production agents re-ask (simpler the 2nd time), then go on with what they have.
  // Never hang up on an off answer (it was often misheard, or a question back); only on abuse, spam, silence.
  private nameAsks = 0;
  private numberAsks = 0;
  private numberSkipped = false;            // no usable number came: the message is saved without one
  private offTopics = 0;
  private warned = false;                   // abusive words: warned once, the 2nd time the call ends
  readonly caller: Caller;

  constructor(private llm: LlmFn, callerId: string, private status: Status, private until: string,
              private onSave: (m: SavedMessage) => void) {
    this.caller = CALLERS.find((c) => last10(c.number) === last10(callerId)) ?? { label: "Caller", number: callerId };
    this.name = this.caller.name ?? "";
  }

  private get myNumber() { return last10(this.caller.number); }
  private get last4() { return this.myNumber.slice(-4).split("").join(" "); }
  private t(two: Two) { return two[this.lang ?? "en"]; }

  greeting(): Reply {
    if (this.caller.blocked) return { say: [], end: "rejected", notes: ["⛔ Blocked number: rejected before ringing"] };
    // Said in full (the AI + recording disclosure), but what the caller says over it is kept and answered after
    return { say: [{ text: S().disclosure(this.caller.name), lang: "en" }, { text: S().menuEn, lang: "en" },
                   { text: S().menuHi, lang: "hi" }], notes: [], interruptible: false, menuAt: 2 };
  }
  /** Nobody answered the menu (maybe they said "Yes" over it, while Tina wasn't listening): just the menu again */
  menuAgain(): Reply {
    return { say: [{ text: S().menuEn, lang: "en" }, { text: S().menuHi, lang: "hi" }], notes: [], interruptible: false, menuAt: 1 };
  }
  /** The language isn't chosen yet */
  get atMenu(): boolean { return !this.lang; }
  stillThere(): Reply { return this.reply([this.t(S().still_there)], []); }
  silenceBye(): Reply { return { ...this.reply([this.t(S().bye_silence)], []), end: "silence" }; }
  /** The caller spoke up during the "I can't hear anything" goodbye: the call goes on. */
  backOnLine(): Reply { return this.reply([this.t(S().back)], ["The caller spoke up: the call goes on"]); }

  /** The caller finished a sentence (from the speech recognition). */
  /** Tests (brainTest.ts): the call as it is at this moment, without playing the turns before it */
  testMoment(moment: string) {
    this.lang = "hi";
    this.statusSaid = true;
    this.turns = ["हाँ"];
    this.lastLine = { start: this.t(S().help), asked_name: this.t(S().askName), asked_reason: this.t(S().askReason("राहुल")),
                      asked_number: this.t(S().askCallback), read_back: this.t(S().readBack("9918483162")) }[moment] ?? this.t(S().noted);
    if (moment === "start") return;
    this.reason = "मीटिंग";
    this.details = ["मीटिंग के बारे में बात करनी थी"];
    this.turns.push(this.details[0]);
    if (moment === "asked_name") { this.asked = "name"; this.nameAsks = 1; return; }
    this.name = "राहुल";
    if (moment === "asked_reason") { this.reason = ""; this.details = []; this.asked = "reason"; this.reasonAsked = true; return; }
    this.offeredThisNumber = true;
    this.numberAsks = 1;
    if (moment === "asked_number") { this.collecting = true; return; }
    if (moment === "read_back") { this.pending = "9918483162"; this.lastNumber = this.pending; return; }
    this.callback = this.myNumber;                      // after_message: the message is saved, "और कुछ?"
    this.save();
  }

  /** What Tina knows now, to go back to: the caller went on while she was thinking (or right as she began to
   *  answer), and the two parts are heard again as one sentence (offlineCall.ts). Returns the undo. */
  snapshot(): () => void {
    const saved = { ...this, turns: [...this.turns], details: [...this.details] };
    return () => {
      const id = this.message?.id ?? this.messageId;
      Object.assign(this, saved);
      this.messageId = id;                      // saved meanwhile: the next save is the same inbox entry, not a 2nd
    };
  }

  /** The caller's words -> Tina's reply. The same reply a 3rd time in a row (the caller keeps saying the same
   *  thing, or Tina can't make sense of it): what she has is saved and the call ends politely, no endless loop
   *  ("नोट कर लिया। और कुछ?" was said 30 times). The number has its own limit (asked 4 times). */
  async hear(text: string): Promise<Reply> {
    const r = await this.hear1(text);
    const key = r.say.map((l) => l.text).join(" ");
    if (key && !/^जी, मैंने कहा|^I said/.test(key)) this.lastLine = key;
    this.sameReplies = key && key === this.lastReply && !this.collecting ? this.sameReplies + 1 : 0;
    this.lastReply = key;
    if (this.sameReplies < 2 || r.end) return r;
    if (!this.message && (this.name || this.reason)) { this.callback ||= this.myNumber; this.save(); }
    return this.end("done", [...r.notes, "The same reply 3 times in a row: the call ends"]);
  }
  private sameReplies = 0;
  /** What Tina said last ("say it again"); offlineCall.ts also sets it for her own lines (greeting, questions) */
  lastLine = "";
  private lastReply = "";

  private async hear1(text: string): Promise<Reply> {
    // IndicConformer splits some English words: "एक्सीडेंट" came as "एक सिडेंट", and "एक" then became the digit 1
    // (the reason was saved as "सिडेंट हो गया है", and the emergency wasn't seen). Joined first.
    text = text.replace(/(?<![\u0900-\u097F])(एक|ऐक)\s+(सि|सी)डें?ट/g, "एक्सीडेंट");
    text = numbersToDigits(text.trim());     // "nine eight one…", "नौ आठ एक…", "९८१…" -> 981…
    const notes: string[] = [];
    if (!text) return this.reply([], notes);
    this.turns.push(text);
    const said: string[] = [];

    // 1. Language: the first answer fixes it; "Hindi please" later switches it
    if (!this.lang) {
      const [lang, onlyChoice] = chooseLanguage(text, true);
      // Room talk isn't an answer: "तो है", "पर तुमने किसी को देख लिया…" (people talking near the phone) chose a
      // language. A reply to Tina is a menu answer, a hello, the owner's name, or the caller introducing themselves.
      const addressed = onlyChoice || TO_TINA.test(text) ||
        (Boolean(owner.en) && (text.toLowerCase().includes(owner.en.toLowerCase()) || text.includes(owner.hi)));
      if (!addressed && !this.menuRetried) {
        this.menuRetried = true;
        this.turns.pop();
        notes.push("Not an answer to the menu (talk nearby?): asked again");
        return { say: [{ text: S().menuEn, lang: "en" }, { text: S().menuHi, lang: "hi" }], notes, interruptible: false, menuAt: 1 };
      }
      this.lang = lang;
      notes.push(`Language: ${LANGUAGE_NAME[lang]}`);
      said.push(this.t(S().status(this.status, this.until)));
      this.statusSaid = true;
      if (onlyChoice) return this.reply([...said, this.t(S().help)], notes);
    } else {
      const other = askedToSwitch(text, this.lang);
      if (other) {
        this.lang = other;
        notes.push(`Language: ${LANGUAGE_NAME[other]} (the caller asked)`);
        return this.reply([this.t(S().switched), await this.next()], notes);
      }
    }

    // 2. Secrets asked = spam, at once
    if (SECRETS.test(text)) return this.end("spam", notes);
    // 2b. Abuse: a polite warning once, then the call ends
    if (ABUSE.test(text)) {
      this.turns.pop();
      if (this.warned) return this.end("abuse", notes);
      this.warned = true;
      notes.push("Abusive words: warned once");
      return this.reply([...said, this.t(S().polite)], notes);
    }

    // 3. An emergency is marked, whatever comes next
    if (EMERGENCY.test(text) && !this.urgent) {
      this.urgent = true;
      if (this.message) this.save();
      notes.push(`🚨 Urgent: ${owner.en || "you"} would be alerted now`);
      said.push(this.t(S().urgent));
    }

    // "I already told you the number": read back the last number heard instead of asking again
    if (ALREADY_TOLD.test(text) && this.lastNumber && !this.callback) {
      this.pending = this.lastNumber;
      this.collecting = false;
      return this.reply([...said, this.t(S().readBack(this.pending))], notes);
    }

    // "Did you save my message?" (a caller asked and got "which number?"): answer it, then go on
    // A real question only: "आपने यह नंबर गलत नोट कर लिया" (a complaint, with the number in it) was answered
    // "जी, नोट कर लिया" and the digits were dropped
    if (SAVED_Q.test(text) && !/\d|गलत|wrong/i.test(text) && (this.name || this.reason || this.details.length)) {
      return this.reply([...said, this.t(S().saved), await this.next(notes)], notes);
    }

    // 4. A phone number, said in one go or in pieces ("98123" ... "45000"): collected until 10 digits, read back
    const piece = phoneDigits(text);
    // ... also a number the caller starts on their own ("मेरा फोन नंबर है 99862"): those digits were dropped
    const startsNumber = piece.length >= 5 && /नंबर|नम्बर|number|फोन|phone|मोबाइल|mobile/i.test(text);
    if (piece.length >= 3 && (this.collecting || this.pending || piece.length >= 10 || this.offeredThisNumber || startsNumber)) {
      // New digits after a read-back are a NEW number ("ये गलत है, मेरा नंबर है 99 18..."): start over. The old one
      // stayed waiting, and a later "हां" confirmed the wrong number on the phone.
      if (this.pending || NO.test(text)) { this.pending = ""; this.numberSoFar = ""; }
      // "This is Priya, call me on 98123 45000 about the admission": the name and reason come too
      if (!this.collecting && !this.pending && text.split(/\s+/).length >= 5 && (!this.name || !this.reason)) {
        this.absorb(this.quickFill(text) ?? await this.extract(text), text.replace(/[0-9]{3,}[\s0-9]*/g, "").trim());
      }
      // 6+ digits is a whole attempt, not a piece: it replaces leftovers (they were appended: "62" + "99183162")
      this.numberSoFar = piece.length >= 6 ? piece : this.numberSoFar + piece;
      if (this.numberSoFar.length >= 10 && FAKE_NUMBER.test(last10(this.numberSoFar))) {
        this.numberSoFar = "";
        notes.push(`Not a real number (${last10(piece)}): asked again`);
        return this.reply([...said, this.numberAsk() ?? this.t(S().numberLooksWrong)], notes);
      }
      if (this.numberSoFar.length >= 10) {
        this.pending = last10(this.numberSoFar);
        this.lastNumber = this.pending;
        this.numberSoFar = "";
        this.collecting = false;
        this.shortTries = 0;
        return this.reply([...said, this.t(S().readBack(this.pending))], notes);
      }
      this.collecting = true;
      if (piece.length >= 6) {
        // A whole number that came short: Google's recognizer dropped digits of fast Hindi pairs ("99 18 48 31 62"
        // became "991831 62"). "The rest?" would stitch pieces wrongly: say what came, ask for all of it again.
        const heardSoFar = this.numberSoFar;
        this.numberSoFar = "";
        return this.reply([...said, this.numberAsk() ?? this.t(S().cameShort(heardSoFar, ++this.shortTries))], notes);
      }
      return this.reply([...said, this.t(S().morePlease)], notes);
    }
    // A number read back, or "this number?" offered: yes / no. "No" first: "नहीं, इस नंबर पर नहीं" mentions
    // "this number" and means the opposite (it saved the caller ID instead of the caller's own number)
    if (this.pending) {
      if (NO.test(text)) { this.pending = ""; return this.askNumber(said, notes); }
      if (YES.test(text)) { this.callback = this.pending; this.pending = ""; return this.reply([...said, await this.next(notes)], notes); }
    }
    // "Which number?" answered "इसी नंबर पर" / "this number": the caller ID ("नहीं, इस नंबर पर नहीं": not)
    if (this.offeredThisNumber && !this.callback && THIS_NUMBER.test(text) && !NO.test(text) && phoneDigits(text).length < 3) {
      if (!this.myNumber) return this.reply([...said, this.t(S().noCallerId)], notes);
      this.callback = this.myNumber;
      this.collecting = false;
      this.numberSoFar = "";
      return this.reply([...said, await this.next(notes)], notes);
    }

    // 5. Wrong number: said so, or asking for someone else by name (and not for Amit)
    const m = text.match(ASKS_FOR);
    const asks = m?.[1] ?? m?.[2];
    const other = text.match(OTHER_PERSON);
    const otherName = other?.[1] ?? other?.[2];
    const someoneElse = otherName && !isOwnerName(otherName) && !NOT_NAME_WORD.test(otherName) && !/^(आप|उन|उनसे|किसी)$/.test(otherName);
    if (!this.message && !askedForOwner(this.turns.join(" ")) &&
        (WRONG.test(text) || someoneElse || (asks && owner.en && !NOT_A_PERSON.has(asks) && !isOwnerName(asks)))) return this.end("wrong_number", notes);

    // 6. Goodbye (code): with the message saved, or enough to save it now
    // Waiting for a number ("किस नंबर पर कॉल करें?"), "नहीं, दूसरे नंबर पर" is no goodbye: only a real farewell is
    const closing = FAREWELL.test(text) || BAS_BYE.test(text) || (CLOSING.test(text) && (this.message || this.turns.length >= 3) && !this.collecting);
    if (closing && !text.includes("?") && phoneDigits(text).length < 3) {
      if (!this.message && this.reason) {
        this.callback ||= this.myNumber;
        this.save();
        notes.push(`📝 Message saved for ${owner.en || "you"}`);
      }
      if (this.message || this.turns.length >= 2) return this.end("done", notes);
    }

    // 6-. Situations answered by code, instantly: who are you, how are you, the owner's private details, say that
    // again, hold on, upset, leaving, only "हम्म / ओके". Before the question rules ("आप कौन बोल रही हैं" is a question,
    // but not one for the owner).
    const situation = await this.situation(text, said, notes);
    if (situation) return situation;

    // 6a. "हाँ, मैं लाइन पर हूँ" (to "are you still there?"): go on
    if (ON_THE_LINE.test(text) && text.split(/\s+/).length <= 6 && !phoneDigits(text)) {
      this.turns.pop();
      return this.reply([...said, this.t(S().goOn), this.message ? this.t(S().moreForOwner) : await this.next(notes)], notes);
    }

    // 6a'. About the owner right now ("अमित जी क्या कर रहे हैं", "वो कहाँ हैं", "कब फ्री होंगे"): his status, nothing
    // more. Not while a number is being read back (that answer is a yes / no).
    if (ownerNowQuestion(text) && !this.pending) {
      this.turns.pop();                                 // a question, not the message
      if (!this.name) { const n = saidName(text); if (n) this.name = n; }
      notes.push("A question about the owner: his status, nothing more");
      this.statusSaid = true;
      return this.reply([...said, this.t(S().ownerNow(this.status, this.until)),
                         this.message ? this.t(S().moreForOwner) : await this.next(notes)], notes);
    }

    // 6b. A general question ("India का capital क्या है"): Tina says what she does, nothing is noted. The 3rd one:
    // what she has is saved and the call ends politely (no endless quiz)
    if (generalQuestion(text) && !this.collecting && !this.pending) {
      this.turns.pop();                                 // not part of the message or the summary
      if (++this.offTopics >= 3) {
        if (!this.message && (this.name || this.reason)) { this.callback ||= this.myNumber; this.save(); }
        notes.push("Off-topic 3 times: the call ends");
        return { ...this.reply([...said, this.t(S().offTopic), this.t(S().bye_done)], notes), end: "done" };
      }
      return this.reply([...said, this.t(S().offTopic), this.message ? this.t(S().moreForOwner) : await this.next(notes)], notes);
    }

    // 6b'. A question only the owner can answer: Tina says so, and it goes into the message (with no reason yet,
    // the reason is "a question"; the words are in the summary)
    if (QUESTION.test(text) && !GIVES_MESSAGE.test(text) && !this.collecting && !this.pending && !(this.asked === "name" && !this.name)) {
      if (!this.name) { const n = saidName(text); if (n) this.name = n; }
      this.details.push(text);
      if (!this.reason) this.reason = this.t(S().aQuestion);
      notes.push("A question for the owner: passed on with the message");
      if (this.message) { this.save(); return this.reply([...said, this.t(S().cantAnswer), this.t(S().moreForOwner)], notes); }
      return this.noName(said, notes) ?? this.reply([...said, this.t(S().cantAnswer), await this.next(notes)], notes);
    }

    // 6c. "नाम नहीं बताऊँगा" / "I'd rather not say": asked once more (why it's needed), then the call ends
    if (!this.name && NAME_REFUSED.test(text)) {
      notes.push("The caller didn't want to give a name");
      return this.noName(said, notes) ?? this.reply([...said, await this.next(notes)], notes);
    }

    // 7. What they said: code takes a plain answer to "your name?" / "what is it about?", else the model reads it
    //    (started early on the partial words when they matched: see think())
    const f: any = this.quickFill(text) ?? (this.codeFirst ? this.byCode(text) : null) ?? await this.extract(text);
    // The model's situation, for what the rules didn't know (no name or reason taken from those sentences). A name
    // the caller clearly said wins: the model called "मैं राहुल शर्मा" a question for the owner.
    if (saidName(text)) f.intent = "msg";
    if (["identity", "chat", "privacy", "repeat", "hold", "upset", "later"].includes(f.intent) && !f.name) {
      const s = await this.situation(text, said, notes, f.intent);
      if (s) return s;
    }
    if ((f.intent === "status" || f.intent === "free") && !f.name && !f.reason && !this.pending) {
      this.turns.pop();
      notes.push("The model: a question about the owner");
      return this.reply([...said, this.t(S().ownerNow(this.status, this.until)), this.message ? this.t(S().moreForOwner) : await this.next(notes, false)], notes);
    }
    if (f.intent === "general" && !f.name && !f.reason) {
      this.turns.pop();
      return this.reply([...said, this.t(S().offTopic), this.message ? this.t(S().moreForOwner) : await this.next(notes, false)], notes);
    }
    if (f.intent === "ask_owner" && !this.collecting) {
      this.details.push(text);
      if (!this.reason) this.reason = f.reason || this.t(S().aQuestion);
      if (this.message) { this.save(); return this.reply([...said, this.t(S().cantAnswer), this.t(S().moreForOwner)], notes); }
      return this.noName(said, notes) ?? this.reply([...said, this.t(S().cantAnswer), await this.next(notes)], notes);
    }
    this.asked = "none";
    const all = this.turns.join(" ");
    if (f.intent === "sell" && SPAM_SIGNS.test(all)) return this.end("spam", notes);
    if (SALES_OFFER.test(text)) return this.end("spam", notes);
    // The model's "wrong" alone isn't enough: "मेरा नाम है।" (half a sentence) was taken as a wrong number and
    // the call ended. Only what the caller said decides (step 5: "wrong number", or asking for someone else).

    const { name, reason } = this.absorb(f, text);

    // The number: the caller ID, or 10 digits the caller really said (read back first)
    if (THIS_NUMBER.test(text) && !NO.test(text)) this.callback = this.myNumber;

    if (f.intent === "free" && WHEN_FREE.test(text) && !said.length && !this.statusSaid) {
      said.push(this.t(S().status(this.status, this.until)));
      this.statusSaid = true;
    }
    if (this.message && (name || reason)) { this.save(); return this.reply([...said, this.t(S().noted)], notes); }
    return this.noName(said, notes) ?? this.reply([...said, await this.next(notes)], notes);
  }

  /** The caller's sentence is one of the situations Tina answers by code (or the model said so: intent); null if
   *  not. Their words are no part of the message. */
  private async situation(text: string, said: string[], notes: string[], intent = ""): Promise<Reply | null> {
    // (asking the name here doesn't use up one of the caller's 2 tries: they asked something first)
    const then = async () => (this.message ? this.t(S().moreForOwner) : await this.next(notes, false));
    const short = text.split(/\s+/).length <= 8;
    const done = (line: string, more: string | null, note: string) => {
      this.turns.pop();
      notes.push(note);
      return this.reply([...said, line, more ?? ""], notes);
    };
    if (intent === "identity" || (short && WHO_ARE_YOU.test(text)))
      return done(this.t(S().identity), await then(), "Asked who Tina is");
    if (intent === "chat" || (short && HOW_ARE_YOU.test(text)))
      return done(this.t(S().fine), await then(), "Small talk");
    if (intent === "privacy" || asksPrivate(text))
      return done(this.t(S().privacy), await then(), "Asked for the owner's private details: not given");
    if ((intent === "repeat" || (short && SAY_AGAIN.test(text))) && !this.pending)
      return done(this.lastLine ? this.t(S().repeat(this.lastLine)) : this.t(S().goOnHelp), null, "Asked to say it again");
    if (intent === "hold" || (short && HOLD_ON.test(text)))
      return { ...done(this.t(S().hold), null, "Asked to hold on"), waitSeconds: 45 };
    if (intent === "upset" || UPSET.test(text))
      return done(this.t(S().upset), await then(), "The caller is unhappy: apologised");
    if ((intent === "later" || LEAVING.test(text)) && !GIVES_MESSAGE.test(text)) {
      this.turns.pop();
      if (!this.message && this.name && this.reason) { this.callback ||= this.myNumber; this.save(); }
      return { ...this.reply([...said, this.t(S().leaving)], [...notes, "The caller will call back later"]), end: "done" };
    }
    if ((intent === "filler" || FILLER.test(text)) && !this.pending && !this.collecting) {
      this.turns.pop();
      return this.reply([...said, this.message ? this.t(S().goOn) + " " + this.t(S().moreForOwner) : this.t(S().goOnHelp)], notes);
    }
    return null;
  }

  /** Asked for the name twice and none came: the call ends politely, nothing saved. Not an urgent call (that
   *  message is taken without a name), and not once a message is saved. */
  private noName(said: string[], notes: string[]): Reply | null {
    if (this.name || this.nameAsks < 2 || this.urgent || this.message) return null;
    notes.push("No name after asking twice: the call ends");
    return { ...this.reply([...said, this.t(S().bye_no_name)], notes), end: "no_name" };
  }

  private askNumber(said: string[], notes: string[]): Reply {
    this.collecting = true;
    this.numberSoFar = "";
    return this.reply([...said, this.numberAsk() ?? this.t(S().askOtherNumber)], notes);
  }

  /** One more time asking for the number: null to ask, or (the 4th time) the line that gives up asking: the
   *  number they're calling from, or the message without a number */
  private numberAsk(): string | null {
    if (++this.numberAsks <= MAX_NUMBER_ASKS) return null;
    this.collecting = false;
    this.pending = "";
    this.numberSoFar = "";
    if (this.myNumber) { this.callback = this.myNumber; return this.t(S().numberFromCallerId); }
    this.numberSkipped = true;
    return this.t(S().numberSkipped);
  }

  /** The next question, or the message saved + the recap (once). */
  private async next(notes: string[] = [], countAsk = true): Promise<string> {
    if (this.message) return this.t(S().noted);
    if (!this.name && this.nameAsks < 2) {
      this.asked = "name";
      const again = this.nameAsks > 0;
      if (countAsk) this.nameAsks++;
      return this.t(again ? S().askNameAgain : S().askName);
    }
    if (!this.reason && !this.reasonAsked) {
      this.reasonAsked = true;
      this.asked = "reason";
      return this.t(S().askReason(this.name));
    }
    if (!this.callback && !this.numberSkipped && (this.collecting || this.pending)) {
      if (this.pending) return this.t(S().readBack(this.pending));                       // still on the other number
      const gaveUp = this.numberAsk();
      if (!gaveUp) return this.t(S().askOtherNumber);
      return `${gaveUp} ${await this.next(notes)}`;
    }
    if (!this.callback && !this.numberSkipped) {
      this.numberAsks++;
      this.offeredThisNumber = true;                    // "इसी नंबर पर" still means the caller ID
      this.collecting = true;                           // the answer is a number: listen for one
      this.numberSoFar = "";
      return this.t(S().askCallback);
    }
    // The recap from the name and reason (code). The summary for the inbox is written when the call is over
    // (finish()): in the background during the call it took the phone's CPU from the hearing (a number turn
    // ended 5.7 s late), and the recap waited for it (7.7 s of nothing after "इसी नंबर पर")
    this.save();
    notes.push(`📝 Message saved for ${owner.en || "you"}`);
    const mine = this.callback === this.myNumber;
    if (!this.callback) return this.t(S().recapNoNumber(this.name, this.reason));
    if (this.summaryText) return this.t(S().recapSummary(this.summaryText, this.callback, mine));
    return this.t(this.reason ? S().recap(this.name, this.reason, this.callback, mine)
                              : S().recapNoReason(this.name, this.callback, mine));
  }

  private messageId = "";                   // the inbox entry's id, kept across snapshot() undos
  private save() {
    this.message = {
      id: this.message?.id ?? (this.messageId || `${Date.now()}`), at: new Date().toISOString(), callerId: this.caller.number,
      name: this.name || "Unknown", reason: this.reason || "call back", callback: this.callback || this.myNumber,
      urgent: this.urgent, summary: this.summaryText || undefined, said: this.details.length ? [...this.details] : undefined,
    };
    this.onSave(this.message);
  }

  /** Name and reason from the model's (or code's) reading of `text`; the sentence goes into the summary. */
  private absorb(f: any, text: string): { name: string; reason: string } {
    const modelName = String(f.name ?? "").trim();
    // The model shortened "मैं राजेश शर्मा बोल रहा हूँ" to "राजेश" (no commas in IndicConformer's text): the full
    // name the caller said, when it starts with the model's
    const spoken = saidName(text);
    // A name the caller SAID ("मेरा नाम अमन है", "this is Rahul") beats the model's pick: from "मेरा नाम अमन है, … अंकित
    // के साथ मीटिंग" the model sometimes took अंकित
    let name = (spoken || modelName).trim()
      .replace(/^(वो|वह|वाह|जी|हाँ|हां|अच्छा|so|ok|okay|well|हम्म)\s+/i, "")             // "वाह अंकित चौधरी" ("वो")
      .replace(/^(मैं|मै|मेरा नाम|my name is|this is|i am|i'm|it's)\s+/i, "");              // ("मै": "मैं" misheard)
    for (let k = 0; k < 3; k++) name = name.replace(/\s*(हूँ|हूं|है|हैं|जी|बोल रहा|बोल रही|रहा|रही)[\s.।!,]*$/, "").trim();
    // Never the owner's name in it: "मैं सुनील, अमित जी का दोस्त" was saved as "सुनील अमित"
    name = name.split(/\s+/).filter((w) => !isOwnerName(w.replace(/[,.।]$/, ""))).join(" ").replace(/[,.।]+$/, "").trim();
    // Only what the caller said: the model copied "दिनेश / गाड़ी की सर्विस" from its worked example once
    const heardAll = this.turns.join(" ").toLowerCase();
    const said = (w: string) => w.length > 1 && heardAll.includes(w.toLowerCase());
    const nameHeard = name.split(/\s+/).every(said) && !/\d/.test(name);   // a name has no digits (the number once was "the name")
    // A verb is no name: "मुझे अमित जी से बात कर्णी है" (करनी, misheard) was saved as the caller "कर्णी"
    const verb = new RegExp(`(बात|काम|मदद|मुलाकात|मिलना|पूछना)\\s+${name.split(/\s+/)[0].replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(\\s|$)`).test(heardAll) ||
                 /^(करनी|कर्णी|करना|कहना|बोलना|मिलना|पूछना|बताना|चाहिए|चाहता|चाहती)$/.test(name);
    // Kept once known: a later turn's model reading ("नहीं, दूसरे नंबर पर" + the earlier sentence) replaced अमन with
    // अंकित. Only a name the caller says again ("मेरा नाम … है") replaces it.
    // Not words of a sentence: "आप कैसी हो" was saved as the name "कैसी हो", "दोबारा बताइए" as "दोबारा बताइए"
    if (name.split(/\s+/).some((w) => NOT_NAME_WORD.test(w))) name = "";
    // A name in the reason: said by the caller ("मेरा नाम प्रिया है स्कूल एडमिशन के बारे में"), it stays and leaves the
    // reason ("प्रिया है स्कूल एडमिशन" -> "स्कूल एडमिशन"); the model's guess is dropped ("मीटिंग के सिलसिले में…" got
    // the name "मीटिंग")
    const why = String(f.reason ?? "");
    if (name && why && name.split(/\s+/).some((w) => why.split(/\s+/).includes(w))) {
      if (spoken) f.reason = why.split(/\s+/).filter((w) => !name.split(/\s+/).includes(w) && !/^(है|हूँ|हूं|बोल|रहा|रही|जी)$/.test(w)).join(" ");
      else name = "";
    }
    if (name && nameHeard && !verb && !NO_NAME.has(name.toLowerCase()) && !isOwnerName(name) && !this.caller.name &&
        (!this.name || spoken)) this.name = name;
    let reason = String(f.reason ?? "").trim().replace(/^about\s+/i, "").replace(/\s*के बारे में.*$/, "").replace(/[.।]$/, "");
    // English calls are English only; Hindi calls take Hinglish ("project invoice" in a Hindi sentence is normal)
    if (this.lang === "en" && hasDevanagari(reason)) reason = "";
    if (reason.split(/\s+/).length > 6) reason = "";                                     // a sentence, not a reason
    // Not a misheard number: "अठार अड़ता इकतीस बास" was saved as the reason
    if (reason && (/\d/.test(numbersToDigits(reason, 1)) || reason.split(/\s+/).filter(numberish).length >= 2)) reason = "";
    // Never the owner: "मैं नेहा…, अमित जी मुझे … पर कॉल कर लें, मीटिंग शिफ्ट हो गई है" got the reason "अमित जी"
    if (reason.split(/\s+/).every((w) => isOwnerName(w) || /^(जी|ji|sir|सर)$/i.test(w))) reason = "";
    if (reason && !reason.split(/\s+/).some((w) => w.length > 2 && said(w))) reason = "";   // no word of it was said
    if (reason && !this.reason) this.reason = reason;
    // Only sentences with a message go into the summary: "मेरा नाम है।" alone made the model summarise the name
    // (No \b after Hindi: \b knows only English letters, so "मेरा नाम अंकित चौधरी है" got into the summary)
    const nameOnly = /^[\s\p{P}]*(मेरा नाम|my name is|this is|i am|मैं)(?=[\s\p{P}]|$)/iu.test(text) && text.split(/\s+/).length <= 6;
    if (text.split(/\s+/).length >= 3 && f.intent !== "bye" && !nameOnly) {
      this.details.push(text);
    }
    return { name, reason };
  }

  /** The call is over: the summary of what the caller said goes into the saved message (inbox) */
  finish() {
    if (this.message && this.details.length && !this.summary) this.summarize();
  }

  /** Starts (again) writing the summary for Amit, in the background. With the message already saved, the saved
   *  message is updated when it's ready ("also tell him the meeting moved to Monday"). */
  private summarize() {
    if (!this.details.length || !this.lang) return;
    const messages = summaryMessages(this.name || this.caller.name || "", this.details, this.lang);
    // Qwen3 can still write a <think> block: Tina once said "मैं अमित जी को बता दूँगी: <think>"
    const clean = (out: string) => (out.replace(/<think>[\s\S]*?(<\/think>|$)/g, "").split("\n").map((l) => l.trim())
      .find(Boolean) ?? "").replace(/^["'“]|["'”]$/g, "");
    const run = this.llm(messages, TEXT).then(clean)
      // Sometimes the answer is only an empty <think> block: one more try
      .then((text) => text || this.llm(messages, TEXT).then(clean))
      .then(async (raw) => {                              // invented details: not used
        let text = thirdPerson(raw);
        // Right facts, but the caller's own "मुझे / I" copied in: one rewrite in the third person
        if (!grounded(text, this.details.join(" ")) && FIRST_PERSON.test(text)) {
          const hi = this.lang === "hi";
          text = thirdPerson(clean(await this.llm([...messages, { role: "assistant", content: raw }, { role: "user", content: hi
            ? `इसे ${this.name || "कॉलर"} के बारे में तीसरे पुरुष में दोबारा लिखिए (उन्होंने / वे), हर बात रखिए, एक वाक्य।`
            : `Rewrite it about ${this.name || "the caller"} in the third person (he / she / they), keep every fact, one sentence.` }], TEXT)));
        }
        if (grounded(text, this.details.join(" "))) return text;
        console.log(`[tina] summary rejected by the fact-check: ${text}`);
        return "";
      })
      .then((text) => {
        if (this.summary === run && text) {
          this.summaryText = text;
          if (this.message) this.save();
        }
        return text;
      })
      .catch(() => "");
    this.summary = run;
  }

  /** How to listen for the caller's next turn (voice.ts): a number when Tina asked for one, short for yes / no. */
  get listenMode(): "short" | "normal" | "number" {
    if (this.collecting || (this.offeredThisNumber && !this.callback && !this.pending)) return "number";
    return this.expectShort ? "short" : "normal";
  }

  /** A short answer is expected (the menu, "is that right?", "your name?", "anything else?"): the phone can end
   *  the caller's turn after a shorter silence. */
  get expectShort(): boolean {
    // Not after "your name?": people pause before their name ("मेरा नाम है ... अंकित चौधरी")
    return !this.lang || Boolean(this.pending) || (this.offeredThisNumber && !this.callback && !this.collecting);
  }

  /** Answers code can take without the model: a name after "May I have your name?", a reason after "What is it
   *  about?". Saves the model's whole turn (seconds on the phone). */
  private quickFill(text: string): any | null {
    const words = text.trim().split(/\s+/);
    if (/\d/.test(text)) return null;
    if (this.asked === "name" && words.length <= 5) {
      const name = text
        .replace(/^[\s\p{P}]*(वो|वह|वाह|जी|हाँ|हां|अच्छा|so|ok|okay|well)\s+/iu, "")
        .replace(/^[\s\p{P}]*(my name is|this is|i am|i'm|it's|it is|mera naam|main|मेरा नाम|मैं|नाम)\s+/iu, "")
        .replace(/\s*(है|हूँ|हूं|बोल रहा हूँ|बोल रही हूँ|बोल रहा हूं|बोल रही हूं|here|speaking|ji|जी)?[\s.।!,]*$/i, "")
        .trim();
      if (name && name.split(/\s+/).length <= 3) return { name, reason: "", intent: "msg" };
    }
    // A reason, unless it's a yes / no / "this number" answer (the caller answered the question before)
    if (this.asked === "reason" && words.length <= 12 && !(words.length <= 5 && (YES.test(text) || NO.test(text) || THIS_NUMBER.test(text)))) {
      const reason = text
        .replace(/^[\s\p{P}]*(it'?s|it is|the call is|i'm calling|i am calling)?\s*(about|regarding|for)\s+/iu, "")
        .replace(/\s*(के बारे में|के लिए|से जुड़ा).*$/, "")
        .replace(/[.।!?]+$/, "").trim();
      if (reason) return { name: "", reason, intent: "msg" };
    }
    return null;
  }

  /** A message code can read whole: "मैं राजेश शर्मा बोल रहा हूँ, अमित जी से प्रॉपर्टी के बारे में बात करनी थी",
   *  "Hi, this is Rahul. Please ask him to call me back about the project invoice." The reason is the words before
   *  "के बारे में" / after "about"; the name is saidName's. Saves the model's turn (~1.8 s on the phone). Anything
   *  else (a question, a sale, numbers, no clear reason) goes to the model as before; absorb() still checks it all. */
  private byCode(text: string): any | null {
    // A question about Amit's time ("when", "कब", "free"; not "call me back") is the model's (intent "free")
    if (/\d/.test(text) || SPAM_SIGNS.test(text) || /\b(when|kab|free|available)\b|कब|फ्री|फ़्री|खाली|उपलब्ध/i.test(text) ||
        generalQuestion(text) || text.includes("?")) return null;
    let reason = "";
    const hi = text.match(/((?:\S+\s+){0,3}\S+)\s+(?:के बारे में|के बारे मे|के रिगार्डिंग|के रेगार्डिंग|के रिगार्डिंग में|के सिलसिले में)/);
    if (hi) {
      // After the last comma / full stop: "मैं प्रिया बोल रही हूँ, स्कूल के बारे में" -> "स्कूल" (not "बोल रही हूँ, स्कूल")
      const words = (hi[1].split(/[,।.!?]/).pop() ?? "").trim().split(/\s+/).filter(Boolean);
      while (words.length && (REASON_STOP.has(words[0]) || isOwnerName(words[0]))) words.shift();             // "अमित जी से प्रॉपर्टी" -> "प्रॉपर्टी"
      reason = words.join(" ");
    } else {
      const en = text.match(/\b(?:about|regarding)\s+(?:the\s+|my\s+|a\s+|an\s+|our\s+|his\s+|her\s+|their\s+)?([a-z][a-z'\s-]{2,40}?)(?=\s+(?:and|please|so|because|if)\b|[.,!?]|$)/i);
      if (en) reason = en[1].trim();
    }
    // Both, or the model: a name only it can spot ("प्रिया का कॉल था") would cost a whole extra question
    const name = saidName(text);
    if (!reason || !name || reason.split(/\s+/).length > 5) return null;
    return { name, reason, intent: "msg" };
  }

  private key(text: string) { return text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim(); }

  /** The model's reading of `text`, from the early start when the words were the same. */
  private async extract(text: string): Promise<any> {
    const key = this.key(text);
    if (this.guess?.key === key) {
      const early = await this.guess.answer;
      if (early && early.intent) return early;          // a guess cut short (empty) is not an answer: read it again
    }
    return this.llm(this.extractMessages(text), SCHEMA).then(parseAnswer).catch(() => ({}));
  }

  /** While Tina says the greeting: the model reads its instructions now (6.5 s on the phone for the first
   *  answer otherwise), so the first real answer only reads the caller's words. */
  /** The prompt start every turn shares, for the phone to pre-read (or load from its saved file). */
  warmMessages(): ChatMessage[] {
    return this.extractMessages("Hello", "en");
  }

  /** Start thinking on the caller's partial words while they may still be talking (they paused: the speech
   *  recognizer's partial result stopped changing). If the final words are the same, the answer is ready sooner. */
  think(partial: string) {
    if (!this.lang || this.pending || (this.offeredThisNumber && !this.callback)) return;   // code answers these
    if (this.quickFill(partial) || (this.codeFirst && this.byCode(partial))) return;
    const key = this.key(partial);
    if (!key || this.guess?.key === key) return;
    this.guess = { key, answer: this.llm(this.extractMessages(partial), SCHEMA, true).then(parseAnswer).catch(() => ({})) };
  }

  private extractMessages(text: string, lang = this.lang): ChatMessage[] {
    // The fine-tuned adapter: the short prompt it was trained with, no examples (scratchpad ft/make_data.py)
    if (brainMode.fineTuned) {
      return [{ role: "system", content: `Caller to ${owner.en || "the owner"}'s assistant. Answer name|reason|intent.` },
              { role: "user", content: `${this.lastLine ? `Tina: ${this.lastLine}\n` : ""}Caller: ${short(text)}` }];
    }
    // Only the current sentence (+ a few words of the previous one): the last 3 sentences in Hindi were ~260 new
    // tokens a turn, 7-14 s on the phone. Code keeps the facts (name, reason, number) itself.
    const prev = this.turns.at(-2)?.split(/\s+/).slice(-8).join(" ") ?? "";
    const before = prev && this.turns.length > 1 ? prev : "";
    const language = lang === "hi" ? "Hindi or Hinglish, as the caller said it (Devanagari, English words may stay in English)" : "English";
    // Instructions and examples are the same in every call and language: llama.cpp keeps them cached. The
    // language line went into the instructions before, and a Hindi call re-read ~300 tokens (9 s on the phone).
    // What Tina just said: "राहुल" is a name after "your name?", "हाँ" a yes after "is that right?"
    const asked = this.lastLine ? `Tina just said: ${this.lastLine.split(/\s+/).slice(-14).join(" ")}\n` : "";
    return [{ role: "system", content: extractPrompt() }, ...EXAMPLES,
            { role: "user", content: `${asked}${before ? `Earlier the caller said: ${before}\n` : ""}The caller now says: ${short(text)}\n(reason in ${language})` }];
  }

  private end(reason: EndReason, notes: string[]): Reply {
    const key = `bye_${reason}` as "bye_done" | "bye_spam" | "bye_wrong_number" | "bye_silence" | "bye_abuse" | "bye_no_name";
    return { ...this.reply([this.t(S()[key])], notes), end: reason };
  }

  private reply(texts: string[], notes: string[]): Reply {
    const lang = this.lang ?? "en";
    return { say: texts.filter(Boolean).map((text) => ({ text, lang })), notes };
  }
}
