// Whose phone Tina answers: set in the app ("Your name"), never hard-coded. Every line Tina says, the brain's
// instructions and the code checks (a wrong number, "is X there?") read it from here. No name set: Tina is
// "an AI assistant" and speaks of "they" (English) / "वे" (Hindi: polite, for anyone).

export type Pronoun = "he" | "she" | "they";

export const owner = { en: "Amit", hi: "अमित", pronoun: "he" as Pronoun };
let version = 0;

/** en: the name in English letters; hi: in Devanagari (empty: the English one); pronoun for English lines */
export function setOwner(en: string, hi: string, pronoun: Pronoun) {
  owner.en = en.trim();
  owner.hi = hi.trim() || owner.en;
  owner.pronoun = owner.en ? pronoun : "they";
  version++;
}

/** Changes when the name does: what's built from it is rebuilt (brain.ts) */
export const ownerVersion = () => version;

/** English words for the owner: "Amit" + "he", or "they" without a name */
export function en() {
  const named = Boolean(owner.en), p = owner.pronoun;
  return {
    named,
    name: owner.en,
    who: named ? owner.en : "they",                                       // "I'll tell Amit" / "I'll tell them"
    obj: named ? owner.en : "them",
    poss: named ? `${owner.en}'s` : "their",
    he: p === "she" ? "she" : p === "they" ? "they" : "he",               // "he'll call you back"
    He: p === "she" ? "She" : p === "they" ? "They" : "He",
    him: p === "she" ? "her" : p === "they" ? "them" : "him",
    is: named ? `${owner.en} is` : "They're",                             // "Amit is in a meeting" / "They're in…"
    isnt: named ? `${owner.en} isn't` : "They aren't",
  };
}

/** Hindi words for the owner: "अमित जी", or "वे" without a name (the same polite plural works for anyone) */
export function hi() {
  const named = Boolean(owner.hi);
  const n = `${owner.hi} जी`;
  return {
    named,
    who: named ? n : "वे",                                                // "अमित जी अभी मीटिंग में हैं" / "वे अभी…"
    ko: named ? `${n} को` : "उन्हें",                                      // "अमित जी को बता दूँगी" / "उन्हें बता दूँगी"
    tak: named ? `${n} तक` : "उन तक",
    keLiye: named ? `${n} के लिए` : "उनके लिए",
    ki: named ? `${n} की` : "उनकी",
  };
}
