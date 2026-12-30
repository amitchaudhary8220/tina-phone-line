// The call screen: Tina (a ring that shows whether she's listening, thinking or speaking), the owner's status,
// the call button, and the messages she took. During a call: the conversation, live.

import Ionicons from "@expo/vector-icons/Ionicons";
import MaterialCommunityIcons from "@expo/vector-icons/MaterialCommunityIcons";
import { activateKeepAwakeAsync, deactivateKeepAwake } from "expo-keep-awake";
import * as Linking from "expo-linking";
import { Redirect, router } from "expo-router";
import { type ComponentRef, useEffect, useRef, useState } from "react";
import { Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { SafeAreaView } from "react-native-safe-area-context";

import { AutoCaller, CALLER_ID, numberHearingTest, type Persona, PERSONAS } from "../offline/autoCaller";
import { type SavedMessage, STATUSES } from "../offline/brain";
import { devControl } from "../offline/devControl";
import { micTest } from "../offline/micTest";
import { brainTest } from "../offline/brainTest";
import { type Bubble, clearInbox, OfflineCall } from "../offline/offlineCall";
import { setOwner } from "../offline/owner";
import * as testMic from "../offline/testMic";
import { useTina } from "../state/tina";
import { ACCENT, type Activity, Orb } from "../ui/orb";
import { color, font, radius } from "../ui/theme";

type CallState = "idle" | "calling" | "connected" | "ended";

export default function CallScreen() {
  const tina = useTina();
  const { settings } = tina;
  const [state, setState] = useState<CallState>("idle");
  const [why, setWhy] = useState("");
  const [bubbles, setBubbles] = useState<Bubble[]>([]);
  const [interim, setInterim] = useState<string | null>(null);
  const [seconds, setSeconds] = useState(0);
  const [speaking, setSpeaking] = useState(false);
  const [thinking, setThinking] = useState(false);
  const call = useRef<OfflineCall | null>(null);
  const scroll = useRef<ComponentRef<typeof ScrollView>>(null);

  const inCall = state === "calling" || state === "connected";
  const activity: Activity = !inCall ? "idle" : speaking ? "speaking" : thinking ? "thinking" : "listening";

  useEffect(() => {
    if (state !== "connected") return;
    const started = Date.now();
    const timer = setInterval(() => setSeconds(Math.floor((Date.now() - started) / 1000)), 250);
    return () => clearInterval(timer);
  }, [state]);

  function ended(reason?: string) {
    setState("ended");
    setWhy(reason ?? "");
    deactivateKeepAwake();
    call.current = null;
    setSpeaking(false); setThinking(false); setInterim(null);
    tina.refreshInbox();
  }

  async function start(auto?: Persona, earFor?: "indic" | "google", fast?: boolean) {
    // Tests from the Mac skip the guide; a person calls only once the speaker and the mic were checked
    if (!auto && !tina.canCall) { router.push(tina.ready ? "/welcome?step=check" : "/settings"); return; }
    if (!tina.ready) return;
    setBubbles([]); setInterim(null); setSeconds(0); setWhy("");
    await activateKeepAwakeAsync();
    const status = STATUSES.find((s) => s.key === settings.statusKey) ?? STATUSES[0];
    const offline = new OfflineCall({ callerId: auto ? CALLER_ID : settings.callerId, status, until: settings.until.trim() }, {
      onState: (s, reason) => (s === "ended" ? ended(reason) : setState(s)),
      onBubble: (b) => setBubbles((all) => [...all, b]),
      onInterim: setInterim,
      onSpeaking: setSpeaking,
      onThinking: setThinking,
    });
    offline.fullDuplex = settings.fullDuplex;
    offline.hindiEar = earFor ?? settings.hindiEar;
    // The pretend callers (tests) ask for Amit: the owner is Amit for them, the app's name for real calls
    if (auto) setOwner("Amit", "अमित", "he");
    else setOwner(settings.ownerEn, settings.ownerHi, settings.pronoun);
    offline.fast = fast ?? true;
    offline.autoCaller = auto ? new AutoCaller(auto) : null;
    call.current = offline;
    await offline.start();
  }

  // Tests started from the Mac (dev builds only: devControl.ts)
  const startRef = useRef(start);
  useEffect(() => { startRef.current = start; });
  useEffect(() => devControl(async (cmd) => {
    testMic.useTestMic(Boolean(cmd.replay));
    try {
      if (cmd.kind === "numbers") { await numberHearingTest(true, cmd.only, cmd.ear, cmd.hints ?? true); return; }
      if (cmd.kind === "mic") { await micTest(); return; }
      if (cmd.kind === "brain") { await brainTest(cmd.only); return; }
      const personas = cmd.kind === "suite" ? PERSONAS : PERSONAS.filter((p) => p.id === cmd.persona);
      for (const p of personas) {
        await startRef.current(p, cmd.hindiEar, cmd.fast);
        await new Promise((r) => setTimeout(r, 3000));
      }
    } finally {
      testMic.useTestMic(false);
    }
  }), []);

  const owner = settings.ownerEn.trim();
  const status = STATUSES.find((s) => s.key === settings.statusKey) ?? STATUSES[0];
  const statusText = `${status.en[0].toUpperCase()}${status.en.slice(1)}${settings.until.trim() ? ` · until ${settings.until.trim()}` : ""}`;
  const time = `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
  const caption = state === "calling" ? "Connecting…"
    : state === "connected" ? `${time} · ${{ listening: "Listening", thinking: "Thinking…", speaking: "Speaking", idle: "" }[activity]}`
    : state === "ended" ? (why || "Call ended") : "Ready to answer";
  const showConversation = inCall || (state === "ended" && bubbles.length > 0);
  // First time: the guide (only once the settings are read from the phone: no flash of it)
  if (tina.loaded && !tina.setup.onboarded && !inCall) return <Redirect href="/welcome" />;

  return (
    <SafeAreaView style={s.screen} edges={["top", "bottom"]}>
      <View style={s.topBar}>
        <View>
          <Text style={s.brand}>Tina</Text>
          <Text style={font.small}>{owner ? `${owner}'s AI assistant` : "AI assistant"} · on this phone</Text>
        </View>
        <Pressable onPress={() => router.push("/settings")} hitSlop={12} style={s.iconButton} disabled={inCall}>
          <Ionicons name="settings-outline" size={22} color={inCall ? color.textFaint : color.text} />
        </Pressable>
      </View>

      <View style={[s.hero, showConversation && s.heroCompact]}>
        <Orb activity={activity} size={showConversation ? 72 : 132} />
        <Text style={[s.caption, { color: activity === "idle" ? color.textDim : ACCENT[activity] }]}>{caption}</Text>
        {!showConversation ? (
          <Pressable onPress={() => router.push("/settings")} style={s.statusPill}>
            <View style={[s.dot, { backgroundColor: color.thinking }]} />
            <Text style={s.statusText}>{owner ? `${owner} · ` : ""}{statusText}</Text>
            <Ionicons name="chevron-forward" size={14} color={color.textFaint} />
          </Pressable>
        ) : null}
      </View>

      {showConversation ? (
        <ScrollView ref={scroll} style={s.body} contentContainerStyle={{ padding: 16, gap: 10 }}
                    onContentSizeChange={() => scroll.current?.scrollToEnd({ animated: true })}>
          {bubbles.map((b, i) => <BubbleView key={i} b={b} />)}
          {interim ? <BubbleView b={{ who: "caller", text: interim, at: 0 }} live /> : null}
          {inCall && !bubbles.length && !interim ? <Text style={s.note}>The conversation appears here</Text> : null}
        </ScrollView>
      ) : (
        <ScrollView style={s.body} contentContainerStyle={{ padding: 16, paddingBottom: 24 }}>
          {!tina.complete || !tina.canCall ? <SetupBanner /> : null}
          <View style={s.messagesHead}>
            <Text style={font.heading}>Messages</Text>
            {tina.inbox.length ? (
              <Pressable onPress={() => clearInbox().then(tina.refreshInbox)} hitSlop={8}>
                <Text style={s.link}>Clear</Text>
              </Pressable>
            ) : null}
          </View>
          {tina.inbox.length === 0 ? (
            <View style={s.empty}>
              <Ionicons name="chatbubbles-outline" size={28} color={color.textFaint} />
              <Text style={[font.small, { textAlign: "center", marginTop: 8 }]}>
                When Tina answers a call, the message{owner ? ` for ${owner}` : ""} appears here.
              </Text>
            </View>
          ) : tina.inbox.map((m) => <MessageCard key={m.id} m={m} />)}
        </ScrollView>
      )}

      <View style={s.controls}>
        {state === "ended" && bubbles.length ? (
          <Pressable style={s.sideButton} onPress={() => { setBubbles([]); setState("idle"); setWhy(""); }}>
            <Text style={s.sideText}>Done</Text>
          </Pressable>
        ) : <View style={s.sideButton} />}
        <Pressable onPress={() => (inCall ? call.current?.hangUp() : start())}
                   style={({ pressed }) => [s.callButton, { backgroundColor: inCall ? color.dangerStrong : color.go }, pressed && { transform: [{ scale: 0.96 }] }]}>
          <MaterialCommunityIcons name={inCall ? "phone-hangup" : "phone"} size={32} color="white" />
        </Pressable>
        <View style={s.sideButton} />
      </View>
    </SafeAreaView>
  );
}

