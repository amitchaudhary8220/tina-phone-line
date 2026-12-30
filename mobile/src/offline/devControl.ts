// Dev builds only: the Mac starts tests on the phone (scripts/phone-test.sh). The phone asks the Mac for a
// command every 3 s over the USB cable (adb reverse tcp:8099), runs it, and reports in Metro's log.
//   { kind: "numbers", only?: "pairs" }     the number hearing test (autoCaller.ts)
//   { kind: "call", persona: "pairs_fast" } one test call with a pretend caller
//   { kind: "suite" }                       every pretend caller, one call after another
//   { kind: "brain", only?: "status" }      the brain's test set with the real model (brainTest.ts)
//   { kind: "mic" }                         which microphone setting hears best (micTest.ts, scripts/mic-test.sh)
//   hindiEar: "indic" | "google"           who hears Hindi in the test calls (else the app's setting)
//   fast: false                            the speed features off (Tina as before), to compare
//   replay: true                           the caller's recorded lines go into the Hindi ear (testMic.ts)

export type DevCommand = { id: string; at: number; kind: "numbers" | "call" | "suite" | "mic" | "brain"; persona?: string; only?: string; ear?: "en" | "hi" | "indic"; hints?: boolean; hindiEar?: "indic" | "google"; fast?: boolean; replay?: boolean };

const STARTED = Date.now();
// Module-level, not per poller: a fast refresh (Metro, on a saved file) starts a new poller in the same app,
// and with its own memory it ran the test again, on top of the first one (two recorders on one microphone)
let seen = "", busy = false;

export function devControl(run: (cmd: DevCommand) => Promise<void>): () => void {
  if (!__DEV__) return () => {};
  const timer = setInterval(async () => {
    if (busy) return;
    busy = true;
    try {
      const cmd: DevCommand = await (await fetch(`http://localhost:8099/cmd.json?t=${Date.now()}`)).json();
      // Done already, or sent before this app start: a reload (Metro reloads on every saved file) ran a whole
      // test suite a second time, on top of the first
      if (cmd.id === seen || cmd.at < STARTED) return;
      seen = cmd.id;
      console.log(`[autotest] command: ${JSON.stringify(cmd)}`);
      await run(cmd);
      console.log(`[autotest] command ${cmd.id} finished`);
    } catch {
      // no test server on the Mac: nothing to do
    } finally {
      busy = false;
    }
  }, 3000);
  return () => clearInterval(timer);
}
