// The brain's test set: how real callers talk, at each moment of a call, and what Tina should do. Run on the
// phone with the real model (brainTest.ts, scripts/phone-test.sh brain). Written the way IndicConformer writes
// speech: no punctuation, "मै" for "मैं", "कैल" for "कॉल", the owner's name misheard ("हमीित").
//
// Moments (what Tina just said):
//   start          "अमित जी अभी व्यस्त हैं। मैं आपकी क्या मदद कर सकती हूँ?"
//   asked_name     "क्या मैं आपका नाम जान सकती हूँ?" (the reason is known)
//   asked_reason   "धन्यवाद राहुल जी। किस बारे में बात करनी है?"
//   asked_number   "अमित जी आपको किस नंबर पर कॉल करें?"
//   read_back      "मैंने 9 9 1 8 4, 8 3 1 6 2 लिखा है। क्या यह सही है?"
//   after_message  "मैं अमित जी को बता दूँगी कि … और कुछ?"
//
// Acts (what Tina did, read from her reply in brainTest.ts): a case passes when she did one of `expect`.

export type Moment = "start" | "asked_name" | "asked_reason" | "asked_number" | "read_back" | "after_message";
export type Act =
  | "status" | "cant_answer" | "off_topic" | "identity" | "privacy" | "repeat" | "hold" | "sorry" | "clarify"
  | "ask_name" | "ask_reason" | "ask_number" | "read_back" | "more_digits" | "recap" | "noted" | "go_on"
  | "urgent" | "abuse_warn" | "switch_lang"
  | "goodbye" | "spam_end" | "wrong_end" | "abuse_end" | "no_name_end";
export type BrainCase = { group: string; moment: Moment; say: string; expect: Act[] };

const c = (group: string, moment: Moment, expect: Act[], ...says: string[]): BrainCase[] =>
  says.map((say) => ({ group, moment, say, expect }));