function SetupBanner() {
  const tina = useTina();
  const missing = [tina.brain.state !== "ready" && "Tina's brain (1.1 GB)",
                   tina.settings.hindiEar === "indic" && tina.ear.state !== "ready" && "Hindi hearing (198 MB)"].filter(Boolean);
  const checksOnly = !missing.length;
  return (
    <Pressable onPress={() => router.push(checksOnly ? "/welcome?step=check" : "/settings")} style={s.banner}>
      <View style={[s.bannerIcon]}><Ionicons name="download-outline" size={20} color={color.accent} /></View>
      <View style={{ flex: 1 }}>
        <Text style={font.body}>{checksOnly ? "Test your speaker and microphone" : "Finish setting up Tina"}</Text>
        <Text style={[font.small, { marginTop: 2 }]}>
          {checksOnly ? "Needed before the first call, so callers can hear Tina and she can hear them."
                      : `One-time download: ${missing.join(" + ")}. After that she works with no internet.`}
        </Text>
      </View>
      <Ionicons name="chevron-forward" size={18} color={color.textFaint} />
    </Pressable>
  );
}

function BubbleView({ b, live }: { b: Bubble; live?: boolean }) {
  if (b.who === "note") return <Text style={s.note}>{b.text}</Text>;
  const caller = b.who === "caller";
  return (
    <View style={[s.bubble, caller ? s.bubbleCaller : s.bubbleTina, live && { opacity: 0.6 }]}>
      <Text style={s.bubbleWho}>{caller ? (live ? "Caller · speaking…" : "Caller") : "Tina"}{b.interrupted ? " · interrupted" : ""}</Text>
      <Text style={font.body}>{b.text}</Text>
    </View>
  );
}

