// Tina's code checks, ported from the server (src/tina/agent.py, speech.py) for the offline mode.
// "The model talks, code decides": a 1.7B model on the phone makes more mistakes than Mercury, so these matter
// more here, not less. Each pattern has the same meaning (and the same real-call story) as in Python.

import { owner } from "./owner";

export const hasDevanagari = (text: string) => /[ऀ-ॿ]/.test(text);
export const digitsOf = (text: string) =>
  text.replace(/[०-९]/g, (d) => String("०१२३४५६७८९".indexOf(d))).replace(/\D/g, "");
export const last10 = (number: string) => digitsOf(number).slice(-10);

// The caller is done: a goodbye ends the call without asking the LLM (it often just repeated the recap).
// "Starts with" is [\s\p{P}]* (spaces, punctuation), never \W*: \W counts every Hindi letter as punctuation, so
// "^\W*नहीं" matched any Hindi sentence with नहीं in it ("मुझे नहीं पता"), and Tina said goodbye mid-number.
// (also IndicConformer's spellings of English: "ओके थैंक यू, बाय" came out "ओंकाय ठांक यू ब्ये", and the call looped)
// "बस" is a goodbye only as the whole answer ("बस, धन्यवाद", "नहीं बस", "बस इतना ही"): "बस उनको बता देना" (just tell
// him) ended a call, and "मैं बस में हूँ" is a bus
export const BAS_BYE = /^[\s\p{P}]*(नहीं|नही|जी|ठीक है|ओके|हाँ|हां)?[\s\p{P}]*बस[\s\p{P}]*(इतना ही|इतना|इतनी सी बात|यही|यही था|और कुछ नहीं)?[\s\p{P}]*(धन्यवाद|धनयवाद|शुक्रिया|थैंक ?यू|थैंक्यू)?[\s\p{P}]*(जी)?[\s\p{P}]*$/u;
export const CLOSING = /\b(bye|goodbye|that[’']?s all|that is all|nothing else|thank you|thanks|ok(ay)? then|no,? that[’']?s it)\b|^[\s\p{P}]*(no|nope|nahi|nahin)\b|धन्?य?ा?[वब]ाद|शुक्रिया|(?<![\u0900-\u097F])(?:[थठ][ैा]ं?क्? ?यू|[थठ][ैा]ं?क्स|ब्ये|बाय|गुड ?बाय)(?![\u0900-\u097F])|अलविदा|नमस्ते|ठीक है|^[\s\p{P}]*नहीं/iu;
export const FAREWELL = /\b(bye|goodbye|that[’']?s all|that is all|nothing else|that[’']?s it)\b|धन्?य?ा?[वब]ाद|शुक्रिया|(?<![\u0900-\u097F])(?:[थठ][ैा]ं?क्? ?यू|[थठ][ैा]ं?क्स|ब्ये|बाय|गुड ?बाय)(?![\u0900-\u097F])|अलविदा/i;

// The STT's spellings count too: "दही टीना जी धनयवाद आपका" (धन्यवाद) got "नोट कर लिया। और कुछ?" instead of a goodbye

// A question for a search engine, not for Amit's receptionist ("what is the capital city of India"). Tina says
// what she can do instead of "नोट कर लिया" (she noted nothing) or a 1.7B model's guess at facts.
const GENERAL_Q = /\b(tell me a joke|sing)\b|जोक|चुटकुला|गाना सुना|कहानी सुना|(\d+|दो|तीन|चार|पांच|पाँच)\s+(और|प्लस|गुणा|माइनस)\s+\S+\s+कितने|\b(what|who|where|which|how)\s+(is|are|was|were|many|much|do|does)\b|(क्या|कौन|कहाँ|कहां|कितन\S*|कैसे)\s+(है|हैं|था|थी|होता|होती)\s*[?।]?\s*$|\b(capital|weather|news|score)\b|कैपिटल|सीएपिटल|राजधानी|मौसम|न्यूज़|स्कोर/i;
const ABOUT_OWNER = /\b(he|him|his|she|her|they|them|meeting|call|number|message)\b|उन्हें|उनका|उनको|उनसे|मीटिंग|कॉल|नंबर|मैसेज|संदेश|मेरा नाम|my name/i;
const mentionsOwner = (text: string) => Boolean(owner.en) &&
  (text.toLowerCase().includes(owner.en.toLowerCase()) || text.includes(owner.hi));
