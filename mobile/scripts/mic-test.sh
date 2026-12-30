#!/bin/bash
# Which microphone setting hears the caller best, on the phone (src/offline/micTest.ts). Needs the dev build,
# Metro writing its log to $METRO_LOG, and the Mac's speaker near the phone: it plays the caller's lines when the
# phone asks ("[mictest] PLAY n"). Results: the "[mictest]" lines.
set -e
cd "$(dirname "$0")/.."
LOG=${METRO_LOG:?set METRO_LOG to the Metro log file}
AUDIO=${CALLER_AUDIO:?set CALLER_AUDIO to a folder with l0_175.wav, l4_175.wav ...}
start=$(wc -l < "$LOG")
DIR=${TMPDIR:-/tmp}/tina-devcmd
mkdir -p "$DIR"
/opt/homebrew/share/android-commandlinetools/platform-tools/adb reverse tcp:8099 tcp:8099 >/dev/null
curl -s -o /dev/null "http://localhost:8099/" || { (cd "$DIR" && nohup python3 -m http.server 8099 --bind 127.0.0.1 >/dev/null 2>&1 &); sleep 1; }
echo "{\"id\":\"$(date +%s)\",\"at\":$(($(date +%s) * 1000)),\"kind\":\"mic\"}" > "$DIR/cmd.json"
tail -n +$((start + 1)) -f "$LOG" | while read -r line; do
  case "$line" in
    *"[mictest] PLAY "*) n=${line##*PLAY }; n=${n%%[^0-9]*}; afplay "$AUDIO/l${n}_175.wav" & ;;
    *"[mictest] done"*|*"[mictest] no native"*) echo "$line"; pkill -P $$ tail; exit 0 ;;
    *"[mictest]"*) echo "$line" ;;
  esac
done