const spaced = (n: string) => (n.length === 10 ? `${n.slice(0, 5)} ${n.slice(5)}` : n);
function ago(at: string): string {
  const min = Math.round((Date.now() - new Date(at).getTime()) / 60000);
  if (min < 1) return "just now";
  if (min < 60) return `${min} min ago`;
  if (min < 60 * 24) return `${Math.round(min / 60)} h ago`;
  return new Date(at).toLocaleDateString();
}

function MessageCard({ m }: { m: SavedMessage }) {
  return (
    <View style={[s.message, m.urgent && { borderColor: color.danger + "88" }]}>
      <View style={s.messageHead}>
        <View style={s.initial}><Text style={s.initialText}>{(m.name || "?").trim().charAt(0).toUpperCase()}</Text></View>
        <View style={{ flex: 1 }}>
          <Text style={font.body} numberOfLines={1}>{m.name || "Unknown caller"}</Text>
          <Text style={font.tiny}>{ago(m.at)}</Text>
        </View>
        {m.urgent ? <View style={s.urgent}><Text style={s.urgentText}>URGENT</Text></View> : null}
      </View>
      {m.reason ? <View style={s.reason}><Text style={s.reasonText}>{m.reason}</Text></View> : null}
      {m.summary ? <Text style={[font.body, { marginTop: 8, color: color.textDim }]}>{m.summary}</Text> : null}
      {m.callback ? (
        <Pressable onPress={() => Linking.openURL(`tel:${m.callback}`)} style={s.callback}>
          <Ionicons name="call-outline" size={16} color={color.listening} />
          <Text style={s.callbackText}>Call back {spaced(m.callback)}</Text>
        </Pressable>
      ) : null}
    </View>
  );
}

