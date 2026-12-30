// Every call's "[tina]" log lines, kept on the phone (the last 30 calls). Calls made without the cable log only
// to Android's system log, which overwrites itself within hours: a call that went wrong in the morning couldn't
// be read in the evening. In the app's external folder, readable over USB from the release build too:
//   adb pull /sdcard/Android/data/com.amit.tinaphone/files/call-logs

import TinaHearing from "../../modules/tina-hearing";

const KEEP = 30;

let lines: string[] | null = null;
let original: typeof console.log | null = null;

/** A call starts: its log lines are collected from now on */
export function begin() {
  if (original) return;
  lines = [];
  original = console.log;
  const log = original;
  console.log = (...args: unknown[]) => {
    log(...args);
    if (lines && typeof args[0] === "string" && /^\[(tina|autotest)\]/.test(args[0]))
      lines.push(`${new Date().toISOString().slice(11, 23)} ${args.join(" ")}`);
  };
}

/** The call ended: its lines go into one file, and only the last 30 files are kept */
export async function end(why: string) {
  if (!original || !lines) return;
  console.log = original;
  original = null;
  const text = [...lines, `${new Date().toISOString().slice(11, 23)} [tina] call ended: ${why}`].join("\n");
  lines = null;
  await TinaHearing?.saveCallLog?.(`${new Date().toISOString().replace(/[:.]/g, "-")}.txt`, text, KEEP).catch(() => {});
}
