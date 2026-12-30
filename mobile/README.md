# Tina Phone (Android app)

Tina, an AI receptionist, running entirely on an Android phone: no server, no internet once the models are
downloaded. React Native + Expo, TypeScript. Calls are shown as chat bubbles; messages land in the app's inbox.

| Job | What does it | Where |
|---|---|---|
| Hearing, Hindi | AI4Bharat's **IndicConformer** (120M, int8, 198 MB) in sherpa-onnx + **Silero VAD** | `src/offline/hindiEar.ts`, `modules/tina-hearing` (native) |
| Hearing, English | Google's on-device recognizer (en-IN) | `src/offline/voice.ts` |
| Brain | **Qwen3 1.7B** (Q4_0, 1.06 GB) in llama.cpp (`llama.rn`) | `src/offline/brain.ts`, `model.ts` |
| Voice | Android's text-to-speech (Google, offline voices) | `src/offline/voice.ts` |

Why IndicConformer for Hindi: on the same Hindi phone numbers Google's on-device recognizer got 3-5 of 10,
IndicConformer 8-9 (it writes "निन्यानवे अठारह…" as words; `numbers.ts` turns them into digits).

## The brain: the model extracts, code speaks

A 1.7B model can't hold a conversation reliably, so it only fills one short line from what the caller said
(`name|reason|intent`, ~9 tokens, grammar-forced). Code asks the next question and says every sentence, in
the caller's chosen language: numbers are read back digit by digit, spam and wrong numbers are caught by
rules, the summary is fact-checked against the caller's own words. Clear messages ("मैं राजेश शर्मा बोल रहा
हूँ, प्रॉपर्टी के बारे में…") are read by code without the model at all.

Speed (the "fast" features, `offlineCall.ts`):
- **Smart end of turn** (`turnEnd.ts`): at the first 0.3 s pause the words so far are transcribed; a finished
  sentence ends the turn there, an unfinished one ("मेरा नाम है…", half a number) waits.
- **Early thinking**: those words go to the brain at once, before the turn is over.
- **An instant "जी"** when the answer isn't ready at once.
- **Barge-in on the menu**: "Yes" / "हाँ" said over "For English, say Yes. हिंदी के लिए…" answers it at once.

## Settings (top of the app)

- **Your name** (English + Hindi spelling, He / She / They): Tina says it to callers ("Amit's AI assistant",
  "अमित जी अभी मीटिंग में हैं"). Empty: "I'm Tina, an AI assistant", "they" / "वे". (`owner.ts`)
- **Tina's brain** and **Hindi hearing**: one-time downloads (1.1 GB, 198 MB), with a percentage.
- **Hindi hearing**: IndicConformer or Google, to compare.
- **Phone check**: speaker, mic, speech recognition (English / हिंदी), voice, brain, speed.
- **Status** ("in a meeting until 5:30 PM"), **Listen while Tina speaks**, **Call as** (test callers).

Callback numbers: Tina always asks "Which number should Amit call you back on?"; "इसी नंबर पर" / "this
number" means the caller ID (a hidden one: she asks for the digits).

## Tests

```bash
npx tsx scripts/offline-test.ts            # the brain: 20 scripted calls (Hindi, English, Hinglish) on the Mac,
                                           # Qwen3 1.7B on Ollama (ollama pull qwen3:1.7b)
scripts/make-caller-audio.sh               # record the pretend callers' lines (macOS voice) onto the phone
REPLAY=1 scripts/phone-test.sh suite indic        # 7 pretend Hindi callers through the REAL phone pipeline
REPLAY=1 scripts/phone-test.sh suite indic slow   # ... with the speed features off, to compare
scripts/phone-test.sh numbers indic        # 10 ways of saying a phone number
```

Phone tests need the debug build + Metro over USB (below); results are `[autotest]` lines in Metro's log. With
`REPLAY=1` the recorded caller goes straight into the Hindi ear instead of the microphone: the same audio every
run, so before / after is fair (a caller played through the phone's own speaker is unreliable, and people
talking nearby get heard too).

## Build

```bash
scripts/fetch-sherpa.sh               # once: sherpa-onnx's Android library into modules/tina-hearing
cd android
ANDROID_HOME=/opt/homebrew/share/android-commandlinetools NODE_ENV=production \
  ./gradlew assembleRelease -PreactNativeArchitectures=arm64-v8a
# -> android/app/build/outputs/apk/release/app-release.apk (~111 MB, 64-bit phones)
```

For development: `./gradlew assembleDebug …`, install it, `npx expo start --port 8081`, `adb reverse tcp:8081
tcp:8081`: code changes reach the phone without reinstalling. The release build carries its code inside and
runs without the cable. sherpa-onnx's classes are kept from R8 (`modules/tina-hearing/android/proguard-rules.pro`:
renamed, its native code couldn't find them and the release app crashed). The .apk is signed with the debug
key: fine to share and install, not for the Play Store.
