#!/bin/bash
# Records every line the pretend callers can say (src/offline/autoCaller.ts) with the Mac's Hindi voice "Lekha"
# (16 kHz WAV) and copies them to the phone (files/caller-audio/), for replay tests:
#   scripts/make-caller-audio.sh && REPLAY=1 scripts/phone-test.sh suite indic [slow]
set -e
cd "$(dirname "$0")/.."
ADB=${ADB:-/opt/homebrew/share/android-commandlinetools/platform-tools/adb}
OUT=$(mktemp -d)
npx tsx -e 'import { callerLines } from "./src/offline/personas"; console.log(JSON.stringify(callerLines()))' > "$OUT/lines.json"
python3 - "$OUT" <<'PY'
import json, subprocess, sys
out = sys.argv[1]
lines = json.load(open(f"{out}/lines.json"))
for l in lines:   # macOS "say" speed: ~175 words a minute is normal
    subprocess.run(["say", "-v", "Lekha", "-r", str(round(175 * l["rate"])), "--data-format=LEI16@16000",
                    "-o", f"{out}/{l['id']}.wav", l["text"]], check=True)
print(f"recorded {len(lines)} lines")
PY
"$ADB" shell "rm -rf /data/local/tmp/caller-audio && mkdir -p /data/local/tmp/caller-audio"
"$ADB" push "$OUT"/*.wav /data/local/tmp/caller-audio/ >/dev/null
"$ADB" shell "run-as com.amit.tinaphone mkdir -p files/caller-audio && run-as com.amit.tinaphone sh -c 'cp /data/local/tmp/caller-audio/*.wav files/caller-audio/' && rm -rf /data/local/tmp/caller-audio"
echo "on the phone: $("$ADB" shell run-as com.amit.tinaphone ls files/caller-audio | wc -l) recordings"
rm -rf "$OUT"
