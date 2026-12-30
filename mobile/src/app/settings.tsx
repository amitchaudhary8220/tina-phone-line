// Settings: what's set once and rarely changed. About you, availability, calls, the models on the phone, the
// voice setup, the phone check, and the test callers.

import Ionicons from "@expo/vector-icons/Ionicons";
import { router } from "expo-router";
import { useState } from "react";
import { KeyboardAvoidingView, Platform, Pressable, ScrollView, StyleSheet, Switch, Text, View } from "react-native";

import { CALLERS, STATUSES } from "../offline/brain";
import { type Check, checkBrain, checkHearing, checkMic, checkSpeaker, checkSpeed, checkVoice } from "../offline/checks";
import { clearInbox } from "../offline/offlineCall";
import type { Lang } from "../offline/rules";
import { prepareSpeech } from "../offline/voice";
import { type Download, useTina } from "../state/tina";
import { Button, Field, Progress, Row, Section, Segmented } from "../ui/parts";
import { color, font } from "../ui/theme";

type CheckKey = "speaker" | "mic" | "hearing" | "voice" | "brain" | "speed";

export default function SettingsScreen() {
  const tina = useTina();
  const { settings, update } = tina;
  const [checks, setChecks] = useState<Partial<Record<CheckKey, Check | "running">>>({});
  const [checkLang, setCheckLang] = useState<Lang>("hi");
  const [micLevel, setMicLevel] = useState(0);
  const [heardLive, setHeardLive] = useState("");
  const [speedLines, setSpeedLines] = useState<string[]>([]);
  const [preparing, setPreparing] = useState(false);
  const [speechSetup, setSpeechSetup] = useState<string[]>([]);

  const CHECKS: Record<CheckKey, { label: string; icon: React.ComponentProps<typeof Ionicons>["name"]; run: () => Promise<Check> }> = {
    speaker: { label: "Speaker", icon: "volume-high-outline", run: checkSpeaker },
    mic: { label: "Microphone", icon: "mic-outline", run: () => checkMic(setMicLevel) },
    hearing: { label: "Speech recognition", icon: "ear-outline",
               run: () => checkHearing(checkLang, setHeardLive, settings.hindiEar === "indic" && tina.ear.state === "ready") },
    voice: { label: "Tina's voice", icon: "chatbubble-ellipses-outline", run: checkVoice },
    brain: { label: "Tina's brain", icon: "sparkles-outline", run: checkBrain },
    speed: { label: "Brain speed (~1 min)", icon: "speedometer-outline",
             run: () => { setSpeedLines([]); return checkSpeed((l) => setSpeedLines((all) => [...all, l])); } },
  };

  async function runCheck(key: CheckKey) {
    setChecks((c) => ({ ...c, [key]: "running" }));
    let result: Check;
    try { result = await CHECKS[key].run(); } catch (e: any) { result = { ok: false, detail: e?.message ?? String(e) }; }
    setChecks((c) => ({ ...c, [key]: result }));
    if (result.ok && (key === "speaker" || key === "mic" || key === "hearing")) tina.markSetup({ [key]: true });
  }

  async function prepareVoices() {
    setPreparing(true);
    setSpeechSetup([]);
    try { await prepareSpeech((line) => setSpeechSetup((all) => [...all, line])); }
    catch (e: any) { setSpeechSetup((all) => [...all, `Failed: ${e?.message ?? e}`]); }
    setPreparing(false);
  }

  const owner = settings.ownerEn.trim();
  const running = Object.values(checks).includes("running");
  return (
    <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === "ios" ? "padding" : undefined}>
      <ScrollView style={{ backgroundColor: color.bg }} contentContainerStyle={{ padding: 16, paddingBottom: 48 }}
                  keyboardShouldPersistTaps="handled">

        <Section title="About you" footer={owner ? `Callers hear "Hi, this is Tina, ${owner}'s AI assistant".`
                                                 : `No name: callers hear "Hi, this is Tina, an AI assistant".`}>
          <View style={{ paddingVertical: 12 }}>
            <Field label="Your name" value={settings.ownerEn} onChange={(v) => update({ ownerEn: v })} placeholder="Amit" />
            <Field label="In Hindi" value={settings.ownerHi} onChange={(v) => update({ ownerHi: v })} placeholder="अमित"
                   hint="How the Hindi voice says it (empty: the English one)" />
            <Segmented value={settings.pronoun} onChange={(v) => update({ pronoun: v })}
                       options={[{ value: "he", label: "He" }, { value: "she", label: "She" }, { value: "they", label: "They" }]} />
          </View>
        </Section>

        <Section title="Availability" footer="What Tina tells callers, like “in a meeting until 5:30 PM”.">
          <View style={{ paddingVertical: 12 }}>
            <View style={s.chips}>
              {STATUSES.map((st) => (
                <Pressable key={st.key} onPress={() => update({ statusKey: st.key })}
                           style={[s.chip, settings.statusKey === st.key && s.chipOn]}>
                  <Text style={[s.chipText, settings.statusKey === st.key && s.chipTextOn]}>{st.en}</Text>
                </Pressable>
              ))}
            </View>
            <Field label="Until" value={settings.until} onChange={(v) => update({ until: v })} placeholder="5:30 PM (or empty)" />
          </View>
        </Section>

        <Section title="Calls">
          <Row first icon="git-compare-outline" title="Listen while Tina speaks"
               detail="Callers can interrupt her. Best with earphones; off is safest on the loudspeaker."
               right={<Switch value={settings.fullDuplex} onValueChange={(v) => update({ fullDuplex: v })}
                              trackColor={{ true: color.accent, false: color.line }} thumbColor="white" />} />
        </Section>

        <Section title="Models on this phone" footer="Downloaded once. After that Tina works with no internet.">
          <ModelRow first icon="sparkles-outline" title="Tina's brain" what="Qwen3 1.7B · 1.1 GB" d={tina.brain} onGet={tina.getBrain} />
          <Row icon="ear-outline" iconColor={color.listening} title="Hindi hearing"
               detail={settings.hindiEar === "indic" ? "IndicConformer (AI4Bharat) · 198 MB" : "Google on-device recognizer"}>
            <Segmented value={settings.hindiEar} onChange={(v) => update({ hindiEar: v })}
                       options={[{ value: "indic", label: "IndicConformer" }, { value: "google", label: "Google" }]} />
            {settings.hindiEar === "indic" ? <DownloadState d={tina.ear} onGet={tina.getEar} size="198 MB"
                                                            fallback="Until then, Google hears Hindi." /> : null}
          </Row>
          <Row icon="language-outline" iconColor={color.speaking} title="English hearing · Voice"
               detail="Google's on-device recognizer and Android's voices">
            <Button title={preparing ? "Preparing…" : "Prepare voices & speech packs"} onPress={prepareVoices}
                    disabled={preparing} tone="quiet" icon="download-outline" />
            {speechSetup.map((line, i) => <Text key={i} style={[font.small, { marginTop: 4 }]}>{line}</Text>)}
          </Row>
        </Section>

        <Section title="Phone check" footer="Tests each part a call needs.">
          {(Object.keys(CHECKS) as CheckKey[]).map((key, i) => {
            const c = checks[key];
            const mark = c === "running" ? <Text style={font.small}>Testing…</Text>
              : c ? <Ionicons name={c.ok ? "checkmark-circle" : "close-circle"} size={22} color={c.ok ? color.ok : color.danger} />
              : <Pressable onPress={() => runCheck(key)} disabled={running} hitSlop={8}><Text style={s.link}>Test</Text></Pressable>;
            return (
              <Row key={key} first={i === 0} icon={CHECKS[key].icon} title={CHECKS[key].label} right={mark}
                   onPress={c && c !== "running" ? () => runCheck(key) : undefined}>
                {key === "hearing" ? (
                  <Segmented value={checkLang} onChange={setCheckLang}
                             options={[{ value: "hi", label: "हिंदी" }, { value: "en", label: "English" }]} />
                ) : null}
                {key === "mic" && c === "running" ? <Progress value={Math.min(1, micLevel * 5)} /> : null}
                {key === "hearing" && c === "running" && heardLive ? <Text style={[font.small, { marginTop: 4 }]}>“{heardLive}”</Text> : null}
                {key === "speed" ? speedLines.map((l, j) => <Text key={j} style={[font.small, { marginTop: 2 }]}>{l}</Text>) : null}
                {c && c !== "running" ? <Text style={[font.small, { marginTop: 4 }, !c.ok && { color: color.danger }]}>{c.detail}</Text> : null}
              </Row>
            );
          })}
        </Section>

        <Section title="Help">
          <Row first icon="school-outline" title="Show the welcome guide again" onPress={() => router.push("/welcome")} />
        </Section>

        <Section title="Testing" footer="Pretend to be a different caller: Tina treats each one by its rules.">
          <View style={{ paddingVertical: 12 }}>
            <Text style={font.tiny}>CALL AS</Text>
            <View style={[s.chips, { marginTop: 8 }]}>
              {CALLERS.map((c) => (
                <Pressable key={c.number} onPress={() => update({ callerId: c.number })}
                           style={[s.chip, settings.callerId === c.number && s.chipOn]}>
                  <Text style={[s.chipText, settings.callerId === c.number && s.chipTextOn]}>{c.label}</Text>
                </Pressable>
              ))}
            </View>
            <Field label="Caller ID" value={settings.callerId} onChange={(v) => update({ callerId: v })} />
            <Button title="Clear all messages" tone="quiet" icon="trash-outline"
                    onPress={() => clearInbox().then(tina.refreshInbox)} />
          </View>
        </Section>
      </ScrollView>
    </KeyboardAvoidingView>
  );
}