/** Asked about the owner right now: what he's doing, where he is, when he's free, can they talk to him. Answered
 *  with his status, nothing more (by code: "अमित जी क्या कर रहे हैं" got "क्या मैं आपका नाम जान सकती हूँ?", and a
 *  misheard "हमीित अभी क्या कर रहे हैं" was saved as the reason). The name isn't needed: on his line, "वो कहाँ हैं"
 *  is him. "रहे" (he), not "रही" (Tina). */
const OWNER_NOW = /मीटिंग कब (खत्म|ख़त्म|पूरी)|कब तक (बिज़ी|बिजी|व्यस्त|मीटिंग)|(ऑफिस|घर|सीट) (में|पर|पे) (हैं|है) क्या|क्या कर रहे|(कहाँ|कहां|किधर) (हैं|गए|गये)|कब (तक )?(आएंगे|आयेंगे|आएँगे|फ्री|फ़्री|खाली|मिलेंगे|लौटेंगे|वापस|बात कर|उपलब्ध)|(बिज़ी|बिजी|व्यस्त|फ्री|फ़्री|उपलब्ध|available) (हैं|है)( क्या)?[\s\p{P}]*$|बात (हो सकती|करा|करवा|कराइए|करवाइए)|(फ़ोन|फोन) (दो|दीजिए|दे दो|दे दीजिए)|\b(where is|where'?s|what is \w+ doing|what'?s \w+ doing|is (he|she|they|\w+) (busy|free|available|there|around|in)|when (will|is|does) \w+ (be )?(free|back|available|done)|can i (talk|speak) (to|with))\b/iu;
const OWNER_WHERE = /(कहाँ|कहां|किधर) (है|होंगे|मिलेंगे)/;
const PRONOUN = /(?<![\u0900-\u097F])(वो|वे|वह|उनका|उनकी|उन्हें|साहब|सर)(?![\u0900-\u097F])|\b(he|she|they|him|sir)\b/i;
export const ownerNowQuestion = (text: string) =>
  OWNER_NOW.test(text) || (OWNER_WHERE.test(text) && (mentionsOwner(text) || PRONOUN.test(text))) ||
  // "अमित है क्या", "वो हैं क्या?" (is he there?): short, about him ("पेमेंट हुआ है क्या" is not)
  (/(हैं|है)\s+क्या[\s\p{P}]*$/u.test(text) && (mentionsOwner(text) || PRONOUN.test(text)) && text.split(/\s+/).length <= 6);

/** A question Tina can't answer herself ("मुझे जानना था कि … क्या करना है", "क्या वो … दौड़ सकते हैं?"): she says
 *  so, and it goes to the owner with the message (it got "नोट कर लिया। और कुछ?") */
export const QUESTION = /\?|^[\s\p{P}]*(अः\s*)?(क्या|कैसे|कब|कौन|क्यों|कहाँ|कहां|कितन\S*)(?=[\s\p{P}]|$)|(क्या|कैसे|कब|कौन|क्यों|कहाँ|कहां|कितन\S*)\s.*(है|हैं|था|थी|सकते|सकती|सकता|होगा|होगी|करें|करूँ|करना)[\s\p{P}]*$|जानना (था|है|चाहता|चाहती)|पूछना (था|है|चाहता|चाहती)|^[\s\p{P}]*(what|how|when|who|why|where|can|could|is|are|do|does|will|would)\b/iu;

