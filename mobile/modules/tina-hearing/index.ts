// Tina's Hindi hearing (Android): IndicConformer through sherpa-onnx. See android/.../TinaHearingModule.kt.
import { requireOptionalNativeModule } from "expo";

type TinaHearingNative = {
  load(model: string, tokens: string, threads: number): Promise<number>;
  transcribe(pcm: Uint8Array, sampleRate: number): Promise<{ text: string; ms: number }>;
  release(): Promise<void>;
  loadVad(model: string): Promise<void>;
  resetVad(): Promise<void>;
  speech(pcm: Uint8Array): Promise<number>;
  /** The call's microphone (always open during a call; the last 30 s kept): see TinaHearingModule.kt */
  micStart(source: "voice" | "mic" | "recognition", effects: boolean, callMode: boolean): Promise<{ rate: number; source: number; effects: string[] }>;
  micStop(): Promise<void>;
  micNow(): number;
  saveCallLog(name: string, text: string, keep: number): Promise<string>;
  /** The call goes on in the background ("Tina is on a call" notification) */
  keepCallAlive(on: boolean): Promise<boolean>;
  micRead(from: number): Promise<{ at: number; pcm: Uint8Array }>;
  /** The voice lock (voiceLock.ts): CAM++ voiceprints */
  loadSpeaker(model: string): Promise<number>;
  voiceprint(pcm: Uint8Array): Promise<number[]>;
};

/** null in an app built before this module existed (then Google's recognizer is used) */
export default requireOptionalNativeModule<TinaHearingNative>("TinaHearing");