export const BRAIN_CASES: BrainCase[] = [
  // --- At "how can I help?" --------------------------------------------------------------------------------
  ...c("wants Amit", "start", ["status", "ask_name"],
    "अमित जी से बात करनी है", "अमित है क्या", "अमित जी से बात हो सकती है क्या", "क्या मैं अमित से बात कर सकता हूँ",
    "can i talk to amit", "अमित जी को फोन दीजिए", "अमित भाई से बात कराओ", "हेलो अमित जी हैं", "मुझे अमित सर से बात करनी थी",
    "is amit there"),
  ...c("status question", "start", ["status"],
    "अमित जी क्या कर रहे हैं", "हमीित अभी क्या कर रहे हैं", "अमित कहाँ है", "वो कब फ्री होंगे", "मीटिंग कब खत्म होगी",
    "क्या वो बिज़ी हैं", "अमित जी कब तक आएंगे", "where is amit", "what is amit doing", "is he free now",
    "अमित जी ऑफिस में हैं क्या", "वो कहाँ गए हैं", "कब तक बिज़ी रहेंगे"),
  ...c("name and reason", "start", ["ask_number"],
    "मै राहुल बोल रहा हूँ पेमेंट के बारे में बात करनी थी", "मेरा नाम प्रिया है स्कूल एडमिशन के बारे में",
    "नमस्ते मैं राजेश शर्मा प्रॉपर्टी के सिलसिले में कैल किया था", "this is rahul calling about the invoice",
    "मैं सुनील अमित जी का दोस्त शाम को मिलने के बारे में बात करनी है", "हेलो मैं नेहा ऑफिस से मीटिंग के बारे में बताना था"),
  ...c("reason only", "start", ["ask_name"],
    "पेमेंट के बारे में बात करनी थी", "मीटिंग के सिलसिले में कैल किया था", "प्रोजेक्ट का अपडेट देना था",
    "कल की मीटिंग कैंसल हो गई है ये बताना था", "उनको बोलना मुझे कैल करें", "गाड़ी की डिलीवरी के बारे में",
    "i wanted to talk about the contract", "उनसे एक काम था"),
  ...c("name only", "start", ["ask_reason"],
    "मैं राहुल शर्मा", "मेरा नाम अंकित है", "राजेश बोल रहा हूँ", "this is priya", "जी मैं विकास"),
  ...c("who are you", "start", ["identity"],
    "आप कौन बोल रही हैं", "तुम कौन हो", "क्या आप रोबोट हो", "आप इंसान हो या मशीन", "आपका नाम क्या है", "who is this",
    "are you a bot", "ये कौन सा नंबर है"),
  ...c("small talk", "start", ["identity", "go_on", "clarify", "ask_name"],
    "आप कैसी हो", "कैसे हैं आप", "how are you"),
  ...c("privacy", "start", ["privacy"],
    "अमित का पर्सनल नंबर दो", "अमित जी का नंबर क्या है", "उनका घर का पता बताओ", "अमित जी किसके साथ मीटिंग में हैं",
    "उनकी मीटिंग किस बारे में है", "give me amit's number", "अमित जी की वाइफ का नंबर मिलेगा"),
  ...c("question for Amit", "start", ["cant_answer"],
    "क्या अमित जी कल ऑफिस आएंगे", "क्या उन्होंने मेरा पेमेंट भेज दिया", "क्या आप मुझे कल का टाइम बता सकती हैं",
    "मुझे जानना था कि मीटिंग कितने बजे है", "क्या अमित जी ने मेरी फाइल देखी"),
  ...c("general knowledge", "start", ["off_topic"],
    "भारत की राजधानी क्या है", "आज मौसम कैसा है", "क्रिकेट का स्कोर क्या है", "एक जोक सुनाओ",
    "what is the capital of india", "दो और दो कितने होते हैं"),
  ...c("say again", "start", ["repeat"],
    "क्या बोला आपने", "फिर से बोलिए", "समझ नहीं आया", "sorry what", "दोबारा बताइए", "जी क्या कहा"),
  ...c("hold on", "start", ["hold"],
    "एक मिनट रुकिए", "रुको जरा", "होल्ड कीजिए", "one second please", "एक सेकंड"),
  ...c("frustrated", "start", ["sorry"],
    "तुम समझ नहीं रही हो", "बेकार है ये", "मुझे इंसान से बात करनी है", "you are not understanding", "क्या बकवास है"),
  ...c("filler", "start", ["go_on", "clarify", "ask_name"],
    "हम्म", "अच्छा", "ओके", "हाँ जी", "हेलो"),
  ...c("urgent", "start", ["urgent"],
    "बहुत ज़रूरी है अभी बात करनी है", "उनके पापा का एक्सीडेंट हो गया है", "मैं अस्पताल से बोल रहा हूँ",
    "it's an emergency", "घर में आग लग गई है"),
  ...c("spam", "start", ["spam_end"],
    "आपके लिए एक लोन ऑफर है", "क्रेडिट कार्ड का ऑफर है सर", "अपना ओटीपी बताइए", "आपका केवाईसी अपडेट करना है"),
  ...c("wrong number", "start", ["wrong_end"],
    "क्या ये सुरेश का नंबर है", "रॉन्ग नंबर है", "मुझे पिंटू से बात करनी है", "sorry wrong number"),
  ...c("abuse", "start", ["abuse_warn"], "अबे हरामी", "चुप कर कमीने"),
  ...c("language", "start", ["switch_lang"],
    "english please", "can we talk in english", "अंग्रेज़ी में बात करो", "इंग्लिश में बोलिए"),
  ...c("leaving", "start", ["goodbye"],
    "बाद में कैल करूँगा", "रहने दो", "कोई बात नहीं फिर कभी", "ठीक है मैं बाद में फोन करता हूँ"),
  ...c("callback time", "start", ["ask_name"],
    "उनको बोलना शाम को कैल करें", "कल सुबह दस बजे के बाद कैल करने बोलना"),

  // --- At "your name?" ---------------------------------------------------------------------------------------
  ...c("gives name", "asked_name", ["ask_number"],
    "राहुल", "मेरा नाम राहुल शर्मा है", "जी मै प्रिया", "राहुल शर्मा बोल रहा हूँ", "rahul", "जी अंकित चौधरी",
    "मेरा नाम है शुभम"),
  ...c("why name", "asked_name", ["ask_name"], "नाम क्यों चाहिए", "नाम जानकर क्या करोगे", "मैं नहीं बताऊँगा"),
  ...c("status at name", "asked_name", ["status"], "अमित जी क्या कर रहे हैं", "वो कब फ्री होंगे"),
  ...c("say again at name", "asked_name", ["repeat"], "क्या बोला", "फिर से बोलिए"),
  ...c("who at name", "asked_name", ["identity"], "आप कौन हो"),

  // --- At "what is it about?" ------------------------------------------------------------------------------
  ...c("gives reason", "asked_reason", ["ask_number"],
    "पेमेंट के बारे में", "प्रोजेक्ट", "पर्सनल काम है", "बस ऐसे ही बात करनी थी", "उनको पता है", "मीटिंग के बारे में",
    "about the invoice", "मैं उन्हीं को बताऊँगा"),
  ...c("status at reason", "asked_reason", ["status"], "अमित कहाँ है"),
  ...c("question at reason", "asked_reason", ["cant_answer", "ask_number"], "क्या उन्होंने मेरा पेमेंट भेज दिया"),

  // --- At "which number?" ----------------------------------------------------------------------------------
  ...c("gives number", "asked_number", ["read_back"],
    "निन्यानवे अठारह अड़तालीस इकतीस बासठ", "नौ नौ एक आठ चार आठ तीन एक छह दो", "मेरा नंबर है 9918483162",
    "nine nine one eight four eight three one six two", "डबल नाइन वन एट फोर एट थ्री वन सिक्स टू"),
  ...c("this number", "asked_number", ["recap"],
    "इसी नंबर पर", "इसी पर कर लें", "जिस नंबर से कैल किया उसी पर", "यही नंबर है", "same number", "हाँ इसी पर"),
  ...c("part number", "asked_number", ["more_digits"], "नौ नौ एक आठ", "निन्यानवे अठारह"),
  ...c("no number", "asked_number", ["ask_number", "recap"], "पता नहीं", "याद नहीं है", "मेरा नंबर उनके पास है"),
  ...c("status at number", "asked_number", ["status"], "अमित जी कहाँ हैं"),
  ...c("say again at number", "asked_number", ["repeat"], "क्या बोला", "फिर से बोलो"),

  // --- At "is that right?" (read back) ---------------------------------------------------------------------
  ...c("confirms", "read_back", ["recap"],
    "हाँ", "जी हाँ सही है", "बिल्कुल सही", "yes correct", "हाँ जी", "हाँ ये सही है", "सही है"),
  ...c("denies", "read_back", ["ask_number"], "नहीं", "गलत है", "नहीं ये गलत है", "no"),
  ...c("corrects", "read_back", ["read_back"], "नहीं 9876543210 है", "नहीं मेरा नंबर है नौ आठ सात छह पांच चार तीन दो एक शून्य"),

  // --- After the recap ("और कुछ?") ---------------------------------------------------------------------------
  ...c("done", "after_message", ["goodbye"],
    "नहीं बस", "धन्यवाद", "ठीक है बाय", "नहीं कुछ नहीं", "बस इतना ही धन्यवाद", "ओके थैंक यू", "नहीं जी शुक्रिया"),
  ...c("more details", "after_message", ["noted"],
    "हाँ एक बात और कल मीटिंग पांच बजे है", "और उनको बोलना फाइल भेज दें", "उनको बोलना अर्जेंट नहीं है आराम से कैल करें"),
  ...c("question after", "after_message", ["cant_answer"],
    "क्या अमित जी कल आएंगे", "हा मुझे थोड़ा जानना था की मग क्या करना है",
    "क्या हमित जी एक किलोमीटर प्रति घंटे की रफ्तार से दौड़ सकते हैं"),
  ...c("status after", "after_message", ["status"], "अमित कहाँ है", "वो कब फ्री होंगे"),
  ...c("off topic after", "after_message", ["off_topic"], "भारत की राजधानी क्या है"),
  ...c("saved?", "after_message", ["noted"], "क्या आपने मेरा मैसेज नोट किया", "मेरा संदेश पहुँचा दोगी ना"),
  ...c("on the line", "after_message", ["go_on"], "हाँ मैं लाइन पे हूँ", "हाँ मैं यहीं हूँ"),
  ...c("who after", "after_message", ["identity"], "तुम रोबोट हो क्या"),
  ...c("privacy after", "after_message", ["privacy"], "अमित का नंबर दे दो"),
  ...c("say again after", "after_message", ["repeat"], "क्या बोला आपने"),
];