/** A message, though it has a question word in it ("हेलो, अमित है क्या? उसको बोलना प्रिया का कॉल था, कल की पार्टी के
 *  बारे में"): not a question for the owner */
export const GIVES_MESSAGE = /के बारे (में|मे)|\b(about|regarding|tell (him|her|them))\b|का (कॉल|फोन|फ़ोन) था|(बोलना|बोल देना|बता देना|कह देना|बोलिए|बताइए)(?![\u0900-\u097F])|कॉल (करें|करना|कर लें|कर लेना|करवा)/iu;

// Situations Tina answers by code, instantly (the model had no idea of them: "आप कौन बोल रही हैं" got "इसका जवाब
// मैं नहीं दे सकती", "अमित का नंबर दो" got "your name?", and "आप कैसी हो" / "दोबारा बताइए" were saved as names)
export const WHO_ARE_YOU = /(आप|तुम) कौन|कौन बोल (रहा|रही|रहे)|(आप|तुम|क्या आप|क्या तुम) (रोबोट|मशीन|इंसान|एआई|AI|बॉट)|इंसान (हो|हैं) या|(आपका|तुम्हारा) नाम क्या|(ये|यह) (कौन सा|किसका) नंबर|किसका नंबर है|\b(who (is this|are you|am i (speaking|talking) (to|with))|are you (a |an )?(bot|robot|human|machine|real|ai)|what'?s your name)\b/iu;
export const HOW_ARE_YOU = /(आप|तुम) (कैसी|कैसे) (हो|हैं)|(कैसी|कैसे) (हो|हैं) (आप|तुम)|\bhow are you\b/iu;
// The owner's private details (number, address, family, who he's with, what his meeting is about)
const PRIVATE_THING = /नंबर|पता|एड्रेस|ईमेल|घर|पर्सनल|वाइफ|पत्नी|फैमिली|परिवार|बच्चों|किसके साथ|किससे मिल|किस बारे में (है|हैं)|\b(number|address|email|wife|family|kids|with whom|who is he with|what is (his|the) meeting about)\b/i;
const OWNERS = /(?<![\u0900-\u097F])(उनका|उनकी|उनके|उनसे|वो|वे)(?![\u0900-\u097F])|\b(his|her|their|amit'?s)\b/i;
const ASKING = /दो|दीजिए|दे दो|बताओ|बताइए|बता दो|क्या है|मिलेगा|मिल सकता|किसके|किस बारे|\b(give|tell|share|what|send)\b|\?/i;
export const asksPrivate = (text: string) => PRIVATE_THING.test(text) && (mentionsOwner(text) || OWNERS.test(text)) &&
  ASKING.test(text) && !/(?<![\u0900-\u097F])(मेरा|मेरी|मेरे)(?![\u0900-\u097F])|\bmy\b/i.test(text);
export const SAY_AGAIN = /क्या (बोला|बोली|कहा|कहीं)|फिर से (बोल|बता|कह)|दोबारा (बोल|बता|कह)|समझ नहीं आया|सुनाई नहीं (दिया|दे रहा)|^[\s\p{P}]*(जी|हाँ|हां)?[\s\p{P}]*(क्या|हैं)[\s\p{P}]*$|\b(pardon|come again|say (that|it) again|what did you say|didn'?t (get|hear) (that|you))\b|^[\s\p{P}]*sorry[\s\p{P}]*(what)?[\s\p{P}]*$/iu;
export const HOLD_ON = /(एक|1) (मिनट|सेकंड|सेकेंड|पल)(?! में)|(?<![\u0900-\u097F])(रुको|रुकिए|रुकें|रुक जाओ)(?![\u0900-\u097F])|होल्ड|\b(one (second|sec|minute|moment)|hold on|wait a (sec|second|minute)|just a (sec|second|minute))\b/iu;
export const UPSET = /समझ नहीं (रही|रहे|पा रही|पा रहे)|बेकार|बकवास|घटिया|इंसान से बात|किसी इंसान|असली (इंसान|आदमी)|\b(real person|human being|talk to a human|not understanding|useless|stupid)\b/iu;
// Leaving without a message ("बाद में कॉल करूँगा", "रहने दो"); not "उनको बोलना बाद में कॉल करें" (a message)
export const LEAVING = /बाद में (कॉल|कैल|फोन|फ़ोन|बात) (करूँगा|करूंगा|करूँगी|करूंगी|कर लूँगा|कर लूंगा|करता हूँ|करती हूँ|कर लेंगे|करेंगे)|फिर कभी|रहने (दो|दीजिए)|\b(i'?ll call (back )?later|never ?mind|forget it)\b/iu;
// Only "हम्म / अच्छा / ओके / हेलो": nothing said yet
export const FILLER = /^[\s\p{P}]*((हम्म+|अच्छा|ओके|ok|okay|हाँ जी|हां जी|जी|हेलो|हैलो|hello|हाँ|हां|hmm+)[\s\p{P}]*)+$/iu;

/** "हाँ, मैं लाइन पर हूँ" (to "are you still there?") */
export const ON_THE_LINE = /लाइन (पर|पे|प|में) (हूँ|हूं|हू|हैं|है)|(?<![\u0900-\u097F])(मैं|मै) (यहीं|यहाँ|यहां) (हूँ|हूं)|\b(i'?m (still )?(here|there|on the line)|still here)\b/iu;

export const generalQuestion = (text: string) => GENERAL_Q.test(text) && !ABOUT_OWNER.test(text) && !mentionsOwner(text);

// An emergency: Amit is alerted. Anything else is a normal message.
// Urgent: only strong signs (someone hurt, in danger, a hospital, the police), or the caller saying "urgent" /
// "इमरजेंसी" / "बहुत ज़रूरी" outright. Not "जल्दी" or "मदद" alone ("मुझे जल्दी कॉल करें" is no emergency, and an
// urgent call is taken even without a name). Hindi words whole: "आग" (fire) was found in "आगे".
const HI_WORD = (w: string) => `(?<![\\u0900-\\u097F])(?:${w})(?![\\u0900-\\u097F])`;
// Something happened: urgent on its own
const EVENT = new RegExp(
  "\\b(accident|ambulance|fire|flood(ing|ed)?|hurt|injur(ed|y)|bleeding|emergency|urgent(ly)?|died|dead|" +
  "collapsed|unconscious|heart attack|stolen|robbed|danger)\\b|" +
  HI_WORD("दुर्घटना|हादसा|हादसे|एम्बुलेंस|एंबुलेंस|आग|बाढ़|चोट|घायल|खून|इमरजेंसी|एक्सीडेंट|बचाओ|अर्जेंट|मर गए|गुज़र गए|गुजर गए|बेहोश|हार्ट अटैक") +
  "|बहुत\\s+(ज़रूरी|जरूरी)", "i");
// A place: urgent when calling FROM it ("अस्पताल से बोल रहा हूँ") or in a hurry; "हॉस्पिटल के बारे में जानकारी" is not
const PLACE = /\b(hospital|police)\b|अस्पताल|हॉस्पिटल|पुलिस|थाने|थाना/i;
const FROM_PLACE = /\b(from|at) the (hospital|police)|\b(hospital|police station) here\b|(अस्पताल|हॉस्पिटल|पुलिस|पुलिस स्टेशन|थाने|थाना)\s+से/i;
const HURRY = /\b(right now|immediately|asap|quickly)\b|जल्दी|तुरंत|फौरन|अभी के अभी/i;
export const EMERGENCY = { test: (t: string) => EVENT.test(t) || FROM_PLACE.test(t) || (PLACE.test(t) && HURRY.test(t)) };

// Spam needs one of these in what the caller said: hanging up on a real caller is worse than a spam message.
export const SPAM_SIGNS = /\b(otp|pin|cvv|password|kyc|aadhaa?r|pan card|account number|card number|bank details|offer|loan|credit card|insurance|policy|invest|scheme|prize|won|lottery|lucky|discount|pre-?approved|limited time|subscription|survey|free (gift|trip|holiday))\b|ओटीपी|पिन|लोन|ऑफर|इनाम|बीमा|केवाईसी/i;

// "This number" = the caller ID ("हाँ, इसी नंबर पर"; the STT also writes "ऐसी नंबर").
export const THIS_NUMBER = /\b(this|same|isi|is|yahi|yehi)\s+(number|no)\b|इसी नंबर|इस नंबर|यही नंबर|ऐसी नंबर|इसी पर|इसी फ़ोन|इसी फोन|उसी (पर|नंबर)|जिस (नंबर|फोन|फ़ोन) से/i;

// Callers can share the owner's name: "This is Amit Verma, calling for Amit" is not a wrong number. The name is
// the app's setting (owner.ts); with none, every caller counts as calling for the owner (no wrong-number hang-up).
const escape = (t: string) => t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
export function askedForOwner(callerText: string): boolean {
  if (!owner.en) return true;
  const n = escape(owner.en), h = escape(owner.hi);
  const mention = new RegExp(`\\b${n}\\b(?![’']s)|${h}`, "gi");
  const self = new RegExp(`\\b(this is|i am|i[’']m|it[’']?s|my name is|mera naam|main|naam)\\s+${n}\\b|(मैं|मेरा नाम|नाम)\\s+${h}`, "gi");
  return (callerText.match(mention)?.length ?? 0) > (callerText.match(self)?.length ?? 0);
}

// --- the language of the call -------------------------------------------------------------------------------
export type Lang = "en" | "hi";
export const LANGUAGE_NAME: Record<Lang, string> = { en: "English", hi: "Hindi" };
// Spellings the STT really wrote for a short "हिंदी": "हेंडी", "Hindi"
const CHOSE_HINDI = /\b(hindi|hindee|hindhi)\b|ह[िे]ं?[दड]ी|हिन्दी|हिंदि(?=[\s\p{P}]|$)/iu;
const CHOSE_ENGLISH = /\b(english|inglish|angrezi)\b|इं?ग्लिश|अंग्रेज़ी|अंग्रेजी/i;
const SWITCH = /\b(in|speak|talk|please)[\s,]+(hindi|english)\b|\b(hindi|english)[\s,]+(please|mein|me)\b|(हिंदी|हिन्दी|इंग्लिश|अंग्रेज़ी|अंग्रेजी)\s+में/i;
const HINDI_WORDS = new Set(["है", "हैं", "हूँ", "हूं", "मैं", "में", "आप", "आपका", "क्या", "को", "से", "के", "की", "का", "जी",
  "नहीं", "हाँ", "हां", "बात", "बोल", "रहा", "रही", "कहिए", "करें", "करना", "करनी", "मुझे", "मेरा", "मेरी", "नमस्ते", "धन्यवाद",
  "और", "यह", "वह", "पर", "था", "थी", "कर", "दो", "दीजिए", "बताइए", "ठीक", "बस"]);

/** A caller who skipped the menu: Hindi if most words are Devanagari AND some are everyday Hindi. */
export function soundsHindi(said: string): boolean {
  const words = said.split(/\s+/).map((w) => w.replace(/[.,!?;:।]/g, "")).filter(Boolean);
  const hindi = words.filter(hasDevanagari).length;
  return hindi > words.length - hindi && words.filter((w) => HINDI_WORDS.has(w)).length >= 2;
}

// The menu asks "For English, say Yes. हिंदी के लिए, हाँ बोलिए": at the menu only (later "हाँ" just means yes)
const MENU_HINDI = /^[\s\p{P}]*(haan|han|ha)\b|^[\s\p{P}]*(हाँ|हां|हा)(?=[\s\p{P}]|$)/iu;
const MENU_ENGLISH = /^[\s\p{P}]*(yes|yeah|yep)\b|^[\s\p{P}]*(यस|येस|येह)(?=[\s\p{P}]|$)/iu;

/** [language, justTheChoice]: "Hindi please" -> ["hi", true]. No language named: the words decide. */
export function chooseLanguage(said: string, menu = false): [Lang, boolean] {
  if (menu && said.trim().split(/\s+/).length <= 3) {          // a short "Yes" / "हाँ" answers the menu
    if (MENU_ENGLISH.test(said)) return ["en", true];
    if (MENU_HINDI.test(said)) return ["hi", true];
  }
  const hi = said.search(CHOSE_HINDI), en = said.search(CHOSE_ENGLISH);
  if (hi >= 0 || en >= 0) {
    const lang: Lang = hi >= 0 && (en < 0 || hi > en) ? "hi" : "en";       // "not Hindi, English": the last one
    return [lang, said.trim().split(/\s+/).length <= 4];
  }
  return [soundsHindi(said) ? "hi" : "en", false];
}

/** The other language, if the caller asked for it by name later in the call. */
export function askedToSwitch(said: string, chosen: Lang): Lang | null {
  const named = CHOSE_HINDI.test(said) || CHOSE_ENGLISH.test(said);
  if (!named || !(SWITCH.test(said) || said.trim().split(/\s+/).length <= 2)) return null;
  const [lang] = chooseLanguage(said);
  return lang !== chosen ? lang : null;
}

/** A sentence in the language the caller did NOT choose (it is not spoken). */
export function offLanguage(text: string, chosen: Lang): boolean {
  if (chosen === "en") return hasDevanagari(text);
  return !hasDevanagari(text) && (text.match(/[A-Za-z]+/g)?.length ?? 0) >= 4;
}

// --- numbers are spoken digit by digit ("98123 45000" -> "9 8 1 2 3, 4 5 0 0 0", never "ninety-eight...") ----
const RUN = /\+?[0-9०-९](?:[\s\-.,/]{0,2}[0-9०-९])+/g;
const TIME = /^[0-9]{1,2}[:.][0-9]{2}$/;

function spell(run: string): string {
  let digits = digitsOf(run);
  if (digits.length < 3 || TIME.test(run.trim())) return run;
  let prefix = run.trimStart().startsWith("+") ? "plus " : "";
  if (digits.length === 12 && digits.startsWith("91")) {
    prefix = `${prefix}9 1, `;
    digits = digits.slice(2);
  }
  let groups: string[];
  if (digits.length <= 5) groups = [digits];
  else if (digits.length === 10) groups = [digits.slice(0, 5), digits.slice(5)];
  else if (digits.length <= 8) {
    const half = Math.ceil(digits.length / 2);
    groups = [digits.slice(0, half), digits.slice(half)];
  } else groups = digits.match(/.{1,4}/g) ?? [digits];
  return prefix + groups.map((g) => g.split("").join(" ")).join(", ");
}

export function spokenDigits(text: string): string {
  return text.replace(RUN, (run, offset: number, all: string) =>
    all[offset - 1] === ":" || all[offset + run.length] === ":" ? run : spell(run));
}

/** "Amit is in a meeting until 5:30 PM": a recap of the message is said once per call. */
export const RECAP = /\b(i[’']?ll|i will|let me)\s+(tell|inform|let|pass|update)\b|बता दूँगी|बता दूंगी|सूचित कर|संदेश (दे|पहुँचा)/i;
const STAGE = /\[[^\]]*\]|\*[^*]+\*|\([^)]*\)/g;

export const sentences = (text: string) =>
  (text.replace(STAGE, "").match(/[^.!?।]+(?:[.!?।]+|$)/g) ?? []).map((s) => s.trim()).filter(Boolean);