const s = StyleSheet.create({
  screen: { flex: 1, backgroundColor: color.bg },
  topBar: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", paddingHorizontal: 20, paddingTop: 8 },
  brand: { ...font.title, fontSize: 24 },
  iconButton: { width: 42, height: 42, borderRadius: 21, backgroundColor: color.surface, alignItems: "center", justifyContent: "center" },
  hero: { alignItems: "center", paddingTop: 18, paddingBottom: 10 },
  heroCompact: { paddingTop: 4, paddingBottom: 4 },
  caption: { fontSize: 15, fontWeight: "600", marginTop: 4 },
  statusPill: { flexDirection: "row", alignItems: "center", gap: 8, marginTop: 14, backgroundColor: color.surface,
                paddingHorizontal: 14, paddingVertical: 8, borderRadius: radius.pill },
  dot: { width: 8, height: 8, borderRadius: 4 },
  statusText: { color: color.text, fontSize: 14, fontWeight: "600" },
  body: { flex: 1 },
  messagesHead: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", marginTop: 8, marginBottom: 10 },
  link: { color: color.accent, fontSize: 14, fontWeight: "600" },
  empty: { alignItems: "center", paddingVertical: 28, paddingHorizontal: 30, backgroundColor: color.surface, borderRadius: radius.card },
  banner: { flexDirection: "row", alignItems: "center", gap: 12, backgroundColor: color.accentSoft, borderRadius: radius.card,
            padding: 14, marginBottom: 18 },
  bannerIcon: { width: 36, height: 36, borderRadius: 12, backgroundColor: color.bg, alignItems: "center", justifyContent: "center" },
  message: { backgroundColor: color.surface, borderRadius: radius.card, padding: 14, marginBottom: 10, borderWidth: 1, borderColor: "transparent" },
  messageHead: { flexDirection: "row", alignItems: "center", gap: 10 },
  initial: { width: 36, height: 36, borderRadius: 18, backgroundColor: color.accentSoft, alignItems: "center", justifyContent: "center" },
  initialText: { color: color.text, fontWeight: "700", fontSize: 15 },
  urgent: { backgroundColor: color.danger + "26", borderRadius: radius.pill, paddingHorizontal: 8, paddingVertical: 3 },
  urgentText: { color: color.danger, fontSize: 11, fontWeight: "800", letterSpacing: 0.6 },
  reason: { alignSelf: "flex-start", backgroundColor: color.bg, borderRadius: radius.pill, paddingHorizontal: 10, paddingVertical: 4, marginTop: 10 },
  reasonText: { color: color.textDim, fontSize: 12.5, fontWeight: "600" },
  callback: { flexDirection: "row", alignItems: "center", gap: 6, marginTop: 10 },
  callbackText: { color: color.listening, fontSize: 14, fontWeight: "600" },
  note: { alignSelf: "center", color: color.thinking, fontSize: 12.5, textAlign: "center", marginVertical: 2 },
  bubble: { maxWidth: "86%", borderRadius: 18, paddingVertical: 9, paddingHorizontal: 13 },
  bubbleCaller: { alignSelf: "flex-end", backgroundColor: "#173A30", borderBottomRightRadius: 6 },
  bubbleTina: { alignSelf: "flex-start", backgroundColor: color.surfaceHigh, borderBottomLeftRadius: 6 },
  bubbleWho: { ...font.tiny, marginBottom: 3 },
  controls: { flexDirection: "row", alignItems: "center", justifyContent: "space-between", paddingHorizontal: 40, paddingVertical: 14 },
  callButton: { width: 76, height: 76, borderRadius: 38, alignItems: "center", justifyContent: "center",
                shadowColor: "#000", shadowOpacity: 0.35, shadowRadius: 12, shadowOffset: { width: 0, height: 6 }, elevation: 8 },
  sideButton: { width: 64, alignItems: "center" },
  sideText: { color: color.accent, fontSize: 15, fontWeight: "700" },
});