function ModelRow({ first, icon, title, what, d, onGet }:
    { first?: boolean; icon: React.ComponentProps<typeof Ionicons>["name"]; title: string; what: string; d: Download; onGet: () => void }) {
  return (
    <Row first={first} icon={icon} title={title} detail={what}
         right={d.state === "ready" ? <Ionicons name="checkmark-circle" size={22} color={color.ok} /> : undefined}>
      {d.state !== "ready" ? <DownloadState d={d} onGet={onGet} size={what.split("· ")[1] ?? ""} /> : null}
    </Row>
  );
}

function DownloadState({ d, onGet, size, fallback }: { d: Download; onGet: () => void; size: string; fallback?: string }) {
  if (d.state === "ready") return <Text style={[font.small, { color: color.ok, marginTop: 6 }]}>On this phone, ready</Text>;
  if (d.state === "checking") return <Text style={[font.small, { marginTop: 6 }]}>Checking…</Text>;
  if (d.state === "old-build") return <Text style={[font.small, { color: color.danger, marginTop: 6 }]}>{"This app build can't run it: install the new APK."}</Text>;
  if (d.state === "downloading") return (
    <View>
      <Progress value={d.progress} />
      <Text style={[font.small, { marginTop: 4 }]}>{Math.round(d.progress * 100)}% · keep the app open</Text>
    </View>
  );
  return (
    <View>
      <Button title={`Download (${size})`} onPress={onGet} icon="download-outline" />
      {fallback ? <Text style={[font.small, { marginTop: 6 }]}>{fallback}</Text> : null}
      {d.error ? <Text style={[font.small, { color: color.danger, marginTop: 6 }]}>{d.error}</Text> : null}
    </View>
  );
}

const s = StyleSheet.create({
  chips: { flexDirection: "row", flexWrap: "wrap", gap: 8 },
  chip: { paddingHorizontal: 12, paddingVertical: 8, borderRadius: 999, backgroundColor: color.bg },
  chipOn: { backgroundColor: color.accentSoft },
  chipText: { color: color.textDim, fontSize: 13.5, fontWeight: "600" },
  chipTextOn: { color: color.text },
  link: { color: color.accent, fontSize: 14, fontWeight: "700" },
});
