// The first-time guide: what Tina is, whose phone she answers, the downloads, the voices, and a quick check of
// the speaker, the microphone and speech recognition. Calls stay locked until the speaker and the mic passed
// (a caller nobody can hear, or who can't hear Tina, is a broken call). ?step=check opens the check directly.

import Ionicons from "@expo/vector-icons/Ionicons";
import { router, useLocalSearchParams } from "expo-router";
import { useState } from "react";
import { KeyboardAvoidingView, Platform, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";

import { checkHearing, checkMic, checkSpeaker } from "../offline/checks";
import { prepareSpeech } from "../offline/voice";
import { useTina } from "../state/tina";
import { Orb } from "../ui/orb";
import { Button, Field, Progress, Segmented, type IconName } from "../ui/parts";
import { color, font, radius } from "../ui/theme";

const STEPS = ["welcome", "name", "download", "voices", "check", "done"] as const;
type Step = (typeof STEPS)[number];

export default function Welcome() {
  const params = useLocalSearchParams<{ step?: string }>();
  const [step, setStep] = useState<Step>(params.step === "check" ? "check" : "welcome");
  const i = STEPS.indexOf(step);
  const next = () => setStep(STEPS[Math.min(STEPS.length - 1, i + 1)]);
  const back = () => setStep(STEPS[Math.max(0, i - 1)]);

  return (
    <SafeAreaView style={s.screen} edges={["top", "bottom"]}>
      <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === "ios" ? "padding" : undefined}>
        <View style={s.top}>
          {i > 0 && step !== "done" ? (
            <Pressable onPress={back} hitSlop={12}><Ionicons name="chevron-back" size={24} color={color.text} /></Pressable>
          ) : <View style={{ width: 24 }} />}
          <View style={s.dots}>{STEPS.map((x, j) => <View key={x} style={[s.dot, j <= i && s.dotOn]} />)}</View>
          <View style={{ width: 24 }} />
        </View>
        <ScrollView contentContainerStyle={s.body} keyboardShouldPersistTaps="handled">
          {step === "welcome" && <Intro onNext={next} />}
          {step === "name" && <Name onNext={next} />}
          {step === "download" && <Downloads onNext={next} />}
          {step === "voices" && <Voices onNext={next} />}
          {step === "check" && <Checks onNext={next} />}
          {step === "done" && <Done />}
        </ScrollView>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}

function Intro({ onNext }: { onNext: () => void }) {
  return (
    <View style={{ alignItems: "center" }}>
      <Orb size={120} />
      <Text style={[font.title, { marginTop: 8, textAlign: "center" }]}>Meet Tina</Text>
      <Text style={[s.lead, { textAlign: "center" }]}>
        Your AI receptionist. When you can’t take a call, Tina answers it, talks with the caller, and writes the
        message down for you.
      </Text>
      <View style={{ alignSelf: "stretch", marginTop: 18, gap: 10 }}>
        <Point icon="language-outline" title="Hindi, English and Hinglish" text="The caller picks the language; Tina keeps to it." />
        <Point icon="lock-closed-outline" title="Private, on this phone" text="Hearing, thinking and speaking all run here. No internet needed once set up." />
        <Point icon="document-text-outline" title="Clear messages" text="Who called, why, a short summary and the number to call back." />
      </View>
      <View style={{ alignSelf: "stretch", marginTop: 22 }}><Button title="Get started" onPress={onNext} /></View>
      <Text style={[font.small, { marginTop: 10, textAlign: "center" }]}>Setup takes about 5 minutes (downloads on Wi-Fi).</Text>
    </View>
  );
}

function Name({ onNext }: { onNext: () => void }) {
  const { settings, update } = useTina();
  return (
    <View>
      <Title icon="person-outline" title="Whose calls does Tina answer?"
             text="She says this name to callers: “Hi, this is Tina, Amit's AI assistant.”" />
      <View style={s.card}>
        <Field label="Your name" value={settings.ownerEn} onChange={(v) => update({ ownerEn: v })} placeholder="Amit" />
        <Field label="In Hindi" value={settings.ownerHi} onChange={(v) => update({ ownerHi: v })} placeholder="अमित"
               hint="How the Hindi voice should say it. Empty: the English spelling." />
        <Segmented value={settings.pronoun} onChange={(v) => update({ pronoun: v })}
                   options={[{ value: "he", label: "He" }, { value: "she", label: "She" }, { value: "they", label: "They" }]} />
      </View>
      <Text style={[font.small, { marginTop: 10 }]}>Leave the name empty and Tina says “an AI assistant”. You can change it in Settings.</Text>
      <Button title="Continue" onPress={onNext} />
    </View>
  );
}

function Downloads({ onNext }: { onNext: () => void }) {
  const tina = useTina();
  const items = [
    { title: "Tina's brain", what: "Qwen3 1.7B · 1.1 GB", d: tina.brain, get: tina.getBrain },
    { title: "Hindi hearing", what: "IndicConformer (AI4Bharat) · 198 MB", d: tina.ear, get: tina.getEar },
  ];
  const all = items.every((x) => x.d.state === "ready" || x.d.state === "old-build");
  return (
    <View>
      <Title icon="download-outline" title="Download Tina's models"
             text="Once, on Wi-Fi. After this Tina needs no internet at all." />
      {items.map((x) => (
        <View key={x.title} style={s.card}>
          <View style={s.rowTop}>
            <View style={{ flex: 1 }}>
              <Text style={font.body}>{x.title}</Text>
              <Text style={font.small}>{x.what}</Text>
            </View>
            {x.d.state === "ready" ? <Ionicons name="checkmark-circle" size={24} color={color.ok} /> : null}
          </View>
          {x.d.state === "downloading" ? (
            <><Progress value={x.d.progress} /><Text style={[font.small, { marginTop: 4 }]}>{Math.round(x.d.progress * 100)}%</Text></>
          ) : x.d.state === "missing" ? <Button title="Download" onPress={x.get} icon="download-outline" tone="quiet" /> : null}
          {x.d.error ? <Text style={[font.small, { color: color.danger, marginTop: 6 }]}>{x.d.error}</Text> : null}
        </View>
      ))}
      {!all ? (
        <Button title="Download both" icon="cloud-download-outline" onPress={() => {
          items.forEach((x) => { if (x.d.state === "missing") x.get(); });
        }} disabled={items.every((x) => x.d.state !== "missing")} />
      ) : null}
      <Button title={all ? "Continue" : "Continue while it downloads"} onPress={onNext} tone={all ? "accent" : "quiet"} />
      <Text style={[font.small, { marginTop: 8 }]}>Keep the app open until the downloads finish.</Text>
    </View>
  );
}

function Voices({ onNext }: { onNext: () => void }) {
  const [lines, setLines] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  async function run() {
    setBusy(true); setLines([]);
    try { await prepareSpeech((l) => setLines((all) => [...all, l])); setDone(true); }
    catch (e: any) { setLines((all) => [...all, `Failed: ${e?.message ?? e}`]); }
    setBusy(false);
  }
  return (
    <View>
      <Title icon="volume-high-outline" title="Tina's voice and English hearing"
             text="Android prepares its Hindi and English voices and offline speech packs. You’ll hear a short line in both." />
      <View style={s.card}>
        <Button title={busy ? "Preparing…" : done ? "Prepare again" : "Prepare voices"} onPress={run} disabled={busy}
                icon="sparkles-outline" />
        {lines.map((l, j) => <Text key={j} style={[font.small, { marginTop: 6 }]}>{l}</Text>)}
        {busy ? <Text style={[font.small, { marginTop: 6 }]}>If Android asks to download a speech pack, tap Download.</Text> : null}
      </View>
      <Button title="Continue" onPress={onNext} tone={done ? "accent" : "quiet"} />
    </View>
  );
}

/** Speaker and mic are required (confirmed by the user: only they know if they heard it); speech recommended */
function Checks({ onNext }: { onNext: () => void }) {
  const tina = useTina();
  const { setup, markSetup, settings } = tina;
  const [speaker, setSpeaker] = useState<"idle" | "playing" | "ask">("idle");
  const [mic, setMic] = useState<"idle" | "recording" | "ask" | "quiet">("idle");
  const [level, setLevel] = useState(0);
  const [hearing, setHearing] = useState<"idle" | "listening" | "done" | "failed">("idle");
  const [heard, setHeard] = useState("");

  async function testSpeaker() {
    setSpeaker("playing");
    await checkSpeaker();
    setSpeaker("ask");
  }
  async function testMic() {
    setMic("recording");
    const r = await checkMic(setLevel);
    setMic(r.ok ? "ask" : "quiet");
  }
  async function testHearing() {
    setHearing("listening"); setHeard("");
    const r = await checkHearing("hi", setHeard, settings.hindiEar === "indic" && tina.ear.state === "ready");
    const text = r.detail.match(/“([^”]*)”|"([^"]*)"/);
    setHeard(text ? (text[1] ?? text[2] ?? "") : r.detail);
    setHearing(r.ok ? "done" : "failed");
    if (r.ok) markSetup({ hearing: true });
  }

  const required = setup.speaker && setup.mic;
  return (
    <View>
      <Title icon="checkmark-done-outline" title="Quick check"
             text="So callers can hear Tina and Tina can hear them. Speaker and microphone are needed before the first call." />

      <CheckCard icon="volume-high-outline" title="Speaker" done={setup.speaker}
                 text={speaker === "ask" ? "Did you hear a short tone?" : "Plays a short tone."}>
        {speaker === "ask" && !setup.speaker ? (
          <View style={s.answers}>
            <Button title="Yes, I heard it" onPress={() => { markSetup({ speaker: true }); setSpeaker("idle"); }} />
            <Button title="No, play again" tone="quiet" onPress={testSpeaker} />
          </View>
        ) : !setup.speaker ? <Button title={speaker === "playing" ? "Playing…" : "Play the tone"} onPress={testSpeaker}
                                     disabled={speaker === "playing"} tone="quiet" icon="play" /> : null}
        {speaker === "ask" && !setup.speaker ? <Text style={[font.small, { marginTop: 6 }]}>Nothing? Turn the volume up and play it again.</Text> : null}
      </CheckCard>

      <CheckCard icon="mic-outline" title="Microphone" done={setup.mic}
                 text={mic === "recording" ? "Speak now, for 3 seconds…" : mic === "ask" ? "Did you hear yourself played back?"
                   : mic === "quiet" ? "That was very quiet. Is the mic covered? Try again, closer to the phone." : "Say anything for 3 seconds; it plays back."}>
        {mic === "recording" ? <Progress value={Math.min(1, level * 5)} /> : null}
        {mic === "ask" && !setup.mic ? (
          <View style={s.answers}>
            <Button title="Yes, I heard it" onPress={() => { markSetup({ mic: true }); setMic("idle"); }} />
            <Button title="Try again" tone="quiet" onPress={testMic} />
          </View>
        ) : !setup.mic && mic !== "recording" ? <Button title="Test the microphone" onPress={testMic} tone="quiet" icon="mic" /> : null}
      </CheckCard>

      <CheckCard icon="ear-outline" title="Speech recognition" done={setup.hearing} optional
                 text={hearing === "listening" ? "Listening… say: “मेरा नाम … है”" : "Say a Hindi sentence; Tina writes what she heard."}>
        {heard ? <Text style={[font.body, { marginTop: 8 }]}>“{heard}”</Text> : null}
        {hearing === "failed" ? <Text style={[font.small, { color: color.danger, marginTop: 6 }]}>Didn’t catch it. Try again, a bit louder.</Text> : null}
        {hearing !== "listening" ? <Button title={setup.hearing ? "Try again" : "Test speech recognition"} onPress={testHearing}
                                           tone="quiet" icon="ear" /> : null}
      </CheckCard>

      <Button title={required ? "Continue" : "Test speaker and microphone to continue"} onPress={onNext} disabled={!required} />
    </View>
  );
}

