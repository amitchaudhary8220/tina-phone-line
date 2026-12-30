// What both screens share: the settings (kept on the phone), whether the models are on the phone (and their
// downloads), and the inbox of messages Tina took. The call itself lives on the call screen (src/app/index.tsx).

import AsyncStorage from "@react-native-async-storage/async-storage";
import { createContext, type ReactNode, useCallback, useContext, useEffect, useRef, useState } from "react";

import { CALLERS, type SavedMessage, STATUSES } from "../offline/brain";
import { downloadHindiEar, hindiEarBuiltIn, hindiEarReady } from "../offline/hindiEar";
import { downloadModel, modelReady } from "../offline/model";
import { readInbox } from "../offline/offlineCall";
import { downloadVoiceLock } from "../offline/voiceLock";
import { type Pronoun, setOwner } from "../offline/owner";

const SAVED = "tina-phone-settings";
const SETUP = "tina-phone-setup";

/** The first-time guide (src/app/welcome.tsx) and the checks a call needs: the caller must be heard and hear Tina */
export type Setup = { onboarded: boolean; speaker: boolean; mic: boolean; hearing: boolean };
const NO_SETUP: Setup = { onboarded: false, speaker: false, mic: false, hearing: false };

export type Settings = {
  ownerEn: string; ownerHi: string; pronoun: Pronoun;   // whose phone (owner.ts)
  statusKey: string; until: string;                     // "in a meeting until 5:30 PM"
  fullDuplex: boolean;                                  // Tina listens while she talks
  hindiEar: "indic" | "google";                         // who hears Hindi
  callerId: string;                                     // the test caller's number (Testing)
};
const DEFAULTS: Settings = {
  ownerEn: "Amit", ownerHi: "अमित", pronoun: "he", statusKey: STATUSES[0].key, until: "5:30 PM",
  fullDuplex: true, hindiEar: "indic", callerId: CALLERS[0].number,
};

export type Download = { state: "checking" | "missing" | "downloading" | "ready" | "old-build"; progress: number; error: string };
const idle: Download = { state: "checking", progress: 0, error: "" };

type Tina = {
  settings: Settings;
  update: (change: Partial<Settings>) => void;
  brain: Download;
  ear: Download;
  getBrain: () => void;
  getEar: () => void;
  /** Ready to take calls: the brain is on the phone (Hindi hearing falls back to Google until it is) */
  ready: boolean;
  /** Everything downloaded, including IndicConformer when it's the chosen Hindi ear */
  complete: boolean;
  inbox: SavedMessage[];
  refreshInbox: () => void;
  /** Read from the phone yet (screens wait for it: no flash of the welcome guide) */
  loaded: boolean;
  setup: Setup;
  markSetup: (change: Partial<Setup>) => void;
  /** A call can start: the brain is there, and the speaker and the microphone were tested */
  canCall: boolean;
};

const Ctx = createContext<Tina | null>(null);

export function useTina(): Tina {
  const t = useContext(Ctx);
  if (!t) throw new Error("useTina outside TinaProvider");
  return t;
}

export function TinaProvider({ children }: { children: ReactNode }) {
  const [settings, setSettings] = useState<Settings>(DEFAULTS);
  const loaded = useRef(false);
  const [brain, setBrain] = useState<Download>(idle);
  const [ear, setEar] = useState<Download>(() => (hindiEarBuiltIn ? idle : { ...idle, state: "old-build" }));
  const [inbox, setInbox] = useState<SavedMessage[]>([]);
  const [setup, setSetup] = useState<Setup>(NO_SETUP);
  const [ready2, setReady2] = useState(false);

  useEffect(() => {
    Promise.all([
      AsyncStorage.getItem(SAVED).then((text) => { if (text) setSettings({ ...DEFAULTS, ...JSON.parse(text) }); }),
      AsyncStorage.getItem(SETUP).then((text) => { if (text) setSetup({ ...NO_SETUP, ...JSON.parse(text) }); }),
    ]).catch(() => {}).finally(() => { loaded.current = true; setReady2(true); });
    modelReady().then((ok) => setBrain({ ...idle, state: ok ? "ready" : "missing" })).catch(() => setBrain({ ...idle, state: "missing" }));
    if (hindiEarBuiltIn) hindiEarReady().then((ok) => {
      setEar({ ...idle, state: ok ? "ready" : "missing" });
      // The voice lock's model (28 MB, voiceLock.ts): fetched quietly once Hindi hearing is on the phone
      if (ok) downloadVoiceLock().then((v) => console.log(`[tina] voice lock model: ${v ? "on the phone" : "not downloaded"}`));
    }).catch(() => setEar({ ...idle, state: "missing" }));
    readInbox().then(setInbox);
  }, []);

  // Kept on the phone, and the name goes to Tina at once
  useEffect(() => {
    setOwner(settings.ownerEn, settings.ownerHi, settings.pronoun);
    if (loaded.current) AsyncStorage.setItem(SAVED, JSON.stringify(settings)).catch(() => {});
  }, [settings]);

  const update = useCallback((change: Partial<Settings>) => setSettings((s) => ({ ...s, ...change })), []);

  const getBrain = useCallback(async () => {
    setBrain({ state: "downloading", progress: 0, error: "" });
    try {
      await downloadModel((p) => setBrain((b) => ({ ...b, progress: p })));
      setBrain({ state: "ready", progress: 1, error: "" });
    } catch (e: any) {
      setBrain({ state: "missing", progress: 0, error: e?.message ?? String(e) });
    }
  }, []);

  const getEar = useCallback(async () => {
    setEar({ state: "downloading", progress: 0, error: "" });
    try {
      await downloadHindiEar((p) => setEar((x) => ({ ...x, progress: p })));
      setEar({ state: "ready", progress: 1, error: "" });
      downloadVoiceLock().catch(() => {});
    } catch (e: any) {
      setEar({ state: "missing", progress: 0, error: e?.message ?? String(e) });
    }
  }, []);

  const refreshInbox = useCallback(() => { readInbox().then(setInbox); }, []);

  const markSetup = useCallback((change: Partial<Setup>) => setSetup((s) => {
    const next = { ...s, ...change };
    AsyncStorage.setItem(SETUP, JSON.stringify(next)).catch(() => {});
    return next;
  }), []);

  const ready = brain.state === "ready";
  const complete = ready && (settings.hindiEar === "google" || ear.state === "ready");
  const canCall = ready && setup.speaker && setup.mic;
  return (
    <Ctx.Provider value={{ settings, update, brain, ear, getBrain, getEar, ready, complete, inbox, refreshInbox,
                           loaded: ready2, setup, markSetup, canCall }}>
      {children}
    </Ctx.Provider>
  );
}