function Done() {
  const tina = useTina();
  return (
    <View style={{ alignItems: "center" }}>
      <Orb size={110} activity="listening" />
      <Text style={[font.title, { marginTop: 6 }]}>Tina is ready</Text>
      <Text style={[s.lead, { textAlign: "center" }]}>Try her now: tap the green button and pretend to be a caller.</Text>
      <View style={{ alignSelf: "stretch", marginTop: 16, gap: 10 }}>
        <Point icon="chatbubble-outline" title="She starts with a language menu" text="Say “Yes” for English, or “हाँ” for Hindi." />
        <Point icon="call-outline" title="Leave a message" text="Your name, why you’re calling, and the number to call back." />
        <Point icon="settings-outline" title="Change anything later" text="Your name, your status (“in a meeting until 5:30”), the models: all in Settings." />
      </View>
      {!tina.ready ? <Text style={[font.small, { marginTop: 14, color: color.thinking, textAlign: "center" }]}>
        Tina’s brain is still downloading: calls start when it’s done.</Text> : null}
      <View style={{ alignSelf: "stretch", marginTop: 18 }}>
        <Button title="Start using Tina" onPress={() => { tina.markSetup({ onboarded: true }); router.replace("/"); }} />
      </View>
    </View>
  );
}

function Title({ icon, title, text }: { icon: IconName; title: string; text: string }) {
  return (
    <View style={{ marginBottom: 14 }}>
      <View style={s.titleIcon}><Ionicons name={icon} size={22} color={color.accent} /></View>
      <Text style={[font.title, { fontSize: 24, marginTop: 12 }]}>{title}</Text>
      <Text style={s.lead}>{text}</Text>
    </View>
  );
}

function Point({ icon, title, text }: { icon: IconName; title: string; text: string }) {
  return (
    <View style={s.point}>
      <Ionicons name={icon} size={20} color={color.accent} />
      <View style={{ flex: 1 }}>
        <Text style={font.body}>{title}</Text>
        <Text style={[font.small, { marginTop: 2 }]}>{text}</Text>
      </View>
    </View>
  );
}

function CheckCard({ icon, title, text, done, optional, children }:
    { icon: IconName; title: string; text: string; done: boolean; optional?: boolean; children?: React.ReactNode }) {
  return (
    <View style={[s.card, done && { borderColor: color.ok + "66" }]}>
      <View style={s.rowTop}>
        <Ionicons name={icon} size={20} color={done ? color.ok : color.textDim} />
        <Text style={[font.body, { flex: 1 }]}>{title}{optional ? <Text style={font.small}>  · recommended</Text> : null}</Text>
        {done ? <Ionicons name="checkmark-circle" size={24} color={color.ok} /> : null}
      </View>
      {!done || optional ? <Text style={[font.small, { marginTop: 6 }]}>{done && !optional ? "" : text}</Text> : null}
      {children}
    </View>
  );
}

const s = StyleSheet.create({
  screen: { flex: 1, backgroundColor: color.bg },
  top: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", paddingHorizontal: 18, paddingVertical: 10 },
  dots: { flexDirection: "row", gap: 6 },
  dot: { width: 22, height: 4, borderRadius: 2, backgroundColor: color.line },
  dotOn: { backgroundColor: color.accent },
  body: { padding: 20, paddingBottom: 40 },
  lead: { ...font.body, color: color.textDim, marginTop: 8 },
  titleIcon: { width: 44, height: 44, borderRadius: 14, backgroundColor: color.accentSoft, alignItems: "center", justifyContent: "center" },
  card: { backgroundColor: color.surface, borderRadius: radius.card, padding: 14, marginBottom: 12, borderWidth: 1, borderColor: "transparent" },
  rowTop: { flexDirection: "row", alignItems: "center", gap: 10 },
  answers: { gap: 0 },
  point: { flexDirection: "row", gap: 12, backgroundColor: color.surface, borderRadius: radius.card, padding: 14, alignItems: "flex-start" },
});
